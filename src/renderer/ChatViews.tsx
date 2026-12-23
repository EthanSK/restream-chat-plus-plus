import React, { useEffect, useRef, useState } from 'react';
import { channelKey, channelLabel, isChatTarget, offlineReason, restreamChannel } from '../shared/chat-target';
import { PLATFORM_LABELS, type ChatChannel, type ChatConnection, type ChatMessage, type ChatTarget, type Platform, type Settings } from '../shared/types';

type View = 'all' | Platform;
type Selections = Partial<Record<View, ChatChannel>>;
type Views = ReturnType<typeof useChatViews>;
type FollowDraft = { channel: ChatChannel; key: string; followKey?: string };
type FollowDrafts = { active?: FollowDraft; previous: FollowDraft[]; next: number };

/** Keep reading, posting, and replying independent. Only the All composer can follow live chat. — GPT-6.3 Astra */
export function useChatViews(
  channels: ChatChannel[], canBroadcast: boolean,
  { followLatest, broadcastEnabled }: Pick<Settings, 'followLatest' | 'broadcastEnabled'>,
  onBroadcast: (enabled: boolean) => void, latest: ChatMessage | undefined, connections: ChatConnection[],
) {
  const [session, setSession] = useState(0);
  const [view, setView] = useState<View>('all');
  const [selections, setSelections] = useState<Selections>({});
  const [replies, setReplies] = useState<Partial<Record<View, ChatTarget>>>({});
  const [drafts, setDrafts] = useState<FollowDrafts>({ previous: [], next: 0 });
  const autoDraft = drafts.active?.channel;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const freshKey = `all:latest:${drafts.next}`;
  const manualDrafts = useRef(new Set<string>());
  const [focusRequest, setFocusRequest] = useState(0);
  const available = channels.filter((c) => view === 'all' || c.platform === view);
  const single = view !== 'all' && available.length === 1 ? available[0] : undefined;
  // Broadcast stays on until explicitly cancelled. A reply or platform tab
  // temporarily takes priority and always has its own draft and destination.
  const broadcasting = view === 'all' && broadcastEnabled === true && !replies.all;
  const following = !broadcasting && view === 'all' && followLatest && !selections.all && !replies.all;
  const automatic = followLatest ? followLatestChannel(latest, connections) : undefined;
  const destination = selections[view] ?? (view === 'all' ? autoDraft ?? automatic : single);
  const target: ChatTarget | undefined = broadcasting ? { kind: 'broadcast' } : replies[view] ?? destination;
  const connected = target?.kind === 'broadcast' ? canBroadcast
    : !!target && available.some((c) => channelKey(c) === channelKey(target));
  const focus = () => setFocusRequest((n) => n + 1);
  const live = drafts.active && replacementChannel(drafts.active.channel, drafts.active.followKey, connections);
  const verifiedSwitch = !!live && !!automatic && channelKey(live) === channelKey(automatic);
  const canResume = following && !!autoDraft && !connected && !!automatic &&
    available.some((c) => channelKey(c) === channelKey(automatic));
  const resume = () => {
    setDrafts(setAside);
    focus();
  };
  const restore = (draft: FollowDraft) => {
    setDrafts((prev) => ({ ...prev, active: draft, previous: prev.previous.filter((d) => d !== draft) }));
    focus();
  };
  useEffect(() => {
    // A fresh viewer on the verified replacement can free an idle composer. Never
    // split a message as it is typed or hide a deliberately reopened draft.
    // Found and fixed by GPT-6.3 Astra.
    if (following && verifiedSwitch && drafts.active?.key === freshKey && !inputRef.current?.matches(':focus') &&
        live?.channelId === incomingChannel(latest)?.channelId) setDrafts(setAside);
  }, [following, verifiedSwitch, drafts.active, freshKey, live?.channelId, latest]);
  const select = (next?: ChatChannel) => {
    if (view === 'all' && next && autoDraft && channelKey(autoDraft) === channelKey(next)) {
      // Reopen the existing draft on this channel, including after a manual detour.
      next = undefined;
    }
    setSelections((prev) => ({ ...prev, [view]: next }));
    focus();
  };
  const startFollowing = () => {
    // Opting into automatic selection must not hide a message already being typed.
    if (!selections.all || !manualDrafts.current.has(channelKey(selections.all))) select();
  };
  const toggleBroadcast = () => {
    onBroadcast(!broadcastEnabled);
    focus();
  };
  const switchView = (next: View) => {
    setView(next);
    focus();
  };
  const reply = (message: ChatMessage) => {
    const channel = incomingChannel(message);
    if (!channel || (view !== 'all' && view !== channel.platform)) return;
    setReplies((prev) => ({ ...prev, [view]: {
      ...channel, replyTo: { username: message.username, messageId: message.id },
    } }));
    focus();
  };
  const endReply = () => {
    if (!target || target.kind === 'broadcast' || !target.replyTo) return;
    setReplies((prev) => ({ ...prev, [view]: undefined }));
    if (!selections[view] && !(view === 'all' && (broadcastEnabled || followLatest || autoDraft))) {
      const channel = { ...target };
      delete channel.replyTo;
      select(channel);
    } else focus();
  };
  const editingAuto = following || (!!autoDraft && view === 'all' && !replies.all && !selections.all && !broadcasting);
  const onDraftChange = (hasText: boolean) => {
    if (!target || target.kind === 'broadcast' || target.replyTo) return;
    // Bind on the first edit, including IME composition. A disconnect must never redirect a draft.
    if (editingAuto) {
      if (hasText && drafts.active) return;
      const followKey = target.kind === 'restream' ? connections.find((c) =>
        c.platform === target.platform && c.connectionIdentifier === target.channelId && c.status === 'connected')?.followKey : undefined;
      if (!hasText && drafts.active?.key !== freshKey) focus();
      setDrafts((prev) => ({ ...prev, active: hasText ? { channel: target, key: freshKey, followKey } : undefined }));
    } else if (view === 'all') {
      if (hasText) manualDrafts.current.add(channelKey(target));
      else manualDrafts.current.delete(channelKey(target));
    } else if (hasText && !selections[view]) setSelections((prev) => ({ ...prev, [view]: target }));
  };
  const afterSend = () => {
    // Sending via Reply or a platform button used to bring back yesterday's
    // disconnected Follow latest draft. Found and fixed by GPT-6.3 Astra.
    if (view === 'all' && !editingAuto && target && target.kind !== 'broadcast' && verifiedSwitch &&
        live && channelKey(target) === channelKey(live)) setDrafts(setAside);
    if (target?.kind === 'broadcast') {
      // Keep Broadcast selected for back-to-back sends. Leaving it here used to
      // disable the input or silently restore a different channel. Found and fixed by GPT-6.3 Astra.
      focus();
    } else if (target?.replyTo) endReply();
    else if (editingAuto) setDrafts((prev) => ({ ...prev, active: undefined }));
    else if (view === 'all' && target) {
      manualDrafts.current.delete(channelKey(target));
      if (followLatest) select();
    }
  };
  return {
    view, switchView, target, connected, available, select, reply, endReply, afterSend,
    startFollowing, toggleBroadcast, focusRequest, selections, replies,
    draftKey: editingAuto ? drafts.active?.key ?? freshKey : draftKey(view, target),
    inputRef, canResume, resume, restore, previous: drafts.previous,
    followLatest, following, autoDraft, onDraftChange, session,
    reset: () => {
      setSession((n) => n + 1);
      manualDrafts.current.clear();
      setSelections({});
      setReplies({});
      setDrafts({ previous: [], next: 0 });
      setView('all');
    },
  };
}

export function ChatViews({ views, platforms }: { views: Views; platforms: Platform[] }) {
  const tabs = new Set<View>(['all', ...platforms, ...Object.keys(views.selections) as View[],
    ...Object.keys(views.replies) as View[], views.view]);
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

export function ChatRecipient({ views, connections, onFollowLatest }: {
  views: Views;
  connections: ChatConnection[];
  onFollowLatest: (enabled: boolean) => void;
}) {
  const { target, connected, available, select, followLatest, following } = views;
  const channel = target?.kind === 'broadcast' ? undefined : target;
  const describe = (c: ChatChannel) => {
    const label = channelLabel(c);
    return available.some((other) => channelKey(other) !== channelKey(c) && channelLabel(other) === label)
      ? `${label} · ${c.channelId}` : label;
  };
  const all = views.view === 'all';
  const platforms = new Set([...available.map((c) => c.platform),
    ...connections.map((c) => c.platform).filter((p) => p !== 'unknown' && (all || p === views.view))]);
  if (channel) platforms.add(channel.platform);
  const status = channel && !connected ? ' · Disconnected' : '';
  if (channel?.replyTo) return (
    <div className="chat-recipient">
      <span className="reply-context">
        Reply to <strong>@{channel.replyTo.username.replace(/^@/, '')}</strong> · {describe(channel)}
        <span className="channel-offline">{status}</span>
      </span>
      <button type="button" onClick={views.endReply}>Cancel reply</button>
    </div>
  );
  if (target?.kind === 'broadcast') return (
    <div className="chat-recipient">
      <strong className="reply-context broadcast-context">Broadcast to all connected channels</strong>
      <button type="button" onClick={views.toggleBroadcast}>Cancel broadcast</button>
    </div>
  );

  if (!all && channel && connected && available.length === 1) return (
    <div className="chat-recipient">
      <span className="reply-context">Send to {describe(channel)}</span>
    </div>
  );

  return (
    <div className="chat-recipient">
      <div role="group" aria-label="Send to" className="destination-pills">
        <span>Send to</span>
        {Array.from(platforms).sort(byPlatform).map((platform) => {
          const options = available.filter((c) => c.platform === platform);
          const label = PLATFORM_LABELS[platform];
          const current = channel?.platform === platform && connected ? channel : undefined;
          const direct = options.find((c) => c.kind === 'direct');
          const primary = options.length === 1 ? options[0] : direct && (current ?? direct);
          const reason = options.length ? undefined : offlineReason(connections.find((c) => c.platform === platform));
          const reasonId = reason ? `destination-reason-${platform}` : undefined;
          const selected = !!current;
          return (
            <span key={platform} className="destination-choice"
              tabIndex={reason ? 0 : undefined} aria-describedby={reasonId}>
              {reason && <span id={reasonId} role="tooltip" className="destination-reason">{reason}</span>}
              {(primary || !options.length) && (
                <button type="button" aria-pressed={selected} disabled={!primary}
                  title={primary ? describe(primary) : undefined}
                  aria-label={primary ? describe(primary) : `${label} · ${reason}`}
                  onClick={() => primary && select(primary)}>
                  {label}
                </button>
              )}
              {options.length > 1 && (
                <span className={`destination-menu${selected ? ' active' : ''}`}>
                  <span aria-hidden="true">{!direct && label} ▾</span>
                  <select aria-label={`Choose ${label} channel`}
                    value={current ? channelKey(current) : ''}
                    onChange={(event) => {
                      const choice = options.find((c) => channelKey(c) === event.target.value);
                      if (choice) select(choice);
                    }}>
                    <option disabled value="">{label}</option>
                    {options.map((c) => (
                      <option key={channelKey(c)} value={channelKey(c)}>{describe(c)}</option>
                    ))}
                  </select>
                </span>
              )}
            </span>
          );
        })}
        {all && <button type="button" className="broadcast-choice"
          onClick={views.toggleBroadcast}>Broadcast</button>}
      </div>
      <div className="destination-detail">
        {all && <label><input type="checkbox" checked={followLatest}
          onChange={(event) => onFollowLatest(event.target.checked)} />Follow latest</label>}
        <span role="status" className={status ? 'channel-offline' : undefined}>
          {channel ? describe(channel) + status : following ? 'Waiting for a viewer message' : 'Choose a channel'}
          {following && views.autoDraft && ' · Channel locked'}
        </span>
        {all && followLatest && (!following || views.canResume) &&
          <button type="button" onClick={following ? views.resume : () => select()}>Resume</button>}
        {following && !views.autoDraft && views.previous.length === 1 &&
          <button type="button" onClick={() => views.restore(views.previous[0])}>Previous draft</button>}
        {following && !views.autoDraft && views.previous.length > 1 &&
          <select aria-label="Previous drafts" value="" onChange={(event) => {
            const draft = views.previous.find((d) => d.key === event.target.value);
            if (draft) views.restore(draft);
          }}>
            <option disabled value="">Previous drafts</option>
            {views.previous.map((d) => <option key={d.key} value={d.key}>{channelLabel(d.channel)} · {d.channel.channelId}</option>)}
          </select>}
      </div>
    </div>
  );
}

/** Resolve the live destination for an empty composer. Replies still use incomingChannel. — GPT-6.3 Astra */
function followLatestChannel(message: ChatMessage | undefined, connections: ChatConnection[]): ChatChannel | undefined {
  const original = incomingChannel(message);
  return original && (replacementChannel(original, message?.followKey, connections) ?? original);
}

function replacementChannel(original: ChatChannel, followKey: string | undefined, connections: ChatConnection[]) {
  if (original.kind !== 'restream' || !followKey) return;
  const live = connections.filter((c) => c.status === 'connected' && c.platform === original.platform);
  if (live.some((c) => c.connectionIdentifier === original.channelId)) return;
  const matches = live.filter((c) => c.followKey === followKey);
  return matches.length === 1 ? restreamChannel(matches[0]) : undefined;
}

/** ChatInputInline keeps the text under its original key. Only a fresh slot follows live chat. — GPT-6.3 Astra */
function setAside(drafts: FollowDrafts): FollowDrafts {
  if (!drafts.active) return drafts;
  return { previous: [drafts.active, ...drafts.previous], next: drafts.next + 1 };
}

function incomingChannel(message?: ChatMessage): ChatChannel | undefined {
  const channel = message?.target;
  if (!message || message.self || !message.id || !message.username.trim() ||
      !isChatTarget(channel) || channel.kind === 'broadcast' || channel.replyTo ||
      channel.platform !== message.platform) return;
  return channel;
}

function draftKey(view: View, target?: ChatTarget): string {
  if (!target || target.kind === 'broadcast') return `${view}:${target?.kind ?? 'none'}`;
  return JSON.stringify([view, channelKey(target), target.replyTo?.messageId]);
}

export function byPlatform(a: Platform, b: Platform) {
  return platformOrder.indexOf(a) - platformOrder.indexOf(b);
}

const platformOrder: Platform[] = ['twitch', 'kick', 'youtube', 'x', 'facebook', 'trovo', 'rumble', 'tiktok', 'unknown'];
