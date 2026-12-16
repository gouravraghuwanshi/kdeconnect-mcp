'use strict';
// MCP (Model Context Protocol) server over stdio, exposing a paired Android
// phone running the KDE Connect app as tools for any agent.
//
// Hand rolled JSON-RPC 2.0 so the package stays dependency-light.

const client = require('./client');
const actions = require('./actions');
const config = require('./config');

const PROTOCOL = '2024-11-05';
const pkg = require('../package.json');

const HOST = process.env.KDECONNECT_HOST || '127.0.0.1';
const PORT = Number(process.env.KDECONNECT_PORT || client.DEFAULT_PORT);

// One long lived connection, reused by every tool call: the phone rate limits
// reconnections from the same IP to one per second.
let shared = null;
let connecting = null;

async function getConnection() {
  if (shared && !shared.socket.destroyed) return shared;
  if (!connecting) {
    connecting = client
      .connect({ host: HOST, port: PORT })
      .then((conn) => {
        conn.on('error', () => {});
        conn.on('close', () => {
          if (shared === conn) shared = null;
        });
        shared = conn;
        connecting = null;
        return conn;
      })
      .catch((e) => {
        connecting = null;
        throw e;
      });
  }
  return connecting;
}

/** Run `fn` with a live connection to the phone, reconnecting once if needed. */
async function withConnection(fn) {
  try {
    return await fn(await getConnection());
  } catch (e) {
    if (!/closed|ECONNRESET|EPIPE|socket/i.test(e.message)) throw e;
    shared = null;
    return fn(await getConnection());
  }
}

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });

const TOOLS = [
  {
    name: 'send_sms',
    description:
      'Send an SMS/MMS from the paired Android phone. Accepts one or more recipient numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          oneOf: [str('Phone number'), { type: 'array', items: { type: 'string' } }],
          description: 'Recipient phone number, or array of numbers for a group message',
        },
        message: str('Text of the message'),
      },
      required: ['to', 'message'],
    },
    handler: (a, conn) => actions.sendSms(conn, a.to, a.message),
  },
  {
    name: 'list_conversations',
    description:
      'List SMS conversations on the phone, newest message of each thread first. Use to find a threadId.',
    inputSchema: {
      type: 'object',
      properties: { limit: num('Max conversations (default 20)') },
    },
    handler: (a, conn) => actions.listConversations(conn, { limit: a.limit || 20 }),
  },
  {
    name: 'read_conversation',
    description:
      'Read messages of one SMS conversation, oldest first. Target can be a threadId or a phone number.',
    inputSchema: {
      type: 'object',
      properties: {
        target: str('threadId (digits) or phone number'),
        limit: num('Max messages (default 25)'),
      },
      required: ['target'],
    },
    handler: (a, conn) => actions.readConversation(conn, a.target, { limit: a.limit || 25 }),
  },
  {
    name: 'list_contacts',
    description: 'List or search the phone\'s contacts (name + phone numbers).',
    inputSchema: {
      type: 'object',
      properties: {
        query: str('Optional name or number fragment to filter by'),
        limit: num('Max contacts (default 50)'),
      },
    },
    handler: (a, conn) => actions.listContacts(conn, { query: a.query, limit: a.limit || 50 }),
  },
  {
    name: 'device_status',
    description:
      'Status of the paired phone: name, battery level/charging, mobile signal, available capabilities.',
    inputSchema: { type: 'object', properties: {} },
    handler: (a, conn) => actions.deviceStatus(conn),
  },
  {
    name: 'send_notification',
    description: 'Show a notification on the phone.',
    inputSchema: {
      type: 'object',
      properties: {
        title: str('Notification title'),
        text: str('Notification body'),
        appName: str('App name shown on the notification (default Saturn)'),
      },
      required: ['title'],
    },
    handler: (a, conn) => actions.notify(conn, a),
  },
  {
    name: 'list_notifications',
    description: 'List the notifications currently showing on the phone.',
    inputSchema: { type: 'object', properties: {} },
    handler: (a, conn) => actions.listNotifications(conn),
  },
  {
    name: 'dismiss_notification',
    description: 'Dismiss a phone notification by its id (from list_notifications).',
    inputSchema: {
      type: 'object',
      properties: { id: str('Notification id') },
      required: ['id'],
    },
    handler: (a, conn) => actions.dismissNotification(conn, a.id),
  },
  {
    name: 'reply_to_notification',
    description:
      'Reply to a repliable notification (e.g. a chat app) using its replyId from list_notifications.',
    inputSchema: {
      type: 'object',
      properties: { replyId: str('replyId from list_notifications'), message: str('Reply text') },
      required: ['replyId', 'message'],
    },
    handler: (a, conn) => actions.replyToNotification(conn, a.replyId, a.message),
  },
  {
    name: 'ring_phone',
    description: 'Ring the phone at full volume to find it (KDE Connect find-my-phone).',
    inputSchema: { type: 'object', properties: {} },
    handler: (a, conn) => actions.ringPhone(conn),
  },
  {
    name: 'mute_call',
    description: 'Mute a currently ringing phone call.',
    inputSchema: { type: 'object', properties: {} },
    handler: (a, conn) => actions.muteCall(conn),
  },
  {
    name: 'ping',
    description: 'Send a ping notification to the phone (connectivity check).',
    inputSchema: { type: 'object', properties: { message: str('Optional ping text') } },
    handler: (a, conn) => actions.ping(conn, a.message),
  },
  {
    name: 'get_clipboard',
    description: 'Read the phone clipboard (as last pushed by KDE Connect).',
    inputSchema: { type: 'object', properties: {} },
    handler: (a, conn) => actions.getClipboard(conn),
  },
  {
    name: 'set_clipboard',
    description: 'Set the phone clipboard contents.',
    inputSchema: {
      type: 'object',
      properties: { content: str('Text to put on the clipboard') },
      required: ['content'],
    },
    handler: (a, conn) => actions.setClipboard(conn, a.content),
  },
  {
    name: 'share',
    description: 'Open a URL on the phone, or share a piece of text to it.',
    inputSchema: {
      type: 'object',
      properties: { url: str('URL to open on the phone'), text: str('Text to share') },
    },
    handler: (a, conn) =>
      a.url ? actions.shareUrl(conn, a.url) : actions.shareText(conn, a.text),
  },
  {
    name: 'media_control',
    description:
      'Control media playback on the phone: PlayPause, Play, Pause, Next, Previous or Stop.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['PlayPause', 'Play', 'Pause', 'Next', 'Previous', 'Stop'],
        },
        player: str('Optional player name (default: first active player)'),
      },
      required: ['action'],
    },
    handler: (a, conn) => actions.mediaControl(conn, a.action, { player: a.player }),
  },
  {
    name: 'now_playing',
    description: 'What the phone is currently playing (title, artist, play state).',
    inputSchema: { type: 'object', properties: { player: str('Optional player name') } },
    handler: (a, conn) => actions.nowPlaying(conn, { player: a.player }),
  },
  {
    name: 'list_commands',
    description: 'List the commands configured in the phone\'s KDE Connect "Run commands" plugin.',
    inputSchema: { type: 'object', properties: {} },
    handler: (a, conn) => actions.listCommands(conn),
  },
  {
    name: 'run_command',
    description: 'Trigger one of the phone\'s configured KDE Connect commands by key.',
    inputSchema: {
      type: 'object',
      properties: { key: str('Command key from list_commands') },
      required: ['key'],
    },
    handler: (a, conn) => actions.runCommand(conn, a.key),
  },
];

/* ----------------------------------------------------------- transport --- */

function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function result(id, value) {
  write({ jsonrpc: '2.0', id, result: value });
}

function error(id, code, message) {
  write({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handle(req) {
  const { id, method, params } = req;

  switch (method) {
    case 'initialize':
      return result(id, {
        protocolVersion: PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'kdeconnect', version: pkg.version },
      });

    case 'notifications/initialized':
    case 'initialized':
      return; // notification, no reply

    case 'ping':
      return result(id, {});

    case 'tools/list':
      return result(id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      });

    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === (params && params.name));
      if (!tool) return error(id, -32602, `unknown tool: ${params && params.name}`);
      try {
        const value = await withConnection((conn) => tool.handler(params.arguments || {}, conn));
        return result(id, {
          content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        });
      } catch (e) {
        return result(id, {
          content: [{ type: 'text', text: `error: ${e.message}` }],
          isError: true,
        });
      }
    }

    default:
      if (id === undefined) return; // unknown notification
      return error(id, -32601, `method not found: ${method}`);
  }
}

function start() {
  if (!config.readState().paired) {
    process.stderr.write(
      'kdeconnect-mcp: not paired yet. Run `kdc pair` and accept the request on the phone.\n'
    );
  }
  let buf = '';
  let pending = 0;
  let stdinEnded = false;
  const maybeExit = () => {
    if (stdinEnded && pending === 0) process.exit(0);
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        error(null, -32700, 'parse error');
        continue;
      }
      pending++;
      Promise.resolve(handle(req))
        .catch((e) => {
          if (req.id !== undefined) error(req.id, -32603, e.message);
        })
        .finally(() => {
          pending--;
          maybeExit();
        });
    }
  });
  process.stdin.on('end', () => {
    stdinEnded = true;
    maybeExit();
  });
}

module.exports = { start, TOOLS };
