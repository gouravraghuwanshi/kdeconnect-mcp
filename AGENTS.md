# saturn-kdeconnect

A terminal KDE Connect peer (Node, no deps but `node-forge`) that talks to the
**KDE Connect Android app running on this same phone** (`org.kde.kdeconnect_tp`,
listening on `127.0.0.1:1716`). Its purpose: send and read SMS from the shell,
which Saturn/Termux cannot do on its own (`termux-sms-send` only opens the
Messages app for a manual tap).

## Usage

`kdc` is installed on PATH (`$PREFIX/bin/kdc` → `bin/kdc.js`).

```bash
kdc status                      # connect, print the phone's identity
kdc sms -n 8421847411 "hello"   # send (silently, really sends)
kdc sms -n A -n B "group msg"   # multiple recipients
kdc threads -l 20               # newest message of each conversation
kdc read 592 -l 25              # read a thread by threadId...
kdc read 8421847411 -l 25       # ...or by phone number (last 10 digits matched)
kdc ping "hi"                   # notification on the phone
kdc id                          # our deviceId / pairing state
kdc <cmd> --json                # machine readable
```

Options: `--host` (default 127.0.0.1), `--port` (1716), `--limit/-l`, `--wait ms`,
`--name` (our device name, persisted).

## Gotchas

- **Never run `kdc pair` when already paired.** KDE Connect's `PairingHandler`
  treats a pair request from an already-trusted device as an unpair
  ("pair requests and pair accepts are identical packets"), and you silently
  lose the pairing — symptom: `threads` returns nothing and sends are dropped.
  Check `kdc id` (`"paired": true`) first; re-pair only if the phone sends
  `{"pair":false}`.
- Pairing requires tapping **Accept** in the KDE Connect app; keep the process
  alive while waiting (`--wait 300000`).
- The KDE Connect SMS plugin needs SEND_SMS / READ_SMS / READ_PHONE_STATE
  granted in the app (Plugin settings → SMS).

## Protocol notes (KDE Connect v8, verified against upstream Kotlin source)

- We TCP-connect to the phone; the phone calls that `ConnectionStarted.Locally`
  and so becomes the **TLS client** — therefore *we* are the **TLS server**
  (`tls.TLSSocket({isServer:true, requestCert:true, rejectUnauthorized:false})`).
  Doing it the other way round fails with `unexpected message`.
- Order: plaintext identity line → TLS handshake → *both sides re-send identity
  inside TLS* (required for protocolVersion >= 8) → normal packets.
- Packets are single-line JSON + `\n`: `{id, type, body}`.
- `kdeconnect.pair` must carry `timestamp` (unix seconds) in v8.
- Our TLS cert is self-signed with **CN == our deviceId** (generated with
  node-forge; there is no openssl binary on this device).
- State + cert live in `~/.config/saturn-kdeconnect/`
  (`state.json`, `certificate.pem`, `private.pem`). Delete to reset identity.
- SMS send packet: `kdeconnect.sms.request` with `addresses:[{address}]`,
  `messageBody`, `version:2` (legacy `phoneNumber` also sent for compat).
- Reading: `kdeconnect.sms.request_conversations` → one
  `kdeconnect.sms.messages` packet **per thread** (collected until 2.5 s quiet);
  `kdeconnect.sms.request_conversation` with `threadID`/`numberToRequest` for
  one thread. Message `type`: 1 = received, 2 = sent.

## Layout

- `src/config.js` — deviceId, cert generation, persisted state
- `src/client.js` — connection/handshake, pair, sendSms, conversation reads
- `bin/kdc.js` — CLI

## Published

GitHub: `gouravraghuwanshi/kdeconnect-mcp` (MIT). Package name `kdeconnect-mcp`,
bins `kdc` and `kdeconnect-mcp` (MCP stdio server, hand-rolled JSON-RPC in
`src/mcp-server.js`, 19 tools built on `src/actions.js`).
Gotcha: the phone rate-limits connections from one IP to 1/second, so
`client.connect()` retries and the MCP server keeps one shared link.

## Distribution

- npm: `kdeconnect-mcp` (publish with `npm publish --access public`; token in ~/.npmrc).
- Pi package: `pi.skills = ["./skills"]` + `pi-package` keyword -> pi.dev/packages gallery.
- MCP Registry: `io.github.gouravraghuwanshi/kdeconnect` via `server.json` + `mcp-publisher`.
  The publisher binary is a static Go binary: Android refuses to exec it from app
  storage, so run it through Alpine: `linux sh -c 'cd <repo> && mcp-publisher publish'`
  (binary copied to /usr/local/bin inside Alpine; login is a GitHub device flow).
  Bump `version` in package.json AND server.json (+ `mcpName` must match server name).
- awesome lists: punkpeye PR #23325 (requires a Glama backlink in README);
  appcypher's list is archived and wong2's accepts no PRs (mcpservers.org form).
- gh quirk: `gh pr create --head owner:branch` only resolves when the fork is named
  exactly like the base repo; rename forks when juggling several.
