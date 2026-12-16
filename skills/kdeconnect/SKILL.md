---
name: kdeconnect
description: Use the user's Android phone through the KDE Connect app - send and read SMS, look up contacts, show or reply to notifications, ring the phone, read/set its clipboard, open URLs on it, and control media. Use this skill whenever the user asks to text someone, check or read their messages/OTP, find their phone, push something to their phone, or control phone playback, and the `kdc` command or the `kdeconnect` MCP server is available.
---

# KDE Connect

`kdc` drives the KDE Connect Android app over its own network protocol. It works
from the phone itself (Termux/Saturn → `127.0.0.1`) or from a computer on the
same network (`--host <phone-ip>`).

Install: `npm i -g kdeconnect-mcp` (ships `kdc` and the `kdeconnect-mcp` server).

## First: check pairing

```bash
kdc id        # "paired": true ?
kdc status    # phone name, battery, signal
```

If not paired: `kdc pair --name "<agent name>"`, then tell the user to accept the
request in the KDE Connect app (the command waits).

**Never run `kdc pair` when `kdc id` already says paired** — KDE Connect treats a
pair request from a trusted device as an *unpair*, and everything silently stops
working. Re-pair only after `kdc unpair`.

## Messaging

```bash
kdc sms -n 5551234567 "on my way"     # sends for real, no tap needed
kdc sms -n A -n B "group message"
kdc threads -l 20                     # conversations, newest first
kdc read 5551234567 -l 25             # by number or by threadId
kdc contacts alice                    # name -> numbers
```

Reading an OTP: `kdc threads -l 5` is usually enough; the sender shows as a short
code. Add `--json` to any command for structured output.

## The phone itself

```bash
kdc notify "title" "body"      kdc notifications      kdc dismiss <id>
kdc reply <replyId> "text"     # inline reply to a chat notification
kdc ring                       # find my phone (loud)
kdc mute                       # mute a ringing call
kdc clipboard                  # read; `kdc clipboard "text"` writes
kdc share https://example.com  # open on the phone
kdc media PlayPause            kdc playing
kdc commands                   kdc run <key>
```

## Rules

- Confirm the recipient and the exact text with the user before sending an SMS,
  and never send one on a guess about the number — ask.
- Messages are private data: read only the thread you were asked about, and do
  not dump unrelated conversations into the chat.
- `kdc ring` is loud; only use it when the user asks to find the phone.
- A tool failing with empty results usually means the matching KDE Connect
  plugin lacks Android permission (SMS, contacts, notification access). Tell the
  user to grant it in KDE Connect → device → Plugin settings.
- The phone refuses more than one connection per second; commands already retry,
  so just space out repeated calls instead of looping fast.
