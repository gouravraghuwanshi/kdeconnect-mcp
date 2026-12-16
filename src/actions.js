'use strict';
// High level operations on an open Connection. Shared by the CLI and the MCP server.

const client = require('./client');

/** Collect every packet of `type` until `quietMs` of silence (or `hardMs` total). */
function collect(conn, types, { hardMs = 20000, quietMs = 2000 } = {}) {
  const list = Array.isArray(types) ? types : [types];
  return new Promise((resolve) => {
    const sink = [];
    let quiet = setTimeout(done, quietMs);
    const hard = setTimeout(done, hardMs);
    const onPacket = (p) => {
      if (!list.includes(p.type)) return;
      sink.push(p);
      clearTimeout(quiet);
      quiet = setTimeout(done, quietMs);
    };
    function done() {
      clearTimeout(quiet);
      clearTimeout(hard);
      conn.off('packet', onPacket);
      resolve(sink);
    }
    conn.on('packet', onPacket);
  });
}

/* ---------------------------------------------------------------- SMS ---- */

function sendSms(conn, numbers, message) {
  client.sendSms(conn, numbers, message);
  return { sent: true, to: [].concat(numbers), message };
}

// type: 1 = received, 2 = sent
function formatMessage(m) {
  return {
    threadId: m.thread_id,
    date: m.date ? new Date(Number(m.date)).toISOString() : null,
    direction: m.type === 2 ? 'sent' : 'received',
    address: (m.addresses && m.addresses[0] && m.addresses[0].address) || null,
    read: !!m.read,
    body: m.body,
  };
}

async function listConversations(conn, { limit = 20 } = {}) {
  conn.send('kdeconnect.sms.request_conversations', {});
  const packets = await collect(conn, 'kdeconnect.sms.messages', { quietMs: 2500 });
  return packets
    .flatMap((p) => (p.body && p.body.messages) || [])
    .map(formatMessage)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    .slice(0, limit);
}

async function findThreadId(conn, numberOrId) {
  if (/^\d{1,9}$/.test(String(numberOrId))) return Number(numberOrId);
  const digits = String(numberOrId).replace(/\D/g, '').slice(-10);
  const convos = await listConversations(conn, { limit: 500 });
  const hit = convos.find(
    (m) =>
      (m.address || '').replace(/\D/g, '').endsWith(digits) ||
      (m.address || '').toLowerCase() === String(numberOrId).toLowerCase()
  );
  if (!hit) throw new Error('no conversation found for ' + numberOrId);
  return hit.threadId;
}

async function readConversation(conn, target, { limit = 25 } = {}) {
  const threadId = await findThreadId(conn, target);
  conn.send('kdeconnect.sms.request_conversation', {
    threadID: Number(threadId),
    rangeStartTimestamp: -1,
    numberToRequest: limit,
  });
  const packets = await collect(conn, 'kdeconnect.sms.messages', { quietMs: 2500 });
  return packets
    .flatMap((p) => (p.body && p.body.messages) || [])
    .map(formatMessage)
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}

/* ----------------------------------------------------------- contacts ---- */

function parseVcard(vcard) {
  const out = { name: null, numbers: [] };
  for (const raw of String(vcard).split(/\r?\n/)) {
    const line = raw.trim();
    if (/^FN[;:]/i.test(line)) out.name = line.slice(line.indexOf(':') + 1).trim();
    else if (/^TEL[;:]/i.test(line)) {
      const v = line.slice(line.indexOf(':') + 1).trim();
      if (v) out.numbers.push(v);
    }
  }
  return out;
}

async function listContacts(conn, { query = null, limit = 50 } = {}) {
  conn.send('kdeconnect.contacts.request_all_uids_timestamps', {});
  const [reply] = await collect(conn, 'kdeconnect.contacts.response_uids_timestamps', {
    hardMs: 20000,
    quietMs: 2000,
  });
  const uids = (reply && reply.body && reply.body.uids) || [];
  if (!uids.length) return [];
  conn.send('kdeconnect.contacts.request_vcards_by_uid', { uids });
  const packets = await collect(conn, 'kdeconnect.contacts.response_vcards', {
    hardMs: 30000,
    quietMs: 2500,
  });
  const contacts = [];
  for (const p of packets) {
    for (const uid of (p.body && p.body.uids) || []) {
      const card = p.body[uid];
      if (card) contacts.push({ uid, ...parseVcard(card) });
    }
  }
  const q = query && query.toLowerCase();
  return contacts
    .filter(
      (c) =>
        !q ||
        (c.name || '').toLowerCase().includes(q) ||
        c.numbers.some((n) => n.replace(/\D/g, '').includes(q.replace(/\D/g, '')))
    )
    .slice(0, limit);
}

/* -------------------------------------------------------- misc actions --- */

function ping(conn, message) {
  conn.send('kdeconnect.ping', message ? { message: String(message) } : {});
  return { sent: true, message: message || null };
}

function ringPhone(conn) {
  conn.send('kdeconnect.findmyphone.request', {});
  return { ringing: true };
}

function muteCall(conn) {
  conn.send('kdeconnect.telephony.request_mute', {});
  return { muted: true };
}

function notify(conn, { title, text, appName = 'Saturn', id, clearable = true } = {}) {
  conn.send('kdeconnect.notification', {
    id: String(id || Date.now()),
    appName,
    title: String(title || ''),
    text: String(text || ''),
    ticker: `${title || ''} ${text || ''}`.trim(),
    isClearable: clearable !== false,
    time: String(Date.now()),
  });
  return { sent: true, title, text };
}

async function listNotifications(conn) {
  conn.send('kdeconnect.notification.request', { request: true });
  const packets = await collect(conn, 'kdeconnect.notification', { quietMs: 2000 });
  return packets
    .map((p) => p.body)
    .filter((b) => b && !b.isCancel && b.id)
    .map((b) => ({
      id: b.id,
      app: b.appName,
      title: b.title,
      text: b.text,
      ticker: b.ticker,
      time: b.time ? new Date(Number(b.time)).toISOString() : null,
      clearable: !!b.isClearable,
      actions: b.actions || [],
      repliable: !!b.requestReplyId,
      replyId: b.requestReplyId || null,
    }));
}

function dismissNotification(conn, id) {
  conn.send('kdeconnect.notification.request', { cancel: String(id) });
  return { dismissed: String(id) };
}

function replyToNotification(conn, replyId, message) {
  conn.send('kdeconnect.notification.reply', {
    requestReplyId: String(replyId),
    message: String(message),
  });
  return { replied: true };
}

function setClipboard(conn, content) {
  conn.send('kdeconnect.clipboard', { content: String(content) });
  return { set: true, length: String(content).length };
}

async function getClipboard(conn, { timeoutMs = 4000 } = {}) {
  // The phone pushes its clipboard on connect (clipboard.connect) and on change.
  const packets = await collect(conn, ['kdeconnect.clipboard', 'kdeconnect.clipboard.connect'], {
    hardMs: timeoutMs,
    quietMs: timeoutMs,
  });
  const last = packets[packets.length - 1];
  return { content: (last && last.body && last.body.content) || null };
}

function shareUrl(conn, url) {
  conn.send('kdeconnect.share.request', { url: String(url) });
  return { shared: String(url) };
}

function shareText(conn, text) {
  conn.send('kdeconnect.share.request', { text: String(text) });
  return { shared: true };
}

async function deviceStatus(conn, { waitMs = 2500 } = {}) {
  // battery / connectivity packets are pushed shortly after connecting
  const packets = await collect(conn, ['kdeconnect.battery', 'kdeconnect.connectivity_report'], {
    hardMs: waitMs,
    quietMs: waitMs,
  });
  const battery = packets.filter((p) => p.type === 'kdeconnect.battery').pop();
  const conn4 = packets.filter((p) => p.type === 'kdeconnect.connectivity_report').pop();
  return {
    device: {
      name: conn.remote.deviceName,
      id: conn.remote.deviceId,
      type: conn.remote.deviceType,
      protocolVersion: conn.remote.protocolVersion,
      host: conn.remote.host,
    },
    battery: battery
      ? { charge: battery.body.currentCharge, charging: !!battery.body.isCharging }
      : null,
    connectivity: conn4 ? conn4.body.signalStrengths || null : null,
    capabilities: conn.remote.incomingCapabilities || [],
  };
}

/* ------------------------------------------------------------- media ----- */

async function listPlayers(conn) {
  conn.send('kdeconnect.mpris.request', { requestPlayerList: true });
  const packets = await collect(conn, 'kdeconnect.mpris', { hardMs: 8000, quietMs: 1500 });
  const players = new Set();
  for (const p of packets) for (const n of (p.body && p.body.playerList) || []) players.add(n);
  return [...players];
}

async function mediaControl(conn, action, { player } = {}) {
  let target = player;
  if (!target) {
    const players = await listPlayers(conn);
    target = players[0];
    if (!target) throw new Error('no media player is active on the phone');
  }
  const body = { player: target };
  if (action === 'volume') throw new Error('use setPlayerVolume');
  body.action = action; // PlayPause | Play | Pause | Next | Previous | Stop
  conn.send('kdeconnect.mpris.request', body);
  return { player: target, action };
}

async function nowPlaying(conn, { player } = {}) {
  const players = await listPlayers(conn);
  const target = player || players[0];
  if (!target) return { player: null };
  conn.send('kdeconnect.mpris.request', { player: target, requestNowPlaying: true });
  const packets = await collect(conn, 'kdeconnect.mpris', { hardMs: 8000, quietMs: 1500 });
  const info = packets.map((p) => p.body).filter((b) => b && (b.title || b.nowPlaying)).pop();
  return info
    ? {
        player: target,
        title: info.title || info.nowPlaying,
        artist: info.artist,
        album: info.album,
        isPlaying: info.isPlaying,
        volume: info.volume,
        length: info.length,
        position: info.pos,
      }
    : { player: target };
}

/* --------------------------------------------------------- run command --- */

async function listCommands(conn) {
  conn.send('kdeconnect.runcommand.request', { requestCommandList: true });
  const packets = await collect(conn, 'kdeconnect.runcommand', { hardMs: 8000, quietMs: 1500 });
  const body = packets.map((p) => p.body).pop();
  if (!body || !body.commandList) return [];
  let list = body.commandList;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  return Object.entries(list).map(([key, v]) => ({ key, name: v.name, command: v.command }));
}

function runCommand(conn, key) {
  conn.send('kdeconnect.runcommand.request', { key: String(key) });
  return { triggered: String(key) };
}

module.exports = {
  collect,
  sendSms,
  listConversations,
  readConversation,
  findThreadId,
  listContacts,
  ping,
  ringPhone,
  muteCall,
  notify,
  listNotifications,
  dismissNotification,
  replyToNotification,
  setClipboard,
  getClipboard,
  shareUrl,
  shareText,
  deviceStatus,
  listPlayers,
  mediaControl,
  nowPlaying,
  listCommands,
  runCommand,
};
