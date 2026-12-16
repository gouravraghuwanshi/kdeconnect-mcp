'use strict';
// Minimal KDE Connect peer (protocol v8).
//
// Flow when WE initiate the TCP connection (the phone's LanLinkProvider calls
// this ConnectionStarted.Locally, see tcpPacketReceived):
//   1. plain TCP connect to the phone's port 1716
//   2. we write one identity packet (newline terminated JSON)
//   3. the phone upgrades the socket to TLS as the *client* ("If I'm the TCP
//      server I will be the SSL client and vice-versa"), so we are the TLS
//      *server* and must request its client certificate
//   4. protocol v8: both sides re-send their identity packet inside TLS
//   5. all further packets are newline terminated JSON over TLS

const net = require('net');
const tls = require('tls');
const { EventEmitter } = require('events');
const config = require('./config');

const DEFAULT_PORT = 1716;
const PROTOCOL_VERSION = 8;

const INCOMING = [
  'kdeconnect.ping',
  'kdeconnect.sms.messages',
  'kdeconnect.telephony',
  'kdeconnect.battery',
  'kdeconnect.connectivity_report',
];
const OUTGOING = [
  'kdeconnect.ping',
  'kdeconnect.sms.request',
  'kdeconnect.sms.request_conversations',
  'kdeconnect.sms.request_conversation',
  'kdeconnect.telephony.request_mute',
  'kdeconnect.share.request',
];

function packet(type, body = {}) {
  return { id: Date.now(), type, body };
}

function identityPacket(extra = {}) {
  return packet('kdeconnect.identity', {
    deviceId: config.deviceId(),
    deviceName: config.deviceName(),
    deviceType: 'desktop',
    protocolVersion: PROTOCOL_VERSION,
    incomingCapabilities: INCOMING,
    outgoingCapabilities: OUTGOING,
    ...extra,
  });
}

class LineReader extends EventEmitter {
  constructor(stream) {
    super();
    this.buf = '';
    stream.on('data', (chunk) => {
      this.buf += chunk.toString('utf8');
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        try {
          this.emit('packet', JSON.parse(line));
        } catch (e) {
          this.emit('bad', line);
        }
      }
    });
  }
}

class Connection extends EventEmitter {
  constructor(socket, remoteIdentity) {
    super();
    this.socket = socket;
    this.remote = remoteIdentity;
    const reader = new LineReader(socket);
    reader.on('packet', (p) => {
      this.emit('packet', p);
      this.emit(p.type, p);
    });
    socket.on('close', () => this.emit('close'));
    socket.on('error', (e) => this.emit('error', e));
  }

  send(type, body) {
    const p = packet(type, body);
    this.socket.write(JSON.stringify(p) + '\n');
    return p;
  }

  waitFor(type, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        cleanup();
        reject(new Error(`timeout waiting for ${type}`));
      }, timeoutMs);
      const onPacket = (p) => {
        clearTimeout(t);
        cleanup();
        resolve(p);
      };
      const onClose = () => {
        clearTimeout(t);
        cleanup();
        reject(new Error('connection closed while waiting for ' + type));
      };
      const cleanup = () => {
        this.off(type, onPacket);
        this.off('close', onClose);
      };
      this.on(type, onPacket);
      this.on('close', onClose);
    });
  }

  close() {
    try {
      this.socket.end();
    } catch {}
    try {
      this.socket.destroy();
    } catch {}
  }
}

/**
 * Connect to a KDE Connect device and complete the TLS upgrade.
 * @param {object} opts {host, port, timeout}
 * @returns {Promise<Connection>}
 */
async function connect(opts = {}) {
  // KDE Connect drops a second connection from the same IP/device within 1s
  // (MILLIS_DELAY_BETWEEN_CONNECTIONS_TO_SAME_DEVICE), which shows up as a
  // handshake timeout - so retry a couple of times.
  const retries = opts.retries != null ? opts.retries : 3;
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      return await connectOnce(opts);
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, 1300));
    }
  }
  throw lastErr;
}

function connectOnce({ host = '127.0.0.1', port = DEFAULT_PORT, timeout = 15000 } = {}) {
  const { key, cert } = config.ensureCertificate();

  return new Promise((resolve, reject) => {
    const raw = net.connect({ host, port });
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { raw.destroy(); } catch {}
      reject(err);
    };

    const timer = setTimeout(
      () => fail(new Error(`timed out connecting/handshaking with ${host}:${port}`)),
      timeout
    );

    raw.on('error', fail);

    raw.on('connect', () => {
      // Step 1: send our identity in the clear, as the protocol requires.
      raw.write(JSON.stringify(identityPacket()) + '\n');

      // Step 2: the phone starts the TLS handshake as the client; we are the server.
      const secure = new tls.TLSSocket(raw, {
        isServer: true,
        key,
        cert,
        requestCert: true, // we need its cert to identify/pair the device
        rejectUnauthorized: false, // self-signed on both ends; trust comes from pairing
        minVersion: 'TLSv1.2',
      });
      secure.on('error', fail);
      secure.on('secure', async () => {
        if (settled) return;
        const peerCert = secure.getPeerCertificate();
        const conn = new Connection(secure, {
          host,
          port,
          fingerprint: peerCert && peerCert.fingerprint256,
          certDeviceId: peerCert && peerCert.subject && peerCert.subject.CN,
        });
        try {
          // Step 3 (protocol >= 8): identity is exchanged again, encrypted.
          secure.write(JSON.stringify(identityPacket()) + '\n');
          const id = await conn.waitFor('kdeconnect.identity', 10000);
          Object.assign(conn.remote, id.body);
        } catch (e) {
          clearTimeout(timer);
          settled = true;
          conn.close();
          return reject(new Error('secure identity exchange failed: ' + e.message));
        }
        clearTimeout(timer);
        settled = true;
        resolve(conn);
      });
    });
  });
}

/** Ask the device to pair; resolves true when the user accepts on the phone. */
async function pair(conn, timeoutMs = 120000) {
  // protocol v8 requires a timestamp (seconds) in the pair request
  conn.send('kdeconnect.pair', {
    pair: true,
    timestamp: Math.floor(Date.now() / 1000),
  });
  const reply = await conn.waitFor('kdeconnect.pair', timeoutMs);
  const accepted = !!(reply.body && reply.body.pair);
  if (accepted) {
    config.updateState({
      paired: true,
      pairedDeviceId: conn.remote.deviceId,
      pairedDeviceName: conn.remote.deviceName,
      pairedFingerprint: conn.remote.fingerprint,
      pairedAt: new Date().toISOString(),
    });
  }
  return accepted;
}

function unpair(conn) {
  conn.send('kdeconnect.pair', { pair: false });
  config.updateState({ paired: false });
}

/**
 * Send an SMS. Supports both the legacy (phoneNumber) and current
 * (addresses[] + version) shapes of kdeconnect.sms.request.
 */
function sendSms(conn, numbers, text) {
  const list = Array.isArray(numbers) ? numbers : [numbers];
  return conn.send('kdeconnect.sms.request', {
    sendSms: true,
    version: 2,
    addresses: list.map((address) => ({ address: String(address) })),
    phoneNumber: String(list[0]),
    messageBody: String(text),
    attachments: [],
  });
}

/** Ask for the list of conversations (one newest message per thread). */
async function requestConversations(conn, timeoutMs = 20000) {
  conn.send('kdeconnect.sms.request_conversations', {});
  const out = [];
  // The phone answers with several kdeconnect.sms.messages packets, one per
  // thread, so collect until it goes quiet.
  await collect(conn, 'kdeconnect.sms.messages', out, timeoutMs, 2500);
  return out.flatMap((p) => (p.body && p.body.messages) || []);
}

/** Ask for the messages of one thread (newest first). */
async function requestConversation(conn, threadId, { number = 25, timeoutMs = 20000 } = {}) {
  conn.send('kdeconnect.sms.request_conversation', {
    threadID: Number(threadId),
    rangeStartTimestamp: -1,
    numberToRequest: number,
  });
  const out = [];
  await collect(conn, 'kdeconnect.sms.messages', out, timeoutMs, 2500);
  return out.flatMap((p) => (p.body && p.body.messages) || []);
}

// Collect packets of a type until `quietMs` passes with no new one (or hardMs).
function collect(conn, type, sink, hardMs, quietMs) {
  return new Promise((resolve) => {
    let quiet = setTimeout(done, quietMs);
    const hard = setTimeout(done, hardMs);
    const onPacket = (p) => {
      sink.push(p);
      clearTimeout(quiet);
      quiet = setTimeout(done, quietMs);
    };
    function done() {
      clearTimeout(quiet);
      clearTimeout(hard);
      conn.off(type, onPacket);
      resolve(sink);
    }
    conn.on(type, onPacket);
  });
}

module.exports = {
  DEFAULT_PORT,
  connect,
  pair,
  unpair,
  sendSms,
  requestConversations,
  requestConversation,
  identityPacket,
  Connection,
};
