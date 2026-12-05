# Project instructions

- After each completed and verified change, commit it and push it to the project remote before finishing the task.

## Testing

- CI's checks (`.github/workflows/ci.yml`) are `npm run lint`, `npm run typecheck` and `npm test` (Vitest). During a focused change, run the affected file with `npm test -- <test-file>` or named cases with `npm test -- -t '<test-name>'`; run all CI checks before publishing behaviour changes.
- When changing `kick-relay/`, also run `npm test` and `npm run typecheck` inside `kick-relay/`.
- For a short manual check, use `npm start` or the installed app: confirm the changed chat view or setting, and that saved chat history and settings survive a reload when relevant. Reading an already signed-in feed is fine. Do not send chat messages, connect or disconnect Restream, Twitch or Kick accounts, or deploy the relay unless the task authorizes it.
- For connection changes, such as reconnects, backoff or keepalives, check that repeated disconnects do not pile up sockets, timers or log lines.
