import React, { useState } from 'react';
import { channelKey, channelLabel, isChatTarget } from '../shared/chat-target';
import { PLATFORM_LABELS, type ChatChannel, type ChatMessage, type ChatTarget, type Platform } from '../shared/types';

type View = 'all' | Platform;
type Selections = Partial<Record<View, ChatTarget>>;

function draftKey(view: View, target?: ChatTarget): string {
  if (!target || target.kind === 'broadcast') return `${view}:${target?.kind ?? 'none'}`;
  return JSON.stringify([view, channelKey(target), target.replyTo?.messageId]);
}

/** View changes only affect the feed and composer. Speech and notification filters stay global. — GPT-6.3 Astra */
export function useChatViews(channels: ChatChannel[], canBroadcast: boolean) {
  const [view, setView] = useState<View>('all');
  const [selections, setSelections] = useState<Selections>({});
  const [focusRequest, setFocusRequest] = useState(0);
  const target = selections[view];
  const available = channels.filter((c) => view === 'all' || c.platform === view);
  const isConnected = (channel: ChatChannel) => channels.some((c) => channelKey(c) === channelKey(channel));
  const connected = target?.kind === 'broadcast' ? canBroadcast : !!target && isConnected(target);

  const select = (next?: ChatTarget) => {
    setSelections((prev) => ({ ...prev, [view]: next }));
    setFocusRequest((n) => n + 1);
  };
  const switchView = (next: View) => {
    const matches = channels.filter((c) => c.platform === next);
    if (next !== 'all' && !selections[next] && matches.length === 1) {
      setSelections((prev) => ({ ...prev, [next]: matches[0] }));
    }
    setView(next);
    setFocusRequest((n) => n + 1);
  };
  const reply = (message: ChatMessage) => {
    const channel = message.target;
    if (message.self || !isChatTarget(channel) || channel.kind === 'broadcast' ||
        channel.platform !== message.platform || !message.id || !message.username.trim()) return;
    select({ ...channel, replyTo: { username: message.username, messageId: message.id } });
  };
  const endReply = () => {
    if (!target || target.kind === 'broadcast') return;
    const channel = { ...target };
    delete channel.replyTo;
    select(channel);
  };
  const afterSend = () => {
    if (target?.kind === 'broadcast') select();
    else if (target?.replyTo) endReply();
  };
  return {
    view, switchView, target, connected, available, select, reply, endReply, afterSend,
    focusRequest, draftKey: draftKey(view, target), selections,
    reset: () => { setSelections({}); setView('all'); },
  };
}

type Views = ReturnType<typeof useChatViews>;

export function ChatViews({ views, platforms }: { views: Views; platforms: Platform[] }) {
  const tabs = new Set<View>(['all', ...platforms, ...Object.keys(views.selections) as View[], views.view]);
  return (
    <nav className="chat-views" aria-label="Chat views">
      {Array.from(tabs, (view) => (
        <button key={view} type="button" aria-pressed={views.view === view}
          onClick={() => views.switchView(view)}>
          {view === 'all' ? 'All' : PLATFORM_LABELS[view]}
        </button>
      ))}
    </nav>
  );
}

export function ChatRecipient({ views }: { views: Views }) {
  const { target, connected, available, select } = views;
  const channel = target?.kind === 'broadcast' ? undefined : target;
  const selected = channel ? channelKey(channel) : target?.kind ?? '';
  const options = channel && !connected ? [channel, ...available] : available;
  const describe = (c: ChatChannel) => {
    const label = channelLabel(c);
    return options.some((other) => channelKey(other) !== channelKey(c) && channelLabel(other) === label)
      ? `${label} · ${c.channelId}` : label;
  };
  return (
    <div className="chat-recipient">
      {channel?.replyTo ? (
        <>
          <span className="reply-context">
            Reply to <strong>@{channel.replyTo.username.replace(/^@/, '')}</strong> · {describe(channel)}
          </span>
          <button type="button" onClick={views.endReply}>Cancel reply</button>
        </>
      ) : (
        <>
          <label htmlFor="chat-destination">Send to</label>
          <select id="chat-destination" value={selected} onChange={(event) => {
            const key = event.target.value;
            select(key === 'broadcast' ? { kind: 'broadcast' } : available.find((c) => channelKey(c) === key));
          }}>
            <option disabled value="">Choose a channel</option>
            {options.map((c) => (
              <option key={channelKey(c)} value={channelKey(c)}>{describe(c)}</option>
            ))}
            {views.view === 'all' && <option value="broadcast">Broadcast to all channels</option>}
          </select>
        </>
      )}
      {target && !connected && <span className="channel-offline">Disconnected</span>}
    </div>
  );
}
