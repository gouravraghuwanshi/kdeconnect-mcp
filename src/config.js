'use strict';
// Config + self-signed certificate handling for the KDE Connect peer.
// KDE Connect requires the TLS certificate's CN to equal our deviceId.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');

const CONFIG_DIR =
  process.env.SATURN_KDC_HOME ||
  path.join(os.homedir(), '.config', 'saturn-kdeconnect');

const KEY_FILE = path.join(CONFIG_DIR, 'private.pem');
const CERT_FILE = path.join(CONFIG_DIR, 'certificate.pem');
const STATE_FILE = path.join(CONFIG_DIR, 'state.json');

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(state) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  return state;
}

function updateState(patch) {
  return writeState({ ...readState(), ...patch });
}

function deviceId() {
  const state = readState();
  if (state.deviceId) return state.deviceId;
  // KDE Connect only accepts [A-Za-z0-9_-] in device ids.
  const id = '_' + crypto.randomBytes(16).toString('hex') + '_';
  updateState({ deviceId: id });
  return id;
}

function deviceName() {
  return readState().deviceName || process.env.SATURN_KDC_NAME || 'Saturn';
}

// Generate (once) a self-signed RSA cert with CN = deviceId, like kdeconnectd does.
function ensureCertificate() {
  if (fs.existsSync(KEY_FILE) && fs.existsSync(CERT_FILE)) {
    return {
      key: fs.readFileSync(KEY_FILE, 'utf8'),
      cert: fs.readFileSync(CERT_FILE, 'utf8'),
    };
  }

  const id = deviceId();
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + crypto.randomBytes(8).toString('hex');

  const now = new Date();
  cert.validity.notBefore = new Date(now.getTime() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(now.getTime() + 10 * 365 * 24 * 3600 * 1000);

  const attrs = [
    { name: 'commonName', value: id },
    { name: 'organizationName', value: 'KDE' },
    { name: 'organizationalUnitName', value: 'KDE Connect' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  const pemKey = forge.pki.privateKeyToPem(keys.privateKey);
  const pemCert = forge.pki.certificateToPem(cert);

  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(KEY_FILE, pemKey, { mode: 0o600 });
  fs.writeFileSync(CERT_FILE, pemCert, { mode: 0o644 });
  return { key: pemKey, cert: pemCert };
}

module.exports = {
  CONFIG_DIR,
  readState,
  writeState,
  updateState,
  deviceId,
  deviceName,
  ensureCertificate,
};
