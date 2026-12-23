# Restream Chat++

A native, cross-platform replacement for the official [Restream Chat](https://restream.io/) desktop app.

**Website / download:** <https://ethansk.github.io/restream-chat-plus-plus/>
**Releases:** <https://github.com/EthanSK/restream-chat-plus-plus/releases>

## What

A free, open-source desktop client that renders multi-platform chat (Twitch, YouTube, Facebook, Kick, Trovo, Rumble, TikTok, X) in a single virtualised feed. Restream supplies the combined feed, while optional direct Twitch and Kick connections keep those chats visible even when the channels are not enabled as Restream destinations. TTS, notifications, per-platform filters, automatic reconnect — all native.

After a reload, restart, or **Clear Chat**, choose **Load older messages** at the top of the chat feed. The app keeps the latest 1,000 messages locally. To erase them, choose **Chat → Delete Saved Chat History…**.

The app ships as a signed, notarized macOS bundle (arm64 + x64), a Squirrel installer for Windows x64, and `.deb` / `.rpm` packages for Linux x64. Auto-update is wired through Electron's public update service backed by GitHub Releases.

## Why

The official Restream Chat desktop app is x86 Electron running under Rosetta on Apple Silicon, and it crashes on every queued audio cue. It's been broken for years. This is a from-scratch reimplementation that runs natively on every modern Mac, plus Windows and Linux as a bonus.

## Install

The easiest path is the [website](https://ethansk.github.io/restream-chat-plus-plus/) — it always points at the latest release.

Direct links for the impatient:

- **macOS (Apple Silicon):** [latest mac-arm64 zip](https://github.com/EthanSK/restream-chat-plus-plus/releases/latest)
- **macOS (Intel):** [latest mac-x64 zip](https://github.com/EthanSK/restream-chat-plus-plus/releases/latest)
- **Windows:** [latest Setup.exe](https://github.com/EthanSK/restream-chat-plus-plus/releases/latest)
- **Linux:** [latest .deb / .rpm](https://github.com/EthanSK/restream-chat-plus-plus/releases/latest)

After install, sign in with your Restream account (OAuth in a popup window). The app auto-checks for updates once an hour; you can also trigger a check manually via **Restream Chat++ → Check for Updates…** (macOS) or **Help → Check for Updates…** (Windows/Linux).

## OAuth setup at Restream

Self-hosted? You'll need a Restream developer app:

1. Go to <https://developers.restream.io> and create an app.
2. Set the **redirect URI** to: `http://localhost:8765/oauth`
3. Grant scopes: `profile.read channels.read stream.read chat.read channels.write stream.write`
4. Copy the client ID + secret into Keychain or `.env.local` (see `.env.example`).

## Reply to a chat message

Click **Reply** next to a message to send to its original channel. Direct Twitch and Kick replies include the original message ID. Restream replies start with an editable @name. These are public chat messages. If the channel disconnects, retries stay on that channel. Older messages without a known channel have Reply disabled.

**All** combines the feeds. Choose a platform above the feed to read that chat and keep a separate draft. Switching views leaves speech and notification settings alone.

Under **Send to**, click a platform to write there without changing the feed. When both routes are available, the platform button starts with Direct. Use the arrow for Restream or another account. Check the route and account below the buttons. Hover over an unavailable platform to see why.

In **All**, turn on **Follow latest** to select the channel of the last viewer message that passes your filters. If the message or username matches a text-to-speech or notification ignore rule, it stays visible and Follow latest skips it. After a restart, Chat++ checks saved chat for the last eligible viewer and uses their channel only if the exact connection is available.

You can type before a channel is ready. Choose a channel or wait for a viewer, then press Enter to send. Your draft stays on that channel until you send or clear it. Each press queues a message immediately, so you can keep typing and sending while earlier messages are pending. If Restream reconnects during a send, you can still queue another message for that same channel. Delivery waits for the exact channel and can fail if it stays offline.

This setting starts off and is saved. Choosing a channel pauses following until you send or click **Resume**. Use **Reply** for a specific message. If there’s no live viewer to follow after you send, Chat++ keeps that channel ready for the next message without repeating the reply. Loading older messages, your own posts and hidden messages never select a different channel.

When a new YouTube, X or Facebook stream replaces the last one, **Follow latest** switches an empty input to it automatically if Restream confirms one live match for the same account and channel. Replies and retries stay with the original chat.

If you left a draft on the old stream, Chat++ sets it aside when a viewer chats on the new stream while you're away from the input, or when you send there via **Reply** or the channel button in **All**. If you're still editing, click **Resume** to follow live chat with an empty input. Use **Previous draft** to reopen the old text on its original channel. Drafts only last for this session. Chat++ never sends them automatically.

Choose **All**, then **Broadcast** once to send several messages in a row. Each send clears the box and queues the message. Broadcast stays on in **All** until you click **Cancel broadcast**, even after restarting Chat++. Platform tabs and replies still send only to their own channel. Returning to **All** or finishing a reply brings Broadcast back. You can keep typing during a disconnect. When a channel reconnects, send the draft yourself.

Broadcast sends through Restream and adds direct Twitch or Kick when Restream does not already cover that platform.

## Optional direct Twitch and Kick chat

The Chat sources row lets users connect either provider independently. Direct
messages enter the same timeline, notification, filter, and TTS pipeline as
Restream messages. The toolbar viewer total combines Restream with direct
Twitch and Kick, while its dropdown keeps the Restream and Direct platform
counts in separate sections. Twitch and Kick can use either route. Other supported
channels use Restream. Replies keep the route that delivered the message.

- **Twitch:** register a public Chat Bot app, save its client ID as
  `TWITCH_CLIENT_ID` or in macOS Keychain under service `api.twitch.tv`, then
  use Connect in the app. Authorization uses Twitch's Device Code flow; no
  client secret belongs in the desktop app. Chat++ requests `user:read:chat`
  and `user:write:chat` so the same connection can both receive and send.
- **Kick:** register an OAuth app with callback
  `http://localhost:8766/kick/oauth`, the `channel:read`, `events:subscribe`,
  and `chat:write` scopes, and a webhook URL pointing to
  the included `kick-relay/` Worker. Save the app and relay credentials using
  the names in `.env.example` or the matching macOS Keychain services.

Direct access and refresh tokens are encrypted with Electron `safeStorage` and
never fall back to plaintext. The Kick relay verifies Kick's signed webhook
payload before sending it to an authenticated desktop WebSocket. Twitch
keepalives and Kick relay pongs are monitored independently, so either direct
source reconnects automatically instead of remaining falsely green after a
network interruption. The toolbar Reconnect button refreshes all three chat
sources without revoking the direct-provider logins.

## Develop

Use the Node version in `.nvmrc`. With nvm, run `nvm install` from the project folder.

```bash
git clone https://github.com/EthanSK/restream-chat-plus-plus.git
cd restream-chat-plus-plus
npm install --legacy-peer-deps
npm start          # dev mode — hot-reload renderer
npm test           # vitest
npm run typecheck  # tsc --noEmit
npm run make       # build for current host (skips signing without secrets)
```

Packaged apps and installers are generated in `out.noindex/` (Forge makers use `out.noindex/make/`) so development bundles do not appear as duplicate Spotlight apps. The checked-in `build/` directory contains icons and signing entitlements, not generated app bundles.

For a signed CI build matching the released artefacts, push to `main` (build-only) or push a `v*` tag (build + publish to Releases + bump landing-page `version.json`). The release workflow lives at `.github/workflows/release.yml`.

### Project layout

```
src/
  main/                   Electron main process
    main.ts               App entry, BrowserWindow, IPC handlers, native menu
    updater.ts            update-electron-app wrapper + "Check for Updates" menu
    oauth.ts              OAuth code flow + token refresh + electron-store persistence
    ws-client.ts          Restream WebSocket subscriber (heartbeat, exponential-backoff reconnect)
    twitch-chat-source.ts Direct Twitch Device Code + EventSub source
    kick-chat-source.ts   Direct Kick PKCE + signed-relay source
    direct-chat-sources.ts Provider lifecycle and combined state
    cross-source-deduper.ts Restream/direct duplicate suppression
    normalize.ts          Per-platform payload normaliser → ChatMessage
    credentials.ts        Keychain / env-var credential loader
    store.ts              Typed electron-store wrapper
  renderer/               React renderer
    main.tsx              React root
    App.tsx               Top-level state, IPC subscriptions, TTS/notification dispatch
    ChatFeed.tsx          Virtualised feed via react-virtuoso
    SettingsDrawer.tsx    Settings sheet
    tts.ts                Web Speech queue + rate limiter
    styles.css            Dark-mode-first styling
  preload.ts              contextBridge surface — typed via RcppApi
  shared/types.ts         Shared types between main + renderer
  __tests__/              Vitest tests (11 tests covering normalisation, WS reconnect, backoff, rate-limit)
build/
  entitlements.mac.plist
.github/workflows/
  ci.yml                  Lint + typecheck + tests on PR + push
  release.yml             Per-arch build + GitHub Release + pages update
kick-relay/               Signed Kick webhook to authenticated WebSocket Worker
```

## Status

Personal-use replacement. Not affiliated with Restream. Not published to any app store. The Restream side of things (their official app's Apple-Silicon crash) is tracked at [bug-report.md](./bug-report.md) if it exists in this repo; the upstream issue page is also a good reference: <https://developers.restream.io>.

## License

MIT.
