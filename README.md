# kdeconnect-mcp

Use your Android phone from a terminal — or from an AI agent — through the
[KDE Connect](https://kdeconnect.kde.org/) app.

It is a tiny Node implementation of the KDE Connect protocol (v8) that pairs
with the KDE Connect app like a desktop would, and exposes it two ways:

- **`kdc`** — a CLI: `kdc sms -n 555123 "hi"`, `kdc threads`, `kdc ring`, …
- **`kdeconnect-mcp`** — an **MCP server** (stdio) so agents like Claude Code,
  Saturn, Cline, Cursor, or anything else that speaks MCP can text people, read
  SMS, show notifications, control media and more.

It works **on the phone itself** (e.g. Termux / Saturn talking to the KDE
Connect app over `127.0.0.1`, which is how it gets real `sendTextMessage` SMS
without being the default SMS app) and **from a computer on the same network**
(`--host 192.168.x.y`).

No KDE, no D-Bus, no `kdeconnect-cli` required — just Node ≥ 18.

## Install

```bash
npm install -g kdeconnect-mcp     # or: npx kdeconnect-mcp
```

## Pair (once)

Make sure the KDE Connect app is installed and running on the phone, then:

```bash
kdc pair --name "My Agent"     # accept the request in the KDE Connect app
kdc status
```

The pairing, device id and self-signed certificate are stored in
`~/.config/saturn-kdeconnect/`.

> **Don't run `kdc pair` again once paired.** KDE Connect treats a pair request
> from an already-trusted device as an *unpair* (pair request and pair accept
> are the same packet). `kdc` refuses by default; use `kdc unpair` first if you
> really mean it.

## CLI

```bash
kdc sms -n 5551234567 "on my way"      # really sends, no UI tap needed
kdc sms -n A -n B "group message"
kdc threads -l 20                      # conversations, newest first
kdc read 5551234567 -l 25              # or: kdc read <threadId>
kdc contacts alice

kdc status                             # battery, signal, capabilities
kdc notify "Build finished" "all tests green"
kdc notifications                      # list what's on the phone
kdc reply <replyId> "ok"               # reply to a chat notification
kdc dismiss <id>
kdc ring                               # find my phone
kdc mute                               # mute a ringing call
kdc clipboard "text"                   # set; no argument = read
kdc share https://example.com          # open a URL on the phone
kdc media PlayPause                    # Play/Pause/Next/Previous/Stop
kdc playing
kdc commands && kdc run <key>          # KDE Connect "Run commands" plugin
kdc <any command> --json               # machine readable
```

Remote phone: `--host 192.168.1.42` (or `KDECONNECT_HOST`), `--port` /
`KDECONNECT_PORT` default `1716`.

## MCP server

```bash
kdeconnect-mcp        # speaks MCP over stdio
```

Example client config (Claude Code / Claude Desktop style `mcpServers`):

```json
{
  "mcpServers": {
    "kdeconnect": {
      "command": "npx",
      "args": ["-y", "kdeconnect-mcp"],
      "env": { "KDECONNECT_HOST": "127.0.0.1" }
    }
  }
}
```

In Saturn: *Connectors → add an MCP server* with command `kdeconnect-mcp`.

In [Pi](https://pi.dev):

```bash
pi mcp add kdeconnect -- npx -y kdeconnect-mcp   # MCP tools
pi install npm:kdeconnect-mcp                    # + a `kdeconnect` skill for the CLI
```

### Tools

| tool | what it does |
| --- | --- |
| `send_sms` | send an SMS/MMS to one or more numbers |
| `list_conversations` | newest message of each SMS thread |
| `read_conversation` | messages of a thread (by threadId or number) |
| `list_contacts` | list/search phone contacts |
| `device_status` | name, battery, signal, capabilities |
| `send_notification` | show a notification on the phone |
| `list_notifications` | what is currently in the notification shade |
| `dismiss_notification` | dismiss one |
| `reply_to_notification` | reply inline to a chat notification |
| `ring_phone` | find-my-phone ring |
| `mute_call` | mute a ringing call |
| `ping` | connectivity check |
| `get_clipboard` / `set_clipboard` | phone clipboard |
| `share` | open a URL on the phone or share text |
| `media_control` / `now_playing` | MPRIS media control |
| `list_commands` / `run_command` | KDE Connect "Run commands" entries |

Each tool opens (and reuses) one TLS link to the phone.

## Permissions

Tools only work if the matching KDE Connect plugin is enabled and has its
Android permissions: SMS tools need SEND_SMS/READ_SMS/READ_PHONE_STATE,
`list_contacts` needs READ_CONTACTS, notification tools need notification
access, clipboard sharing is limited by Android 10+ restrictions. Check
*KDE Connect → device → Plugin settings*.

## Protocol notes

Useful if you want to hack on it (all verified against the upstream Android
source):

- We open the TCP connection to the phone's port 1716 and send a plaintext
  identity packet. The phone then becomes the **TLS client**, so this library is
  the **TLS server** (`isServer: true, requestCert: true`). Doing it the other
  way round fails with `unexpected message`.
- Protocol v8 re-exchanges the identity packet *inside* TLS before anything else.
- Packets are newline-delimited JSON: `{id, type, body}`.
- `kdeconnect.pair` must include `timestamp` (unix seconds) in v8.
- Our certificate is self-signed with **CN == our deviceId** (generated with
  `node-forge`, so no openssl binary is needed).
- The phone refuses a second connection from the same IP within 1 second, so
  connections are retried and reused.

## Try it online

Browse the tools, check the quality score and test the server with the
[MCP Inspector](https://glama.ai/mcp/inspector) on its
[Glama listing](https://glama.ai/mcp/servers/gouravraghuwanshi/kdeconnect-mcp):

[![kdeconnect-mcp MCP server](https://glama.ai/mcp/servers/gouravraghuwanshi/kdeconnect-mcp/badges/score.svg)](https://glama.ai/mcp/servers/gouravraghuwanshi/kdeconnect-mcp)

Also listed in the official [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers?search=kdeconnect)
as `io.github.gouravraghuwanshi/kdeconnect`.

## License

MIT
