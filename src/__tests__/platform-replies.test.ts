import { expect, it, vi } from 'vitest';
import { createChatSendQueue } from '../main/chat-send-queue';
import { createChatSendFanout } from '../main/chat-send-fanout';
import { sendChatText } from '../main/chat-send';
import { normalizeTwitchNotification, sendTwitchChatMessage } from '../main/twitch-chat-source';
import { normalizeKickRelayMessage, sendKickChatMessage } from '../main/kick-chat-source';
import { isChatTarget } from '../shared/chat-target';
import type { ChatConnection, ChatSendEnqueuePayload, DirectChatConnection } from '../shared/types';

const restream = (id: string): ChatConnection => ({
  connectionIdentifier: id, connectionUuid: id, eventSourceId: 13,
  platform: 'youtube', status: 'connected', updatedAt: 0,
});
const target = { kind: 'restream', platform: 'youtube', channelId: 'a',
  replyTo: { username: 'Ada', messageId: 'original' } } as const;
const item: ChatSendEnqueuePayload = { clientId: 'reply', text: '@Ada hello', target };
const direct: DirectChatConnection = { provider: 'twitch', accountId: '42', status: 'connected' };

it('rejects missing, incomplete and mixed broadcast targets', () => {
  for (const value of [undefined, null, {}, { ...target, kind: 'broadcast' },
    { ...target, kind: 'direct' }, { ...target, channelId: '' }, { ...target, replyTo: {} }]) {
    expect(isChatTarget(value)).toBe(false);
  }
  expect(isChatTarget({ kind: 'broadcast' })).toBe(true);
});

it('never widens on automatic reconnect, lost channels, changed views or manual retries', async () => {
  let connections = [restream('a'), restream('b')];
  const sendRestream = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  const sendDirect = vi.fn();
  const fanout = createChatSendFanout({
    getRestreamConnections: () => connections, getDirectConnections: () => [direct], sendRestream, sendDirect,
  });
  const emitStatus = vi.fn();
  const queue = createChatSendQueue({
    runSend: fanout.send, emitStatus, maxSendAttempts: 2, minSpacingMs: 0, sleep: async () => undefined,
    reconnectBetweenRetries: async () => {
      connections = [restream('b')];
      return { ok: true };
    },
  });
  queue.enqueue(item);
  await queue.whenIdle();
  expect(emitStatus).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed' }));
  expect(sendRestream).toHaveBeenCalledOnce();
  expect(await fanout.send({ ...item, target: { kind: 'broadcast' } })).toMatchObject({ ok: false });
  connections.push({ ...restream('a'), connectionUuid: 'new-socket' });
  queue.enqueue(item);
  await queue.whenIdle();
  expect(emitStatus).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'sent' }));
  await fanout.send(item);
  expect(sendRestream.mock.calls).toEqual([[item], [item]]);
  expect(sendDirect).not.toHaveBeenCalled();
});

it('keeps direct replies on the original account even if Restream also carries that platform', async () => {
  let accountId = 'changed';
  const sendDirect = vi.fn().mockResolvedValue({ ok: true });
  const sendRestream = vi.fn();
  const fanout = createChatSendFanout({
    getRestreamConnections: () => [{ ...restream('another'), platform: 'twitch' }],
    getDirectConnections: () => [{ ...direct, accountId }], sendRestream, sendDirect,
  });
  const twitch = { ...target, kind: 'direct', platform: 'twitch', channelId: '42' } as const;
  expect((await fanout.send({ ...item, target: twitch })).ok).toBe(false);
  expect(sendDirect).not.toHaveBeenCalled();
  accountId = '42';
  expect((await fanout.send({ ...item, target: twitch })).ok).toBe(true);
  expect(sendDirect).toHaveBeenCalledWith('twitch', item.text, twitch);
  expect(sendRestream).not.toHaveBeenCalled();
});

it('restricts both Restream requests and reports the sole downstream failure only for a targeted send', async () => {
  const bodies: { connectionIdentifiers: string[] }[] = [];
  const fetchImpl: typeof fetch = async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return bodies.length === 1 ? new Response('{}', { status: 404 })
      : Response.json({ failures: [{ error: 'rejected' }] });
  };
  const options = {
    ...item, parentWindow: null, connections: [restream('b'), restream('a')], fetchImpl,
    getSession: () => ({ cookies: { get: async () => [{ name: 'accessXsrfToken', value: 'x' }] } }),
    context: { eventId: 'stale' }, refreshContext: async () => ({ eventId: 'fresh' }),
  };
  expect((await sendChatText(options)).ok).toBe(false);
  expect((await sendChatText({ ...options, connections: [{ ...restream('a'), status: 'error' }] })).ok).toBe(false);
  expect((await sendChatText({ ...options, target: { kind: 'broadcast' } })).ok).toBe(true);
  expect(bodies.map((b) => b.connectionIdentifiers)).toEqual([['a'], ['a'], ['b', 'a']]);
});

it('uses verified Twitch and Kick message IDs for native replies and rejects origin conflicts', async () => {
  const event = { message_id: 'parent', chatter_user_name: 'Ada', message: { text: 'Hi' }, broadcaster_user_id: '42' };
  const kickEvent = JSON.stringify({ kind: 'kick.chat.message', event: {
    message_id: 'kick-parent', broadcaster: { user_id: 42 }, sender: { username: 'Ada' }, content: 'Hi',
  } });
  expect(normalizeTwitchNotification({ event: { ...event, broadcaster_user_id: undefined } }, '42')?.target).toBeUndefined();
  expect(normalizeTwitchNotification({ event }, '43')?.target).toBeUndefined();
  expect(normalizeKickRelayMessage(kickEvent, 43)?.target).toBeUndefined();
  const twitch = normalizeTwitchNotification({ event }, '42');
  const kick = normalizeKickRelayMessage(kickEvent, 42);
  expect(twitch?.target).toEqual({ kind: 'direct', platform: 'twitch', channelId: '42' });
  expect(kick?.target).toEqual({ kind: 'direct', platform: 'kick', channelId: '42' });
  const bodies: unknown[] = [];
  const fetchImpl: typeof fetch = async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ data: bodies.length === 1 ? [{ is_sent: true }] : { is_sent: true } });
  };
  const options = { accessToken: 'fake', text: 'Hello', fetchImpl };
  await sendTwitchChatMessage({ ...options, clientId: 'test', userId: '42', parentId: twitch?.id });
  await sendKickChatMessage({ ...options, broadcasterUserId: 42, parentId: kick?.id });
  expect(bodies).toEqual([
    { broadcaster_id: '42', sender_id: '42', message: 'Hello', reply_parent_message_id: 'parent' },
    { broadcaster_user_id: 42, type: 'user', content: 'Hello', reply_to_message_id: 'kick-parent' },
  ]);
});
