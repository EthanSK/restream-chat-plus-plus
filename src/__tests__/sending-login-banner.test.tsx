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
  getSettings: vi.fn<() => Promise<Settings>>(),
  authStatus: vi.fn(),
  pushAuth: undefined as ((value: { authenticated: boolean }) => void) | undefined,
  direct: vi.fn(),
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
    authStatus: api.authStatus.mockResolvedValue({ authenticated: true }),
    getSettings: api.getSettings.mockResolvedValue(DEFAULT_SETTINGS),
    setSettings: api.setSettings,
    connectionState: async () => ({ status: 'connected' }),
    getConnections: async () => ['yt-1', 'yt-2'].map((connectionIdentifier) => ({
      connectionIdentifier, platform: 'youtube', status: 'connected', channelName: 'Channel',
    })),
    getDirectChatConnections: api.direct.mockResolvedValue([{ provider: 'twitch', status: 'connected', accountId: '42' }]), getUpdateStatus: async () => null,
    onAuthStatus: (callback: typeof api.pushAuth) => {
      api.pushAuth = callback;
      return noopSubscription();
    },
    onConnectionState: noopSubscription,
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
  expect(input().target).toEqual({ kind: 'broadcast' });
  act(() => renderer.root.findByProps({ children: 'Cancel broadcast' }).props.onClick());
  expect(input().target).toEqual(channel);
});

it('keeps Broadcast writable after one click and queues Enter and button sends before delivery', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType('textarea').props;
  const send = () => renderer.root.findByProps({ 'aria-label': 'Broadcast to all channels' }).props;
  const type = (value: string) => act(() => input().onChange({ target: { value } }));
  const enter = () => act(() => input().onKeyDown({ key: 'Enter', preventDefault: vi.fn() }));
  chooseDestination('broadcast');
  expect(input().disabled).toBe(false);
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
  type('one');
  enter();
  expect(input().value).toBe('');
  expect(input().disabled).toBe(false);
  const { clientId } = api.enqueueChatSend.mock.calls[0][0];
  act(() => api.onStatus?.({ clientId, status: 'pending' }));
  type('two');
  expect(send().disabled).toBe(false);
  act(() => send().onClick());
  type('three');
  act(() => api.onStatus?.({ clientId, status: 'retrying', attempt: 2, maxAttempts: 5 }));
  expect(input().value).toBe('three');
  enter();
  const queued = api.enqueueChatSend.mock.calls.map(([payload]) => payload);
  expect(queued.map(({ text }) => text)).toEqual(['one', 'two', 'three']);
  expect(new Set(queued.map(({ clientId }) => clientId)).size).toBe(3);
  for (const payload of queued) expect(payload.target).toEqual({ kind: 'broadcast' });
  expect(input().disabled).toBe(false);
  expect(input().value).toBe('');
  act(() => renderer.root.findByProps({ children: 'Cancel broadcast' }).props.onClick());
  expect(renderer.root.findByType(ChatInputInline).props.target).toBeUndefined();
});

it('keeps the Broadcast draft editable through reconnect and isolates it from replies and Follow latest', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType('textarea').props;
  const target = () => renderer.root.findByType(ChatInputInline).props.target;
  const viewer: ChatMessage = { id: 'm', platform: 'twitch', username: 'Grace', text: 'hi', ts: 1,
    target: { kind: 'direct', platform: 'twitch', channelId: '42' } };
  act(() => api.pushSettings?.({ ...DEFAULT_SETTINGS, followLatest: true }));
  act(() => api.pushConnections?.([]));
  act(() => api.pushDirect?.([]));
  expect(renderer.root.findByProps({ className: 'broadcast-choice' }).props.disabled).toBeFalsy();
  chooseDestination('broadcast');
  expect(input().disabled).toBe(false);
  act(() => input().onChange({ target: { value: 'still typing' } }));
  act(() => input().onKeyDown({ key: 'Enter', preventDefault: vi.fn() }));
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
  expect(renderer.root.findByProps({ 'aria-label': 'Broadcast to all channels' }).props.disabled).toBe(true);
  act(() => api.pushDirect?.([{ provider: 'twitch', accountId: '42', status: 'connected' }]));
  act(() => api.onChat?.(viewer));
  expect(input().value).toBe('still typing');
  expect(target()).toEqual({ kind: 'broadcast' });
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
  act(() => renderer.root.findByType(ChatFeed).props.onReply(viewer));
  expect(input().value).toBe('');
  expect(target().replyTo.messageId).toBe(viewer.id);
  act(() => renderer.root.findByProps({ children: 'Cancel reply' }).props.onClick());
  expect(target()).toEqual({ kind: 'broadcast' });
  expect(input().value).toBe('still typing');
  expect(renderer.root.findByProps({ 'aria-label': 'Broadcast to all channels' }).props.disabled).toBe(false);
  act(() => renderer.root.findByProps({ children: 'Cancel broadcast' }).props.onClick());
  expect(target()).toEqual(viewer.target);
  expect(input().value).toBe('');
});

it('does not show a saved Broadcast before sign-in and keeps typing available during a direct reconnect', async () => {
  api.authStatus.mockResolvedValueOnce({ authenticated: false });
  api.direct.mockResolvedValueOnce([]);
  api.getSettings.mockResolvedValueOnce({ ...DEFAULT_SETTINGS, broadcastEnabled: true });
  await act(async () => { renderer = TestRenderer.create(<App />); });
  expect(renderer.root.findAllByType('textarea')).toHaveLength(0);
  act(() => api.pushDirect?.([{ provider: 'twitch', accountId: '42', status: 'connected' }]));
  const input = () => renderer.root.findByType('textarea').props;
  act(() => input().onChange({ target: { value: 'waiting' } }));
  act(() => api.pushDirect?.([]));
  expect(input().disabled).toBe(false);
  expect(input().value).toBe('waiting');
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
});

it('remembers Broadcast across clear and reload until cancelled, including after a single-channel reply', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const saved = { ...DEFAULT_SETTINGS, broadcastEnabled: true };
  chooseDestination('broadcast');
  expect(api.setSettings).toHaveBeenCalledWith(saved);
  act(() => api.onClear?.());
  expect(input().target).toEqual({ kind: 'broadcast' });
  act(() => renderer.unmount());
  api.getSettings.mockResolvedValueOnce(saved);
  await act(async () => { renderer = TestRenderer.create(<App />); });
  expect(input().target).toEqual({ kind: 'broadcast' });
  expect(api.enqueueChatSend).not.toHaveBeenCalled();
  const target = { kind: 'direct', platform: 'twitch', channelId: '42' };
  act(() => renderer.root.findByType(ChatFeed).props.onReply({
    id: 't1', platform: 'twitch', username: 'Sam', target, text: 'hello', ts: 1,
  }));
  act(() => input().onSend('reply'));
  expect(api.enqueueChatSend.mock.calls[0][0].target).toEqual({ ...target, replyTo: { messageId: 't1', username: 'Sam' } });
  expect(input().target).toEqual({ kind: 'broadcast' });
  act(() => renderer.root.findByProps({ children: 'Cancel broadcast' }).props.onClick());
  expect(api.setSettings).toHaveBeenLastCalledWith(DEFAULT_SETTINGS);
  expect(input().target).toBeUndefined();
  act(() => renderer.unmount());
  await act(async () => { renderer = TestRenderer.create(<App />); });
  expect(input().target).toBeUndefined();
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

describe('Follow latest at startup and between sends', () => {
  const youtube = { id: 'saved', username: 'Grace', platform: 'youtube', text: 'hi', ts: 1,
    target: { kind: 'restream', platform: 'youtube', channelId: 'yt-1' } } satisfies ChatMessage;
  const twitch: ChatMessage = { ...youtube, id: 'live', platform: 'twitch',
    target: { kind: 'direct', platform: 'twitch', channelId: '42' } };
  const settings = { ...DEFAULT_SETTINGS, followLatest: true };
  const field = () => renderer.root.findByType('textarea').props;
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const button = () => renderer.root.findByProps({ 'aria-label': 'Send' }).props;
  const type = (value: string) => act(() => field().onChange({ target: { value } }));
  const enter = () => act(() => field().onKeyDown({ key: 'Enter', preventDefault: vi.fn() }));
  const receive = (message: ChatMessage) => act(() => api.onChat?.(message));
  const feed = () => renderer.root.findByType(ChatFeed).props;
  async function start(config = settings) {
    api.getSettings.mockResolvedValueOnce(config);
    await act(async () => { renderer = TestRenderer.create(<App />); });
  }

  it('queues repeated YouTube sends before any acknowledgement or viewer, then follows the next viewer', async () => {
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [] });
    await start();
    chooseDestination('restream:youtube:yt-1');
    for (let i = 0; i < 5; i++) {
      expect(field().disabled).toBe(false);
      type('again');
      expect(button().disabled).toBe(false);
      if (i % 2) act(() => button().onClick());
      else enter();
      expect(field().value).toBe('');
      expect(input().target).toMatchObject(youtube.target);
    }
    const sent = api.enqueueChatSend.mock.calls.map(([payload]) => payload);
    expect(new Set(sent.map((p) => p.clientId)).size).toBe(5);
    for (const p of sent) expect(p.target).toMatchObject(youtube.target);
    receive({ ...youtube, self: true });
    type('still YouTube');
    receive(twitch);
    act(() => api.onStatus?.({ clientId: sent[0].clientId, status: 'retrying', attempt: 2, maxAttempts: 5 }));
    expect(field().value).toBe('still YouTube');
    enter();
    expect(api.enqueueChatSend.mock.calls[5][0].target).toMatchObject(youtube.target);
    expect(input().target).toEqual(twitch.target);
  });

  it('starts on the last eligible saved viewer without replaying history or letting pagination redirect sends', async () => {
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [
      { ...twitch, username: 'bot' }, { ...twitch, text: 'ignored' },
      { ...twitch, username: 'hidden' }, { ...twitch, self: true },
    ], nextBefore: 51 }).mockResolvedValueOnce({ messages: [youtube] });
    await start({ ...settings, hiddenUsers: ['hidden'], filters: {
      ...settings.filters, notifications: { ...settings.filters.notifications, ignoreRegex: ['^ignored$'] },
      tts: { ...settings.filters.tts, ignoreUsernameRegex: ['^bot$'] },
    } });
    expect(input().target).toMatchObject(youtube.target);
    expect(api.loadOlderChatMessages).toHaveBeenNthCalledWith(2, 51);
    expect(feed().messages).toEqual([]);
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [twitch] });
    await act(async () => feed().historyControls.loadOlder());
    expect(input().target).toMatchObject(youtube.target);
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
    type('first'); enter();
    type('second'); enter();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(2);
    receive(twitch);
    expect(input().target).toEqual(twitch.target);
  });

  it.each(['first viewer', 'manual channel'])('keeps typing before a destination and binds once on %s', async (route) => {
    api.loadOlderChatMessages.mockRejectedValueOnce(new Error('cache unavailable'));
    await start();
    expect(field().disabled).toBe(false);
    type('early'); enter();
    expect(button().disabled).toBe(true);
    chooseDestination('broadcast');
    expect(field().value).toBe('');
    act(() => renderer.root.findByProps({ children: 'Cancel broadcast' }).props.onClick());
    expect(field().value).toBe('early');
    if (route === 'first viewer') receive(youtube);
    else chooseDestination('restream:youtube:yt-1');
    receive(twitch);
    expect(field().value).toBe('early');
    expect(input().target).toMatchObject(youtube.target);
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
    enter();
    expect(api.enqueueChatSend.mock.calls[0][0].target).toMatchObject(youtube.target);
    expect(input().target).toEqual(twitch.target);
  });

  it.each(['live', 'clear', 'manual send'])('ignores a late cache response after %s', async (mode) => {
    let finish!: (page: ChatHistoryPage) => void;
    api.loadOlderChatMessages.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await start();
    if (mode === 'live') receive(twitch);
    else if (mode === 'clear') act(() => api.onClear?.());
    else {
      act(() => renderer.root.findByProps({ 'aria-label': 'Twitch · Direct · 42' }).props.onClick());
      type('hello'); enter();
    }
    await act(async () => finish({ messages: [youtube] }));
    expect(input().target).toEqual(mode === 'clear' ? undefined : twitch.target);
  });

  it('never guesses across unknown, stale or replaced saved destinations, and reconnects the exact one', async () => {
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [twitch, { ...youtube,
      target: { kind: 'restream', platform: 'youtube', channelId: 'gone' } }] });
    await start();
    expect(input().target).toBeUndefined();
    type('early'); enter();
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
    act(() => api.pushConnections?.([{ platform: 'youtube', connectionIdentifier: 'gone',
      connectionUuid: 'original', eventSourceId: 1, status: 'connected', updatedAt: 2 }]));
    expect(field().value).toBe('early');
    expect(input().connected).toBe(true);
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });

  it('leaves unknown saved viewers unaddressed and never repeats the mention after a reply', async () => {
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [twitch, { ...youtube, target: undefined }] });
    await start();
    expect(input().target).toBeUndefined();
    act(() => feed().onReply(youtube));
    type('@Grace hey'); enter();
    expect(input().target).toEqual(youtube.target);
    expect(field().value).toBe('');
    type('also'); enter();
    expect(api.enqueueChatSend.mock.calls[0][0].target).toMatchObject({ replyTo: { messageId: 'saved' } });
    expect(api.enqueueChatSend.mock.calls[1][0].target).toEqual(youtube.target);
    receive({ ...twitch, target: undefined });
    expect(input().target).toBeUndefined();
    expect(field().disabled).toBe(false);
  });

  it('drops the restored channel after silencing the saved viewer, even after a send', async () => {
    api.loadOlderChatMessages.mockResolvedValue({ messages: [twitch, youtube] });
    await start();
    type('hi'); enter();
    await act(async () => api.pushSettings?.(setSilencedUser(settings, 'Grace', true)));
    expect(input().target).toBeUndefined();
    expect(field().disabled).toBe(false);
    api.loadOlderChatMessages.mockReset();
  });

  it('uses current auth and Follow latest when startup replies arrive out of order', async () => {
    let auth!: (value: { authenticated: boolean }) => void;
    let config!: (value: Settings) => void;
    api.authStatus.mockReturnValueOnce(new Promise((resolve) => { auth = resolve; }));
    api.getSettings.mockReturnValueOnce(new Promise((resolve) => { config = resolve; }));
    api.direct.mockResolvedValueOnce([]);
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [youtube] });
    await act(async () => { renderer = TestRenderer.create(<App />); });
    act(() => api.pushAuth?.({ authenticated: true }));
    await act(async () => auth({ authenticated: false }));
    act(() => api.pushSettings?.(settings));
    await act(async () => config(DEFAULT_SETTINGS));
    expect(input().target).toMatchObject(youtube.target);
    expect(field().disabled).toBe(false);
  });

  it('keeps a direct-only draft through a late startup snapshot and a reconnect', async () => {
    let finish!: (channels: DirectChatConnection[]) => void;
    api.authStatus.mockResolvedValueOnce({ authenticated: false });
    api.direct.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [] });
    await start();
    const direct = [{ provider: 'twitch', accountId: '42', status: 'connected' }] as DirectChatConnection[];
    act(() => api.pushDirect?.(direct));
    type('early');
    await act(async () => finish([]));
    expect(renderer.root.findAllByProps({ 'aria-label': 'Twitch · Direct · 42' })).toHaveLength(1);
    act(() => api.pushDirect?.([]));
    expect(field().value).toBe('early');
    enter();
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
    act(() => api.pushDirect?.(direct));
    receive(twitch);
    expect(field().value).toBe('early');
    enter();
    expect(api.enqueueChatSend.mock.calls[0][0].target).toEqual(twitch.target);
  });

  it('keeps unaddressed typing per view with Follow latest off', async () => {
    await start({ ...settings, followLatest: false });
    type('all');
    const tab = (label: string) => act(() => renderer.root.findByProps({ 'aria-label': 'Chat views' })
      .findAllByType('button').find((item) => item.children.includes(label))?.props.onClick());
    tab('YouTube');
    expect(field().value).toBe('');
    type('separate');
    chooseDestination('restream:youtube:yt-2');
    expect(field().value).toBe('separate');
    enter();
    tab('All');
    expect(field().value).toBe('all');
    chooseDestination('restream:youtube:yt-1');
    expect(field().value).toBe('all');
    enter();
    expect(api.enqueueChatSend.mock.calls.map(([p]) => p.text)).toEqual(['separate', 'all']);
  });

  it('queues on the exact channel during its retry, stops on terminal failure and never guesses', async () => {
    await start();
    chooseDestination('restream:youtube:yt-1');
    type('one'); enter();
    const first = api.enqueueChatSend.mock.calls[0][0];
    act(() => api.onStatus?.({ clientId: first.clientId, status: 'retrying', attempt: 2, maxAttempts: 5 }));
    act(() => api.pushConnections?.([]));
    type('two'); enter();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(2);
    expect(api.enqueueChatSend.mock.calls[1][0].target).toEqual(first.target);
    act(() => api.onStatus?.({ clientId: first.clientId, status: 'failed', reason: 'destination-send-failed' }));
    type('three'); enter();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(2);
    expect(field().value).toBe('three');
    act(() => api.pushConnections?.([{ platform: 'youtube', connectionIdentifier: 'other',
      connectionUuid: 'other', eventSourceId: 1, status: 'connected', updatedAt: 3 }]));
    enter();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(2);
  });

  it('blocks held Enter on a restored broadcast but accepts the next separate press', async () => {
    await start();
    chooseDestination('broadcast');
    type('private draft');
    act(() => feed().onReply(youtube));
    type('@Grace hi'); enter();
    expect(field().value).toBe('private draft');
    const preventDefault = vi.fn();
    act(() => field().onKeyDown({ key: 'Enter', repeat: true, preventDefault }));
    expect(preventDefault).toHaveBeenCalled();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(1);
    enter();
    expect(api.enqueueChatSend.mock.calls[1][0].target).toEqual({ kind: 'broadcast' });
  });

  it('does not redirect a draft started during a saved-channel disconnect', async () => {
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [youtube] });
    await start();
    act(() => api.pushConnections?.([]));
    type('youtube only');
    receive(twitch);
    enter();
    expect(field().value).toBe('youtube only');
    expect(input().target).toMatchObject(youtube.target);
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });

  it('keeps a chosen channel after turning off Follow latest mid-draft', async () => {
    await start();
    receive(youtube);
    type('hi');
    act(() => api.pushSettings?.({ ...settings, followLatest: false }));
    enter();
    receive(twitch);
    type('again'); enter();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(2);
    expect(api.enqueueChatSend.mock.calls[1][0].target).toMatchObject(youtube.target);
  });

  it('never reopens previous chat to change destination after live chat takes over', async () => {
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [twitch] });
    await start();
    receive({ ...youtube, username: 'live viewer' });
    await act(async () => api.pushSettings?.(setSilencedUser(settings, 'live viewer', true)));
    expect(api.loadOlderChatMessages).toHaveBeenCalledTimes(1);
    expect(input().target).toBeUndefined();
  });

  it('still initialises connections and the input when the first auth read fails', async () => {
    api.authStatus.mockRejectedValueOnce(new Error('test'));
    api.direct.mockResolvedValueOnce([]);
    api.loadOlderChatMessages.mockResolvedValueOnce({ messages: [youtube] });
    await start();
    await act(async () => api.pushAuth?.({ authenticated: true }));
    expect(input().target).toMatchObject(youtube.target);
    expect(field().disabled).toBe(false);
  });
});

describe('Follow latest across live events', () => {
  const old: ChatConnection = {
    connectionIdentifier: 'yt-1', connectionUuid: 'old', platform: 'youtube', eventSourceId: 13,
    channelName: 'Channel', followKey: 'account-A', status: 'connected', updatedAt: 1,
  };
  const current = { ...old, connectionIdentifier: 'yt-2', connectionUuid: 'new' };
  const row: ChatMessage = {
    id: 'viewer', username: 'Grace', platform: 'youtube', text: 'hello', ts: 1,
    target: { kind: 'restream', platform: 'youtube', channelId: 'yt-1', name: 'Channel' },
    followKey: old.followKey,
  };
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const field = () => renderer.root.findByType('textarea').props;
  const update = (...connections: ChatConnection[]) => act(() => api.pushConnections?.(connections));
  const type = (value: string) => act(() => field().onChange({ target: { value } }));
  const enter = () => act(() => field().onKeyDown({ key: 'Enter', preventDefault: vi.fn() }));
  async function openChat() {
    await act(async () => { renderer = TestRenderer.create(<App />); });
    act(() => api.pushSettings?.({ ...DEFAULT_SETTINGS, followLatest: true }));
    update(old);
    act(() => api.onChat?.(row));
    expect(input().connected).toBe(true);
  }

  const viewer: ChatMessage = { ...row, id: 'new-viewer',
    target: { kind: 'restream', platform: 'youtube', channelId: 'yt-2', name: 'Channel' } };
  const click = (label: string) => act(() => renderer.root.findByProps({ children: label }).props.onClick());
  const receive = (message: ChatMessage) => act(() => api.onChat?.(message));

  it.each(['platform', 'All'])('only follows verified replacements after a %s send before any viewer', async (mode) => {
    await act(async () => { renderer = TestRenderer.create(<App />); });
    act(() => api.pushSettings?.({ ...DEFAULT_SETTINGS, followLatest: true }));
    update(old);
    if (mode === 'platform') act(() => renderer.root.findByProps({ 'aria-label': 'Chat views' })
      .findByProps({ children: 'YouTube' }).props.onClick());
    else act(() => renderer.root.findByProps({ 'aria-label': 'YouTube · Restream · Channel' }).props.onClick());
    type('old'); enter();
    const key = input().editorKey;
    update();
    expect(input().editorKey).toEqual(key);
    update({ ...current, followKey: 'other-account' });
    expect(input().connected).toBe(false);
    update(current);
    expect(input().editorKey).toEqual(key);
    expect(input().target.channelId).toBe('yt-2');
    expect(api.enqueueChatSend.mock.calls[0][0].target).toEqual(row.target);
    type('new'); enter();
    expect(api.enqueueChatSend.mock.calls[1][0].target).toEqual(viewer.target);
  });

  it('sets an old draft aside when a viewer chats on the verified next stream', async () => {
    await openChat();
    type('yesterday');
    update(current);
    receive(viewer);
    expect(input().target).toEqual(viewer.target);
    expect(field().value).toBe('');
    enter();
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
    type('today');
    enter();
    expect(field().value).toBe('');
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(1);
    expect(api.enqueueChatSend.mock.calls[0][0].target).toEqual(viewer.target);
    click('Previous draft');
    expect(field().value).toBe('yesterday');
    expect(input().connected).toBe(false);
    receive({ ...viewer, id: 'another' });
    expect(field().value).toBe('yesterday');
    enter();
    click('Resume');
    expect(input().target).toEqual(viewer.target);
    expect(field().value).toBe('');
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(1);
    click('Previous draft');
    type('');
    expect(renderer.root.findAllByProps({ children: 'Previous draft' })).toHaveLength(0);
  });

  it.each(['reply', 'manual'])('returns to live chat after a %s send without reviving identical old text', async (mode) => {
    await openChat();
    type('yh');
    update(current);
    if (mode === 'reply') act(() => renderer.root.findByType(ChatFeed).props.onReply(viewer));
    else act(() => renderer.root.findByProps({ 'aria-label': 'YouTube · Restream · Channel' }).props.onClick());
    type('yh');
    enter();
    expect(input().connected).toBe(true);
    expect(input().target).toEqual(viewer.target);
    expect(field().value).toBe('');
    enter();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(1);
    click('Previous draft');
    expect(field().value).toBe('yh');
  });

  it('never parks a focused draft or moves text on Resume', async () => {
    await openChat();
    type('keep editing');
    input().inputRef.current = { matches: (selector: string) => selector === ':focus' };
    update(current);
    receive(viewer);
    expect(field().value).toBe('keep editing');
    expect(input().connected).toBe(false);
    input().inputRef.current = null;
    click('Resume');
    expect(field().value).toBe('');
    type('separate');
    expect(renderer.root.findAllByProps({ children: 'Previous draft' })).toHaveLength(0);
    type('');
    click('Previous draft');
    expect(field().value).toBe('keep editing');
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });

  it('keeps multiple old drafts separate across a second rollover and clears them with the session', async () => {
    await openChat();
    type('first');
    update(current);
    receive(viewer);
    type('second');
    update({ ...current, connectionIdentifier: 'yt-3' });
    receive({ ...viewer, id: 'third', target: { kind: 'restream', platform: 'youtube', channelId: 'yt-3' } });
    expect(field().value).toBe('');
    const select = renderer.root.findByProps({ 'aria-label': 'Previous drafts' });
    const first = select.findAllByType('option').find((option) => option.children.includes('yt-1'));
    act(() => select.props.onChange({ target: { value: first?.props.value } }));
    expect(field().value).toBe('first');
    type('');
    click('Previous draft');
    expect(field().value).toBe('second');
    click('Resume');
    act(() => api.onClear?.());
    expect(renderer.root.findAllByProps({ children: 'Previous draft' })).toHaveLength(0);
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });

  it('leaves the lock alone on ambiguous, unrelated and missing identities or a temporary disconnect', async () => {
    await openChat();
    type('keep');
    for (const [index, replacement] of [[{ ...current, followKey: 'other' }], [{ ...current, followKey: undefined }],
      [current, { ...current, connectionIdentifier: 'yt-3' }], [old, current], []].entries()) {
      update(...replacement);
      receive({ ...viewer, id: String(index) });
      expect(input().target).toEqual(row.target);
      expect(field().value).toBe('keep');
    }
    update(old);
    enter();
    expect(api.enqueueChatSend.mock.calls[0][0].target).toEqual(row.target);
  });

  it('recovers before the next viewer message and only sends to the new event on explicit Enter', async () => {
    await openChat();
    update();
    expect(input().connected).toBe(false);
    update({ ...old, status: 'error', reason: 'youtube_livechat_ended' }, { ...current, status: 'connecting' });
    expect(input().connected).toBe(false);
    for (let i = 0; i < 4; i++) {
      update();
      update(current, { ...old, connectionIdentifier: 'other', followKey: 'account-B' });
      expect(input().target.channelId).toBe('yt-2');
      expect(field().disabled).toBe(false);
    }
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
    type('today');
    enter();
    expect(api.enqueueChatSend).toHaveBeenCalledTimes(1);
    expect(api.enqueueChatSend.mock.calls[0][0].target).toEqual({ ...row.target, channelId: 'yt-2' });
  });

  it('requires a unique verified match on the same platform and prefers an exact live route', async () => {
    await openChat();
    update({ ...current, followKey: 'account-B' });
    expect(input().connected).toBe(false);
    update({ ...current, platform: 'x' });
    expect(input().connected).toBe(false);
    update({ ...current, followKey: undefined });
    expect(input().connected).toBe(false);
    update(current, { ...current, connectionIdentifier: 'also-live' });
    expect(input().connected).toBe(false);
    update(current, old);
    expect(input().target.channelId).toBe('yt-1');
    act(() => api.onChat?.({ ...row, id: 'legacy', followKey: undefined }));
    update(current);
    expect(input().connected).toBe(false);
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });

  it('keeps a locked draft editable and respects explicit replies, manual channels and Broadcast', async () => {
    await openChat();
    type('yesterday');
    update(current);
    expect(input().target.channelId).toBe('yt-1');
    expect(field().disabled).toBe(false);
    expect(field().value).toBe('yesterday');
    enter();
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
    type('');
    expect(input().target.channelId).toBe('yt-2');
    act(() => renderer.root.findByType(ChatFeed).props.onReply(row));
    expect(input().target.channelId).toBe('yt-1');
    expect(input().connected).toBe(false);
    act(() => renderer.root.findByProps({ children: 'Cancel reply' }).props.onClick());
    expect(input().target.channelId).toBe('yt-2');
    update(old, current);
    chooseDestination('restream:youtube:yt-1');
    update(current);
    expect(input().connected).toBe(false);
    chooseDestination('broadcast');
    update();
    update(current);
    expect(input().target).toEqual({ kind: 'broadcast' });
    expect(api.enqueueChatSend).not.toHaveBeenCalled();
  });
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

it('keeps Broadcast in All while a platform tab uses only its own destination', async () => {
  await act(async () => { renderer = TestRenderer.create(<App />); });
  const input = () => renderer.root.findByType(ChatInputInline).props;
  const tabs = () => renderer.root.findByProps({ 'aria-label': 'Chat views' }).findAllByType('button');
  act(() => renderer.root.findByProps({ 'aria-label': 'Twitch · Direct · 42' }).props.onClick());
  expect(tabs()[0].props['aria-pressed']).toBe(true);
  expect(input().target).toMatchObject({ kind: 'direct', platform: 'twitch', channelId: '42' });
  chooseDestination('broadcast');
  expect(input().target.kind).toBe('broadcast');
  act(() => tabs()[1].props.onClick());
  expect(input().target).toMatchObject({ kind: 'direct', platform: 'twitch', channelId: '42' });
  act(() => tabs()[0].props.onClick());
  expect(input().target.kind).toBe('broadcast');
  act(() => renderer.root.findByProps({ children: 'Cancel broadcast' }).props.onClick());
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
