import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { ChatTarget } from '../shared/types';

interface Props {
  target?: ChatTarget;
  draftKey?: string;
  editorKey?: string;
  waitingKey?: string;
  onDraftChange?: (hasText: boolean) => void;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  focusRequest?: number;
  authenticated: boolean;
  connected: boolean;
  /**
   * v0.1.43 — invoked synchronously when the user presses Enter on a
   * non-empty text value. The parent (App.tsx) mints the optimistic
   * placeholder message and ships the enqueue IPC. This component does
   * NOT await; the input clears the moment this returns so the user can
   * spam-send without ever being gated by a network round-trip.
   *
   * Returns void — there is no "this might fail" path at the input layer
   * any more. Per-message failures surface as a ⚠ icon on the optimistic
   * placeholder in the chat feed (driven by `CHAT_SEND_STATUS` from main).
   */
  onSend: (text: string) => void;
}

/**
 * Inline chat input bar.
 *
 * Sits at the bottom of the main feed and pushes a `CHAT_SEND_ENQUEUE`
 * IPC for every Enter — the main-process queue serialises the actual
 * POSTs against Restream's `/client/reply` endpoint. The input clears
 * IMMEDIATELY on send so the user can fire as many messages as they want
 * in a row without ever being gated by a network round-trip (v0.1.43).
 *
 * Optimistic UI: App.tsx renders the just-typed message in the chat
 * feed the moment this component calls `onSend`. The main-process queue
 * broadcasts `CHAT_SEND_STATUS` back; App.tsx flips the placeholder to
 * sent (replaced by the WS echo) or failed (small ⚠ + tooltip with the
 * error reason).
 *
 * Keyboard contract:
 *   - Enter           — send (when text is non-empty)
 *   - Shift+Enter     — newline
 *   - Cmd/Ctrl+Enter  — also sends (matches Slack/Discord muscle memory)
 *
 * v0.1.43: removed the local `busy` spinner + `await rcpp.sendChatText`
 * gate. The input is NEVER disabled by an in-flight send. The previous
 * spinner + 1msg/sec rate-limit gated typing speed; now sends are
 * fire-and-forget from the renderer's perspective and the queue paces
 * the actual POSTs at ≤1/sec under the hood.
 *
 * v0.1.34: the separate "Compose" window (v0.1.32-v0.1.33) was a wash —
 * it called the SAME `rcpp.sendChatText` IPC as this inline input, so
 * any send bug here also broke Compose. Removing it kept the surface
 * area honest.
 *
 * v0.1.40: the small "Webchat" escape-hatch button next to send is also
 * gone. Inline send works now (v0.1.34 fixed the `/api/client/reply`
 * endpoint) so the button is redundant.
 *
 * The cold-start cookie provisioning is handled transparently in the
 * main process — first send may take a beat under the hood while it
 * spawns an invisible helper window to populate `persist:restream-oauth`'s
 * cookie jar, but the renderer never blocks on it.
 */
export function ChatInputInline({
  authenticated,
  connected,
  onSend,
  target,
  draftKey = 'default',
  editorKey,
  waitingKey,
  onDraftChange,
  inputRef,
  focusRequest,
}: Props): React.ReactElement | null {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const mention = target?.kind === 'restream' && target.replyTo
    ? `@${target.replyTo.username.replace(/^@/, '').replace(/\s+/g, ' ')} ` : '';
  // A draft begun before a viewer arrives belongs only to this view. Bind it
  // once to the first usable channel, never to Broadcast or a reply, and never
  // overwrite a saved draft. Found and fixed by GPT-6.3 Astra.
  const waiting = waitingKey && drafts[waitingKey];
  const adopt = waiting && target && target.kind !== 'broadcast' && !target.replyTo && !drafts[draftKey];
  const slot = waitingKey && (!target || adopt) ? waitingKey : draftKey;
  const text = drafts[slot] ?? mention;
  useLayoutEffect(() => {
    if (!adopt || !connected || !waitingKey || !waiting) return;
    onDraftChange?.(true);
    setDrafts((prev) => {
      const next = { ...prev, [draftKey]: waiting };
      delete next[waitingKey];
      return next;
    });
  }, [adopt, connected, waitingKey, waiting, draftKey, onDraftChange]);
  const trackEdit = (hasText: boolean) => {
    if (slot === draftKey) onDraftChange?.(hasText);
  };
  const setText = (value: string) => {
    trackEdit(value.length > 0);
    setDrafts((prev) => ({ ...prev, [slot]: value }));
  };
  const hasMessage = text.trim().length > 0 && text.trim() !== mention.trim();
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const taRef = inputRef ?? localRef;

  useEffect(() => {
    const input = taRef.current;
    if (!input || !focusRequest) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [focusRequest]);

  // Auto-grow the textarea height as the user types (cap at 6 visible lines
  // ~= 144px). v0.1.34: bumped from 4 lines (96px) since the separate
  // Compose window was removed — multi-line composition now happens here.
  //
  // IMPORTANT: This hook MUST sit ABOVE the `if (!authenticated) return null`
  // early-return below. Hooks must run in the same order on every render —
  // declaring useState/useRef before the early-return and useEffect AFTER it
  // means the hook count jumps from 5 → 6 the moment `authenticated` flips
  // from false → true, which trips React's "Rendered more hooks than during
  // the previous render" guard (production error #310) and blanks the entire
  // app. v0.1.15 surfaced this every launch because the new
  // `startupAuthDone` gating in main.ts guarantees the renderer always boots
  // with `authenticated: false` and flips to true a tick later (instead of
  // the synchronous-resume path that occasionally masked the hook ordering
  // bug in v0.1.14). v0.1.16 fix.
  useEffect(() => {
    if (!authenticated) return;
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(144, el.scrollHeight) + 'px';
  }, [text, authenticated]);

  // v0.1.93 — auto-focus the chat input when the app/window becomes frontmost.
  //
  // WHY: Ethan activates Restream Chat++ (Dock click / Cmd+Tab / click the
  // window) and wants to start typing a message straight away without having
  // to click into the textarea first.
  //
  // Two independent trigger sources feed the SAME `focusInput()`, for
  // robustness:
  //   1. Main-process IPC (`window.rcpp.onFocusChatInput`) — fired from
  //      `BrowserWindow`'s `'focus'` event + macOS `app.on('activate')`. This
  //      is the reliable, Electron-level "window became key" signal.
  //   2. The renderer's own `window` `'focus'` DOM event — a cheap in-process
  //      backup that fires when the web contents regain focus.
  // Both call the same guarded handler; focusing an already-focused element is
  // a no-op, so the redundancy is harmless.
  //
  // This hook MUST stay ABOVE the `if (!authenticated) return null` early
  // return so the hook count is identical on every render (see the auto-grow
  // effect above + `chat-input-hook-order.test.ts` for the v0.1.15 blank-screen
  // regression this guards against).
  //
  // Guards (avoid stealing focus in a way that would annoy the user):
  //   - No textarea mounted yet (`taRef.current` null, e.g. signed out) → skip.
  //   - Typing stays available through startup and reconnects. Only sending
  //     requires a connected destination. Found and fixed by GPT-6.3 Astra.
  //   - The user has an active (non-collapsed) text selection — e.g. they
  //     highlighted a chat message to copy it — → skip so we don't blow away
  //     their selection.
  //   - Focus already sits in a DIFFERENT editable field (another input /
  //     textarea / contenteditable, e.g. the Settings search) → skip so we
  //     don't yank them out of what they're typing in.
  // Empty deps: subscribe once on mount; the handler reads `taRef.current` at
  // event time so it always targets the live textarea. `typeof window` guard
  // keeps this inert under the Node (non-DOM) vitest environment.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const focusInput = (): void => {
      const el = taRef.current;
      if (!el) return; // input not mounted (signed out) — nothing to focus.

      // Don't clobber an active text selection the user is making.
      const sel = window.getSelection?.();
      if (sel && !sel.isCollapsed && sel.toString().length > 0) return;

      // Don't yank focus out of another editable field the user is typing in
      // (but DO re-focus if focus is nowhere useful, e.g. <body>, or already
      // on our own textarea).
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== el) {
        const tag = active.tagName;
        const isEditableElsewhere =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          active.isContentEditable === true;
        if (isEditableElsewhere) return;
      }

      el.focus();
    };

    // Source 1: main-process IPC (Electron window/app focus). Optional-chained
    // because `window.rcpp` is absent in unit tests / any non-preload context.
    const offIpc = window.rcpp?.onFocusChatInput?.(focusInput);

    // Source 2: renderer-local DOM focus event (backup).
    window.addEventListener('focus', focusInput);

    return () => {
      offIpc?.();
      window.removeEventListener('focus', focusInput);
    };
  }, []);

  // Hide entirely until the user is signed in. MUST stay below ALL hooks.
  if (!authenticated) return null;

  // Synchronous send: trim, invoke the parent callback (which mints the
  // optimistic placeholder + ships the enqueue IPC), clear the input.
  // No await, no busy state. v0.1.43.
  const doSend = (): void => {
    const value = text.trim();
    if (!connected || !hasMessage) return;
    try {
      onSend(value);
    } catch (err) {
      // The parent's onSend wraps a fire-and-forget IPC + a state
      // update; throwing here would be a programmer error. Keep the draft on a local error.
      // eslint-disable-next-line no-console
      console.error('[ChatInputInline] onSend threw', err);
      return;
    }
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
    // Reset textarea height — the auto-grow effect runs on next render
    // but explicit reset here keeps the visible row count snapping back
    // to 1 immediately rather than waiting a tick.
    const el = taRef.current;
    if (el) el.style.height = 'auto';
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Send on Enter; Shift+Enter means newline. Cmd/Ctrl+Enter also sends
    // (Slack/Discord muscle memory).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
      e.preventDefault();
      // Holding Enter after Reply must not publish a restored Broadcast draft.
      // Found by Claude Opus 5.6. Fixed by GPT-6.3 Astra.
      if (!e.repeat) doSend();
    }
  };

  const placeholder = target && !connected ? 'Waiting for this channel to reconnect…'
    : target?.kind === 'broadcast' ? 'Message all connected channels' : 'Write a message';

  return (
    <div className="chat-input chat-input-inline">
      <textarea
        key={editorKey ?? draftKey}
        ref={taRef}
        className="chat-input-text"
        value={text}
        placeholder={placeholder}
        aria-description="Enter to send, Shift+Enter for a new line"
        onCompositionStart={() => trackEdit(true)}
        onCompositionEnd={(e) => trackEdit(!!e.currentTarget.value)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={1}
        disabled={false}
        aria-label="Chat message"
      />
      <button
        type="button"
        className="btn primary chat-input-send"
        onClick={() => doSend()}
        disabled={!connected || !hasMessage}
        title={target?.kind === 'broadcast' ? 'Broadcast to all channels' : 'Send'}
        aria-label={target?.kind === 'broadcast' ? 'Broadcast to all channels' : 'Send'}
      >
        {target?.kind === 'broadcast' ? 'Broadcast' : <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M22 2L11 13" />
          <path d="M22 2L15 22L11 13L2 9L22 2Z" />
        </svg>}
      </button>
    </div>
  );
}

// Helpers live in `chat-send-client.ts` so this component stays free of
// the `api.ts` → `window.rcpp` module-load coupling and can be unit-
// tested with `react-test-renderer` under a Node vitest environment.
// Import them directly from `./chat-send-client` in App.tsx / future
// callers — do NOT re-export here.
