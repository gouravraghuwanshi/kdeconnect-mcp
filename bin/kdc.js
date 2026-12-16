#!/usr/bin/env node
'use strict';
// kdc - drive the KDE Connect app on an Android phone from a terminal.

const client = require('../src/client');
const actions = require('../src/actions');
const config = require('../src/config');

const USAGE = `kdc - KDE Connect from the terminal

Pairing
  kdc pair [--name N]                 request pairing (accept on the phone)
  kdc unpair                          drop the pairing
  kdc id                              our device id / pairing state
  kdc status                          phone name, battery, signal

Messaging
  kdc sms -n <number> [-n <n2>] <text>
  kdc sms <number> <text>
  kdc threads [-l N]                  list conversations
  kdc read <threadId|number> [-l N]   read a conversation
  kdc contacts [query] [-l N]         list/search contacts

Phone
  kdc ping [text]                     ping notification
  kdc ring                            ring the phone (find my phone)
  kdc mute                            mute a ringing call
  kdc notify <title> [text]           show a notification
  kdc notifications                   list active notifications
  kdc dismiss <id>                    dismiss a notification
  kdc reply <replyId> <text>          reply to a repliable notification
  kdc clipboard [text]                get (no arg) or set the clipboard
  kdc share <url|text>                open a URL / share text on the phone
  kdc media <PlayPause|Play|Pause|Next|Previous|Stop>
  kdc playing                         now playing
  kdc commands                        list KDE Connect "run command" entries
  kdc run <key>                       trigger one of them

MCP
  kdc mcp                             run as an MCP server on stdio

Options
  --host H (default 127.0.0.1)  --port P (1716)  -l/--limit N
  --json   machine readable      --wait ms       --name N
`;

function parseArgs(argv) {
  const opts = { numbers: [], rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host') opts.host = argv[++i];
    else if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--name') opts.name = argv[++i];
    else if (a === '--wait') opts.wait = Number(argv[++i]);
    else if (a === '--json') opts.json = true;
    else if (a === '-l' || a === '--limit') opts.limit = Number(argv[++i]);
    else if (a === '-n' || a === '--number' || a === '--to') opts.numbers.push(argv[++i]);
    else if (a === '-h' || a === '--help') opts.help = true;
    else opts.rest.push(a);
  }
  return opts;
}

function msgLine(m) {
  const when = m.date ? m.date.replace('T', ' ').slice(0, 16) : '';
  const arrow = m.direction === 'sent' ? '->' : '<-';
  return `[${m.threadId}] ${when} ${arrow} ${m.address}: ${String(m.body || '').replace(/\s+/g, ' ')}`;
}

function print(opts, value, human) {
  if (opts.json) console.log(JSON.stringify(value, null, 2));
  else console.log(typeof human === 'function' ? human(value) : human);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv.shift();
  const opts = parseArgs(argv);

  if (!cmd || opts.help || cmd === 'help' || cmd === '--help') {
    console.log(USAGE);
    return 0;
  }
  if (cmd === 'mcp') return require('../src/mcp-server').start(), new Promise(() => {});
  if (opts.name) config.updateState({ deviceName: opts.name });
  if (cmd === 'id') {
    config.ensureCertificate();
    const s = config.readState();
    print(opts, s, JSON.stringify(s, null, 2));
    return 0;
  }

  const host = opts.host || process.env.KDECONNECT_HOST || '127.0.0.1';
  const port = opts.port || Number(process.env.KDECONNECT_PORT) || client.DEFAULT_PORT;
  const conn = await client.connect({ host, port });
  conn.on('error', () => {});
  const limit = opts.limit;
  let code = 0;

  try {
    switch (cmd) {
      case 'pair': {
        if (config.readState().paired) {
          console.error(
            'Already paired. Pairing again would UNPAIR the device (KDE Connect treats a\n' +
              'pair request from a trusted device as an unpair). Run `kdc unpair` first if\n' +
              'you really want to re-pair.'
          );
          code = 1;
          break;
        }
        process.stderr.write('Pair request sent - accept it on the phone...\n');
        const ok = await client.pair(conn, opts.wait || 120000);
        print(opts, { paired: ok }, ok ? 'Paired.' : 'Pairing rejected.');
        code = ok ? 0 : 1;
        break;
      }
      case 'unpair':
        client.unpair(conn);
        await new Promise((r) => setTimeout(r, 500));
        print(opts, { paired: false }, 'Unpaired.');
        break;
      case 'status': {
        const s = await actions.deviceStatus(conn);
        print(
          opts,
          s,
          (v) =>
            `${v.device.name} (${v.device.type}, protocol v${v.device.protocolVersion}) @ ${v.device.host}\n` +
            `battery: ${v.battery ? v.battery.charge + '%' + (v.battery.charging ? ' charging' : '') : 'unknown'}\n` +
            `paired: ${!!config.readState().paired}`
        );
        break;
      }
      case 'sms': {
        const numbers = opts.numbers.slice();
        const rest = opts.rest.slice();
        if (!numbers.length && rest.length >= 2) numbers.push(rest.shift());
        const text = rest.join(' ');
        if (!numbers.length || !text) {
          console.error('usage: kdc sms -n <number> <message>');
          code = 2;
          break;
        }
        const r = actions.sendSms(conn, numbers, text);
        await new Promise((res) => setTimeout(res, 1500));
        print(opts, r, `SMS sent to ${numbers.join(', ')}.`);
        break;
      }
      case 'threads': {
        const list = await actions.listConversations(conn, { limit: limit || 20 });
        print(opts, list, (v) => v.map(msgLine).join('\n') || '(no conversations)');
        break;
      }
      case 'read': {
        if (!opts.rest[0]) {
          console.error('usage: kdc read <threadId|number>');
          code = 2;
          break;
        }
        const list = await actions.readConversation(conn, opts.rest[0], { limit: limit || 25 });
        print(opts, list, (v) => v.map(msgLine).join('\n') || '(empty)');
        break;
      }
      case 'contacts': {
        const list = await actions.listContacts(conn, {
          query: opts.rest.join(' ') || null,
          limit: limit || 50,
        });
        print(
          opts,
          list,
          (v) => v.map((c) => `${c.name || '(no name)'}: ${c.numbers.join(', ')}`).join('\n') || '(none)'
        );
        break;
      }
      case 'ping':
        print(opts, actions.ping(conn, opts.rest.join(' ')), 'Ping sent.');
        await new Promise((r) => setTimeout(r, 600));
        break;
      case 'ring':
        print(opts, actions.ringPhone(conn), 'Ringing.');
        await new Promise((r) => setTimeout(r, 600));
        break;
      case 'mute':
        print(opts, actions.muteCall(conn), 'Muted.');
        await new Promise((r) => setTimeout(r, 600));
        break;
      case 'notify': {
        const [title, ...body] = opts.rest;
        if (!title) {
          console.error('usage: kdc notify <title> [text]');
          code = 2;
          break;
        }
        print(opts, actions.notify(conn, { title, text: body.join(' ') }), 'Notification sent.');
        await new Promise((r) => setTimeout(r, 600));
        break;
      }
      case 'notifications': {
        const list = await actions.listNotifications(conn);
        print(
          opts,
          list,
          (v) =>
            v
              .map(
                (n) =>
                  `${n.id}  ${n.app}: ${n.title || ''} ${String(n.text || '').replace(/\s+/g, ' ')}` +
                  (n.repliable ? `  [reply: ${n.replyId}]` : '')
              )
              .join('\n') || '(none)'
        );
        break;
      }
      case 'dismiss':
        print(opts, actions.dismissNotification(conn, opts.rest[0]), 'Dismissed.');
        await new Promise((r) => setTimeout(r, 600));
        break;
      case 'reply': {
        const [replyId, ...text] = opts.rest;
        print(opts, actions.replyToNotification(conn, replyId, text.join(' ')), 'Replied.');
        await new Promise((r) => setTimeout(r, 800));
        break;
      }
      case 'clipboard': {
        if (opts.rest.length) {
          print(opts, actions.setClipboard(conn, opts.rest.join(' ')), 'Clipboard set.');
          await new Promise((r) => setTimeout(r, 600));
        } else {
          const r = await actions.getClipboard(conn);
          print(opts, r, r.content === null ? '(clipboard not shared)' : r.content);
        }
        break;
      }
      case 'share': {
        const arg = opts.rest.join(' ');
        const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(arg);
        print(
          opts,
          isUrl ? actions.shareUrl(conn, arg) : actions.shareText(conn, arg),
          isUrl ? 'URL opened on the phone.' : 'Text shared.'
        );
        await new Promise((r) => setTimeout(r, 800));
        break;
      }
      case 'media':
        print(opts, await actions.mediaControl(conn, opts.rest[0] || 'PlayPause'), 'Sent.');
        break;
      case 'playing': {
        const r = await actions.nowPlaying(conn);
        print(opts, r, (v) => (v.title ? `${v.title} - ${v.artist || ''} (${v.player})` : '(nothing playing)'));
        break;
      }
      case 'commands': {
        const list = await actions.listCommands(conn);
        print(opts, list, (v) => v.map((c) => `${c.key}  ${c.name}: ${c.command}`).join('\n') || '(none)');
        break;
      }
      case 'run':
        print(opts, actions.runCommand(conn, opts.rest[0]), 'Triggered.');
        await new Promise((r) => setTimeout(r, 800));
        break;
      default:
        console.error(`unknown command: ${cmd}\n`);
        console.log(USAGE);
        code = 2;
    }
  } finally {
    conn.close();
  }
  return code;
}

main().then(
  (c) => process.exit(c || 0),
  (e) => {
    console.error('error: ' + e.message);
    process.exit(1);
  }
);
