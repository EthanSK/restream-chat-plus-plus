import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../renderer/App';
import { DEFAULT_SETTINGS, type ChatConnection, type ChatHistoryPage, type ChatMessage, type ChatSendEnqueuePayload, type ChatSendStatus, type SilenceUserResult, type Settings, type DirectChatConnection } from '../shared/types';
import { setSilencedUser } from '../shared/message-filters';
import { ChatFeed } from '../renderer/ChatFeed';
import { ChatInputInline } from '../renderer/ChatInputInline';

const api = vi.hoisted(() => ({
  onStatus: undefined as ((status: ChatSendStatus) => void) | undefined,
  onChat: undefined as ((message: ChatMessage) => void) | undefined,
  setSettings: vi.fn(),
  pushSettings: undefined as ((settings: Settings) => void) | undefined,
  pushConnections: undefined as ((connections: ChatConnection[]) => void) | undefined,
  pushDirect: undefined as ((connections: DirectChatConnection[]) => void) | undefined,
  onClear: undefined as (() => void) | undefined,
  loadOlderChatMessages: vi.fn<(before?: number) => Promise<ChatHistoryPage>>(),
  setUserSilenced: vi.fn<(username: string, silenced: boolean) => Promise<SilenceUserResult>>(),
  signInToSend: vi.fn<() => Promise<boolean>>(),
  authLogout: vi.fn(), authStart: vi.fn(), enqueueChatSend: vi.fn<(payload: ChatSendEnqueuePayload) => void>(),
}));
vi.mock('../renderer/api', async () => {
  const { DEFAULT_SETTINGS } = await import('../shared/types');
  const noopSubscription = () => () => undefined;
  return { rcpp: {
    authStatus: async () => ({ authenticated: true }),
    getSettings: async () => DEFAULT_SETTINGS,
    setSettings: api.setSettings,
    connectionState: async () => ({ status: 'connected' }),
    getConnections: async () => ['yt-1', 'yt-2'].map((connectionIdentifier) => ({
      connectionIdentifier, platform: 'youtube', status: 'connected', channelName: 'Channel',
    })),
    getDirectChatConnections: async () => [{ provider: 'twitch', status: 'connected', accountId: '42' }], getUpdateStatus: async () => null,
    onAuthStatus: noopSubscription, onConnectionState: noopSubscription,
    onConnections: (callback: (connections: ChatConnection[]) => void) => {
      api.pushConnections = callback;
      return noopSubscription();
    },
    onChatMessage: (callback: (message: ChatMessage) => void) => {
      api.onChat = callback;
      return noopSubscription();
    },
    onReconnectSucceeded: noopSubscription, onMenuOpenSettings: noopSubscription,
    onChatClear: (callback: () => void) => {
      api.onClear = callback;
      return noopSubscription();
    },
    loadOlderChatMessages: api.loadOlderChatMessages,
    setUserSilenced: api.setUserSilenced,
    onSettingsPush: (callback: (settings: Settings) => void) => {
      api.pushSettings = callback;
      return noopSubscription();
    },
    onDirectChatConnections: (callback: (connections: DirectChatConnection[]) => void) => {
      api.pushDirect = callback;
      return noopSubscription();
    },
    onUpdateStatus: noopSubscription,
    onChatSendStatus: (callback: (status: ChatSendStatus) => void) => { api.onStatus = callback; return () => undefined; },
    signInToSend: api.signInToSend, authLogout: api.authLogout,
    authStart: api.authStart, enqueueChatSend: api.enqueueChatSend,
  } };
});
vi.mock('../renderer/ChatSourcesBar', () => ({ ChatSourcesBar: () => null }));
vi.mock('../renderer/ChatFeed', () => ({ ChatFeed: () => null }));
vi.mock('../renderer/ChatInputInline', () => ({ ChatInputInline: () => null }));
vi.mock('../renderer/SettingsDrawer', () => ({ SettingsDrawer: () => null }));
vi.mock('../renderer/UpdateBanner', () => ({ UpdateBanner: () => null }));
vi.mock('../renderer/ViewerCount', () => ({ ViewerCount: () => null }));

let renderer: TestRenderer.ReactTestRenderer;
afterEach(() => { act(() => renderer?.unmount()); vi.useRealTimers(); vi.clearAllMocks(); });

it('applies a saved silence change to live chat and loaded history without reload', async () => {
  const row: ChatMessage = { id: 'live', text: 'hello', platform: 'youtube', username: '@viewer', ts: 2 };
  const older = { ...row, id: 'older', ts: 1 };
  api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [older] });
  api.setUserSilenced.mockImplementation(async (username, silenced) => ({
    ok: true,
    settings: setSilencedUser(DEFAULT_SETTINGS, username, silenced),
  }));
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const feed = () => renderer.root.findByType(ChatFeed).props;
  act(() => api.onChat?.(row));
  await act(async () => feed().historyControls.loadOlder());

  await act(async () => feed().onSetUserSilenced(row.username, true));
  expect(feed().isUserSilenced(row.username)).toBe(true);
  expect(feed().messages.map(feed().getMessageFilterFlags)).toEqual([
    { ignoredByTts: true, ignoredByNotifications: true },
    { ignoredByTts: true, ignoredByNotifications: true },
  ]);

  await act(async () => feed().onSetUserSilenced(row.username, false));
  expect(feed().isUserSilenced(row.username)).toBe(false);
  expect(feed().messages.map(feed().getMessageFilterFlags)).toEqual([{}, {}]);
  expect(api.setUserSilenced.mock.calls).toEqual([['@viewer', true], ['@viewer', false]]);
});

describe('loading older chat messages', () => {
  const row = (historySequence: number): ChatMessage => ({
    id: String(historySequence),
    platform: 'twitch',
    username: 'viewer',
    text: `Message ${historySequence}`,
    ts: historySequence,
    historySequence,
  });
  const feed = () => renderer.root.findByType(ChatFeed).props;

  it('prepends older pages without moving live indices or duplicating a live arrival', async () => {
    api.loadOlderChatMessages
      .mockResolvedValueOnce({ messages: [row(2), row(3)], nextBefore: 2 })
      .mockResolvedValueOnce({ messages: [row(1)] });
    await act(async () => { renderer = TestRenderer.create(<App />); });
    const initialIndex = feed().firstItemIndex;
    act(() => api.onChat?.(row(3)));
    await act(async () => feed().historyControls.loadOlder());
    expect(api.loadOlderChatMessages).toHaveBeenNthCalledWith(1, 3);
    expect(feed().messages.map((message: ChatMessage) => message.id)).toEqual(['2', '3']);
    expect(feed().firstItemIndex).toBe(initialIndex - 1);

    act(() => api.onChat?.(row(4)));
    await act(async () => feed().historyControls.loadOlder());
    expect(api.loadOlderChatMessages).toHaveBeenNthCalledWith(2, 2);
    expect(feed().messages.map((message: ChatMessage) => message.id)).toEqual(['1', '2', '3', '4']);
    expect(feed().firstItemIndex).toBe(initialIndex - 2);
    expect(feed().historyControls.status).toBe('exhausted');
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });

  it('fetches from an empty feed and ignores a pending reply after Clear Chat', async () => {
    let completePage!: (page: ChatHistoryPage) => void;
    api.loadOlderChatMessages.mockReturnValueOnce(
      new Promise((resolve) => { completePage = resolve; }),
    );
    await act(async () => { renderer = TestRenderer.create(<App />); });
    act(() => {
      feed().historyControls.loadOlder();
      feed().historyControls.loadOlder();
    });
    expect(api.loadOlderChatMessages).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(feed().historyControls.status).toBe('loading');
    act(() => api.onClear?.());
    await act(async () => completePage({ messages: [row(1)] }));
    expect(feed().messages).toEqual([]);
    expect(feed().historyControls.status).toBe('ready');

    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [row(1)] });
    await act(async () => feed().historyControls.loadOlder());
    expect(api.loadOlderChatMessages).toHaveBeenNthCalledWith(2, undefined);
    expect(feed().messages).toEqual([row(1)]);
  });
});

describe('queue-owned send status', () => {
  it('keeps acknowledged queued sends and automatic retries pending beyond 30 seconds', async () => {
    vi.useFakeTimers();
    await act(async () => { renderer = TestRenderer.create(<App />); });
    chooseDestination('restream:youtube:yt-1');
    act(() => renderer.root.findByType(ChatInputInline).props.onSend('slow delivery'));
    const { clientId } = api.enqueueChatSend.mock.calls[0][0];
    act(() => api.onStatus?.({ clientId, status: 'pending' }));
    act(() => { vi.advanceTimersByTime(90_000); });
    expect(renderer.root.findByType(ChatFeed).props.messages[0].pendingSend).toBe('sending');
    expect(renderer.root.findAllByProps({ className: 'send-notice-text' })).toHaveLength(0);
    act(() => api.onStatus?.({ clientId, status: 'retrying', attempt: 2, maxAttempts: 5 }));
    act(() => { vi.advanceTimersByTime(90_000); });
    expect(renderer.root.findByType(ChatFeed).props.messages[0].pendingSend).toBe('retrying');
    act(() => api.onStatus?.({ clientId, status: 'sent' }));
    expect(renderer.root.findByType(ChatFeed).props.messages[0].pendingSend).toBeUndefined();
    expect(api.enqueueChatSend).toHaveBeenCalledOnce();
  });

  it('retains the missing-acknowledgement guard and clears its warning on confirmed success', async () => {
    vi.useFakeTimers();
    await act(async () => { renderer = TestRenderer.create(<App />); });
    chooseDestination('restream:youtube:yt-1');
    act(() => renderer.root.findByType(ChatInputInline).props.onSend('lost acknowledgement'));
    const { clientId } = api.enqueueChatSend.mock.calls[0][0];
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(renderer.root.findByType(ChatFeed).props.messages[0].pendingSend).toBe('failed');
    expect(renderer.root.findAllByProps({ className: 'send-notice-text' })).toHaveLength(1);
    act(() => api.onStatus?.({ clientId, status: 'sent' }));
    expect(renderer.root.findByType(ChatFeed).props.messages[0].pendingSend).toBeUndefined();
    expect(renderer.root.findAllByProps({ className: 'send-notice-text' })).toHaveLength(0);
  });

  it('keeps genuine exhausted failures visible without clearing another message warning', async () => {
    vi.useFakeTimers();
    await act(async () => { renderer = TestRenderer.create(<App />); });
    chooseDestination('restream:youtube:yt-1');
    act(() => renderer.root.findByType(ChatInputInline).props.onSend('failed destination'));
    const { clientId } = api.enqueueChatSend.mock.calls[0][0];
    act(() => api.onStatus?.({ clientId, status: 'pending' }));
    act(() => api.onStatus?.({ clientId, status: 'failed', reason: 'destination-send-failed', error: 'Kick rejected this message.', attempt: 5, maxAttempts: 5 }));
    act(() => api.onStatus?.({ clientId: 'another-message', status: 'sent' }));
    expect(renderer.root.findByType(ChatFeed).props.messages[0].pendingSend).toBe('failed');
    expect(renderer.root.findByProps({ className: 'send-notice-text' }).children.join('')).toBe('Kick rejected this message.');
  });
});

describe('Sign in to send banner', () => {
  it.each([true, false])('opens sending login only, shows waiting state, and handles completion=%s', async (ok) => {
    let finishLogin!: (ok: boolean) => void;
    api.signInToSend.mockReturnValue(new Promise<boolean>((resolve) => { finishLogin = resolve; }));
    await act(async () => { renderer = TestRenderer.create(<App />); });
    act(() => api.onStatus?.({
      clientId: 'test', status: 'retrying', reason: 'destination-send-failed',
      error: 'Sent to Twitch, Kick. Restream failed.',
      destinations: [{ destination: 'restream', ok: false, reason: 'no-session-cookies' }],
    }));
    const button = renderer.root.findAllByType('button').find((node) => node.children.includes('Sign in to send'));
    expect(button).toBeDefined();
    act(() => button?.props.onClick());
    expect(api.signInToSend).toHaveBeenCalledOnce();
    expect(renderer.root.findAllByType('button').find((node) => node.children.includes('Waiting for sign in...'))?.props.disabled).toBe(true);
    await act(async () => finishLogin(ok));
    const notice = renderer.root.findByProps({ className: 'send-notice-text' }).children.join('');
    expect(notice).toContain(ok ? 'Retry any messages still marked as failed.' : 'sign in was not completed');
    expect(api.authLogout).not.toHaveBeenCalled();
    expect(api.authStart).not.toHaveBeenCalled();
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });
});


function chooseDestination(value: string) {
  if (value === 'broadcast') {
    act(() => renderer.root.findByProps({ className: 'broadcast-choice' }).props.onClick());
  } else {
    act(() => renderer.root.findByProps({ 'aria-label': 'Choose YouTube channel' }).props.onChange({ target: { value } }));
  }
}

it('explains an unavailable destination on its wrapper and removes the hint when it reconnects', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const youtube: ChatConnection = {
    connectionIdentifier: 'yt-1', connectionUuid: 'one', eventSourceId: 13, platform: 'youtube',
    status: 'error', reason: 'youtube_livechat_ended', updatedAt: 1,
  };
  act(() => api.pushConnections?.([youtube]));
  const wrapper = renderer.root.findByProps({ 'aria-describedby': 'destination-reason-youtube' });
  const button = () => wrapper.findByType('button');
  const hint = wrapper.findByProps({ role: 'tooltip' });
  expect(hint.children).toEqual(['YouTube live chat ended']);
  expect(wrapper.props.tabIndex).toBe(0);
  expect(wrapper.props['aria-describedby']).toBe(hint.props.id);
  expect(button().props.disabled).toBe(true);
  expect(button().props.title).toBeUndefined();
  act(() => api.pushConnections?.([{ ...youtube, reason: 'event_not_started' }]));
  expect(wrapper.findByProps({ role: 'tooltip' }).children).toEqual(['Event hasn’t started']);
  act(() => api.pushConnections?.([{ ...youtube, status: 'connected', reason: null }]));
  expect(wrapper.findAllByProps({ role: 'tooltip' })).toHaveLength(0);
  expect(wrapper.props.tabIndex).toBeUndefined();
  expect(button().props.disabled).toBe(false);
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
});

it('requires a selection, locks a reply through manual retry and makes broadcasting explicit', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const feed = () => renderer.root.findByType(ChatFeed).props;
  const row: ChatMessage = { id: 'original', platform: 'youtube', username: 'Grace', text: 'hey', ts: 1 };
  act(() => feed().onReply(row));
  act(() => input().onSend('unaddressed'));
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
  const channel = { kind: 'restream', platform: 'youtube', channelId: 'yt-2' } as const;
  act(() => feed().onReply({ ...row, target: channel }));
  expect(renderer.root.findAllByProps({ 'aria-label': 'Send to' })).toHaveLength(0);
  act(() => input().onSend('@Grace hello'));
  const queued = api.enqueueChatSend.mock.calls[0][0];
  expect(queued.target).toEqual({ ...channel, replyTo: { messageId: row.id, username: row.username } });
  expect(input().target).toEqual(channel);
  act(() => api.onStatus?.({ clientId: queued.clientId, status: 'failed', reason: 'destination-send-failed' }));
  chooseDestination('broadcast');
  act(() => feed().onRetrySend(feed().messages[0]));
  expect(api.enqueueChatSend.mock.calls[1][0]).toEqual(queued);
  act(() => input().onSend('announcement'));
  expect(api.enqueueChatSend.mock.calls[2][0].target).toEqual({ kind: 'broadcast' });
  expect(input().target).toEqual(channel);
});

it('keeps the reply in its view, filters locally and never picks one of two same-platform channels', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const feed = () => renderer.root.findByType(ChatFeed).props;
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const switchView = (label: string) => act(() => renderer.root
    .findAllByType('button').find((button) => button.children.join('') === label)?.props.onClick());
  const row: ChatMessage = { id: 'one', platform: 'twitch', username: 'Grace', text: 'hey', ts: 1,
    target: { kind: 'direct', platform: 'twitch', channelId: '42' } };
  act(() => api.onChat?.(row));
  act(() => api.onChat?.({ ...row, id: 'two', platform: 'youtube', target: undefined }));
  switchView('Twitch');
  expect(feed().messages.map((m: ChatMessage) => m.id)).toEqual(['one']);
  expect(input().target.channelId).toBe('42');
  act(() => feed().onReply(row));
  const replyDraft = input().draftKey;
  switchView('YouTube');
  expect(input().connected).toBe(false);
  expect(input().target).toBeUndefined();
  expect(feed().messages.map((m: ChatMessage) => m.id)).toEqual(['two']);
  switchView('Twitch');
  expect(input().draftKey).toBe(replyDraft);
  expect(input().target.replyTo.messageId).toBe('one');
  act(() => renderer.root.findByProps({ children: 'Cancel reply' }).props.onClick());
  expect(input().target).toEqual(row.target);
});

it('follows visible live viewer messages only, pins drafts and resumes after sending', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const feed = () => renderer.root.findByType(ChatFeed).props;
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const yt = { kind: 'restream', channelId: 'yt-2', platform: 'youtube' } as const;
  const twitch = { kind: 'direct', platform: 'twitch', channelId: '42' } as const;
  const a: ChatMessage = { id: 'a', platform: yt.platform, username: 'Grace', text: 'one', ts: 1, target: yt };
  const b: ChatMessage = { ...a, id: 'b', platform: twitch.platform, target: twitch };
  const receive = (row: ChatMessage) => act(() => api.onChat?.(row));
  receive(a);
  expect(input().target).toBeUndefined();
  await act(async () => renderer.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }));
  expect(api.setSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, followLatest: true });
  expect(input().target).toEqual(yt);
  receive({ ...b, self: true });
  api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [{ ...b, id: 'old' }] });
  await act(async () => feed().historyControls.loadOlder());
  expect(input().target).toEqual(yt);
  act(() => input().onDraftChange(true));
  receive(b);
  expect(input().target).toEqual(yt);
  act(() => input().onSend('for Grace'));
  expect(api.enqueueChatSend.mock.calls[0][0].target).toEqual(yt);
  expect(input().target).toEqual(twitch);
  act(() => feed().onReply(a));
  receive({ ...b, id: 'next' });
  expect(input().target.replyTo.messageId).toBe('a');
  act(() => renderer.root.findByProps({ children: 'Cancel reply' }).props.onClick());
  expect(input().target).toEqual(twitch);
  chooseDestination('restream:youtube:yt-1');
  receive({ ...b, id: 'later' });
  expect(input().target.channelId).toBe('yt-1');
  chooseDestination('broadcast');
  receive({ ...a, id: 'latest' });
  expect(input().target).toEqual({ kind: 'broadcast' });
  act(() => renderer.root.findByProps({ children: 'Cancel broadcast' }).props.onClick());
  expect(input().target.channelId).toBe('yt-1');
  act(() => renderer.root.findByProps({ children: 'Resume' }).props.onClick());
  expect(input().target).toEqual(yt);
  receive({ ...b, id: 'unverified', target: undefined });
  expect(input().connected).toBe(false);
  act(() => input().onSend('must not send'));
  expect(api.enqueueChatSend).toHaveBeenCalledTimes(1);
  act(() => api.onClear?.());
  expect(input().target).toBeUndefined();
});

it('follows the last non-ignored viewer across consecutive content and username matches', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const feed = () => renderer.root.findByType(ChatFeed).props;
  const settings = { ...DEFAULT_SETTINGS, followLatest: true, filters: {
    tts: { ignoreRegex: ['^!song$'], ignoreUsernameRegex: ['^songbot$'] },
    notifications: { ignoreRegex: ['^!uptime$'], ignoreUsernameRegex: ['^timebot$'] },
  } };
  act(() => api.pushSettings?.(settings));
  const twitch: ChatMessage = { id: 'viewer', platform: 'twitch', username: 'Grace', text: 'hey', ts: 1,
    target: { kind: 'direct', platform: 'twitch', channelId: '42' } };
  const youtube: ChatMessage = { ...twitch, id: 'new', platform: 'youtube',
    target: { kind: 'restream', platform: 'youtube', channelId: 'yt-2' } };
  const receive = (row: ChatMessage) => act(() => api.onChat?.(row));
  receive({ ...youtube, id: 'only', text: '!song' });
  expect(input().target).toBeUndefined();
  receive(twitch);
  for (const match of [{ text: '!SONG' }, { text: '!uptime' }, { username: 'SongBot' }, { username: 'TimeBot' }]) {
    receive({ ...youtube, ...match, id: match.text ?? match.username });
    expect(input().target).toEqual(twitch.target);
  }
  expect(feed().messages).toHaveLength(6);
  receive(youtube);
  expect(input().target).toEqual(youtube.target);
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
});

it('rechecks current regex rules when they change without redirecting drafts or explicit replies', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const settings = { ...DEFAULT_SETTINGS, followLatest: true };
  const silenced = setSilencedUser(settings, 'Grace', true);
  const latest: ChatMessage = { id: 'latest', username: 'Grace', text: 'hello', ts: 2, platform: 'youtube',
    target: { kind: 'restream', platform: 'youtube', channelId: 'yt-2' } };
  const previous: ChatMessage = { ...latest, id: 'previous', username: 'Sam', ts: 1, ignoredByTts: true,
    target: { kind: 'restream', platform: 'youtube', channelId: 'yt-1' } };
  act(() => api.pushSettings?.(settings));
  act(() => api.onChat?.(previous));
  act(() => api.onChat?.(latest));
  act(() => input().onDraftChange(true));
  act(() => api.pushSettings?.(silenced));
  expect(input().target).toEqual(latest.target);
  act(() => input().onDraftChange(false));
  expect(input().target).toEqual(previous.target);
  act(() => renderer.root.findByType(ChatFeed).props.onReply(latest));
  expect(input().target.replyTo.messageId).toBe('latest');
  act(() => renderer.root.findByProps({ children: 'Cancel reply' }).props.onClick());
  expect(input().target).toEqual(previous.target);
  act(() => api.pushSettings?.(settings));
  expect(input().target).toEqual(latest.target);
});

it('keeps an automatic draft on the original account through filters, disconnect, replacement and recovery', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const receive = (row: ChatMessage) => act(() => api.onChat?.(row));
  const settings = { ...DEFAULT_SETTINGS, followLatest: true, hiddenUsers: ['hidden'] };
  act(() => api.pushSettings?.(settings));
  const first: ChatMessage = { id: 'a', platform: 'twitch', username: 'Grace', text: 'one', ts: 1,
    target: { kind: 'direct', platform: 'twitch', channelId: '42' } };
  const next: ChatMessage = { ...first, id: 'b', platform: 'youtube',
    target: { kind: 'restream', platform: 'youtube', channelId: 'yt-1' } };
  receive(first);
  receive({ ...next, username: 'hidden' });
  expect(input().target).toEqual(first.target);
  act(() => api.pushSettings?.({ ...settings, filter: { ...settings.filter,
    platforms: { ...settings.filter.platforms, youtube: false } } }));
  receive({ ...next, id: 'filtered' });
  expect(input().target).toEqual(first.target);
  act(() => input().onDraftChange(true));
  const draft = input().draftKey;
  act(() => api.pushSettings?.(settings));
  act(() => api.pushDirect?.([{ provider: 'twitch', accountId: '99', status: 'connected' }]));
  expect(input().target).toEqual(first.target);
  expect(input().connected).toBe(false);
  act(() => input().onSend('wrong account'));
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
  act(() => api.pushDirect?.([{ provider: 'twitch', accountId: '42', status: 'connected' }]));
  expect(input().connected).toBe(true);
  expect(input().draftKey).toBe(draft);
  receive({ ...next, id: 'fresh' });
  act(() => input().onDraftChange(false));
  expect(input().target).toEqual(next.target);
});

it('keeps All visible after a one-click direct selection and disarms Broadcast on view change', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const tabs = () => renderer.root.findByProps({ 'aria-label': 'Chat views' }).findAllByType('button');
  act(() => renderer.root.findByProps({ 'aria-label': 'Twitch · Direct · 42' }).props.onClick());
  expect(tabs()[0].props['aria-pressed']).toBe(true);
  expect(input().target).toMatchObject({ kind: 'direct', platform: 'twitch', channelId: '42' });
  chooseDestination('broadcast');
  expect(input().target.kind).toBe('broadcast');
  act(() => tabs()[1].props.onClick());
  act(() => tabs()[0].props.onClick());
  expect(input().target.kind).toBe('direct');
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
});

it('enabling Follow latest preserves a manual draft until sent', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  chooseDestination('restream:youtube:yt-1');
  act(() => input().onDraftChange(true));
  const draft = input().draftKey;
  const target = { kind: 'direct', platform: 'twitch', channelId: '42' } as const;
  act(() => api.onChat?.({ id: 'm', platform: 'twitch', username: 'Grace', text: 'one', ts: 1, target }));
  await act(async () => renderer.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }));
  expect(input().draftKey).toBe(draft);
  act(() => input().onSend('still for YouTube'));
  expect(api.enqueueChatSend.mock.calls[0][0].target).toMatchObject({ channelId: 'yt-1' });
  expect(input().target).toEqual(target);
});
