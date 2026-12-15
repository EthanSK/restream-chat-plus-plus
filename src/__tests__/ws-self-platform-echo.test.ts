/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('ws', () => {
  const { EventEmitter } = require('node:events');
  class FakeWS extends EventEmitter {
    static OPEN = 1;
    static instances: FakeWS[] = [];
    readyState = 0;

    constructor(public readonly url: string) {
      super();
      FakeWS.instances.push(this);
    }

    ping(): void {
      this.emit('pong');
    }

    close(): void {
      this.readyState = 3;
    }

    removeAllListeners(): this {
      return super.removeAllListeners();
    }
  }
  return { default: FakeWS };
});

import WSMock from 'ws';
import { ChatClient } from '../main/ws-client';

const WS = WSMock as any;

function sendFrame(frame: unknown): void {
  WS.instances[WS.instances.length - 1].emit(
    'message',
    Buffer.from(JSON.stringify(frame)),
  );
}

function connectClient(): ChatClient {
  const client = new ChatClient();
  client.setToken('token');
  client.start();
  WS.instances[0].readyState = WS.OPEN;
  WS.instances[0].emit('open');
  return client;
}

function connectionInfo({
  connectionIdentifier,
  eventSourceId,
  ownerId,
}: {
  connectionIdentifier: string;
  eventSourceId: number;
  ownerId?: string;
}): unknown {
  return {
    action: 'connection_info',
    payload: {
      connectionIdentifier,
      connectionUuid: `uuid-${eventSourceId}`,
      eventSourceId,
      status: 'connected',
      target: ownerId
        ? { owner: { id: ownerId, displayName: 'REEEthan' } }
        : { owner: { displayName: 'REEEthan' } },
    },
  };
}

function platformEvent({
  connectionIdentifier,
  eventTypeId,
  authorId,
  messageId,
}: {
  connectionIdentifier: string;
  eventTypeId: number;
  authorId: string;
  messageId: string;
}): unknown {
  return {
    action: 'event',
    payload: {
      connectionIdentifier,
      eventTypeId,
      eventPayload: {
        id: messageId,
        author: { id: authorId, displayName: 'REEEthan' },
        text: `message ${messageId}`,
      },
    },
  };
}

describe('ChatClient delayed platform self-echo suppression', () => {
  beforeEach(() => {
    WS.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['X', '5849342-twitter-x', 28, 24, '1473468965313814530'],
    ['YouTube', '5849342-youtube-channel', 13, 5, 'UCGVZSIfJKEzu5Viu2dQ-_mQ'],
    ['Twitch', '5849342-twitch-channel', 2, 4, '906603453'],
  ])(
    'suppresses an ordinary %s event when its stable author id is the connection owner',
    (_platform, connectionIdentifier, eventSourceId, eventTypeId, ownerId) => {
      const client = connectClient();
      const received = vi.fn();
      client.on('message', received);

      sendFrame(connectionInfo({ connectionIdentifier, eventSourceId, ownerId }));
      sendFrame(platformEvent({
        connectionIdentifier,
        eventTypeId,
        authorId: ownerId,
        messageId: `own-${eventSourceId}`,
      }));

      expect(received).not.toHaveBeenCalled();
      client.stop();
    },
  );

  it('keeps a verified YouTube account across events without changing the viewer reply target', () => {
    const client = connectClient();
    const received = vi.fn();
    client.on('message', received);
    // Restream connection_info from the 15 Dec 2026 rollover. IDs, links and names replaced. — GPT-6.3 Astra
    const frame = (id: string, userId = 123, websiteChannelId = 456, owner = 'UC-example') => ({
      action: 'connection_info', payload: {
        userId, eventSourceId: 13, connectionIdentifier: `${userId}-youtube-${id}`, connectionUuid: `uuid-${id}`,
        status: 'connected', reason: null, target: {
          websiteChannelId, owner: { id: owner, displayName: 'Channel', avatar: 'https://example.org/a' },
          event: { id, title: 'Live', url: 'https://example.org/live' },
        },
      },
    });
    sendFrame(frame('previous'));
    sendFrame(platformEvent({ connectionIdentifier: '123-youtube-previous', eventTypeId: 5,
      authorId: 'viewer', messageId: 'm' }));
    const message = received.mock.calls[0][0];
    expect(message.target).toEqual({ kind: 'restream', platform: 'youtube',
      channelId: '123-youtube-previous', name: 'Channel' });
    expect(message.followKey).toBeTruthy();
    const nextKey = (next: ReturnType<typeof frame>) => {
      sendFrame(next);
      return client.getConnections().find((c) => c.connectionIdentifier === next.payload.connectionIdentifier)?.followKey;
    };
    expect(nextKey(frame('current'))).toBe(message.followKey);
    expect(nextKey(frame('current', 321))).not.toBe(message.followKey);
    expect(nextKey(frame('current', 123, 654))).not.toBe(message.followKey);
    expect(nextKey(frame('current', 123, 456, 'UC-other'))).not.toBe(message.followKey);
    expect(nextKey(frame('current', 123, 456, ''))).toBeUndefined();
    expect(nextKey(frame('current', 123, 0))).toBeUndefined();
    expect(nextKey(frame(''))).toBeUndefined();
    client.stop();
  });

  it.each([
    [28, 'twitter', 'owner', 'event'],
    [20, 'facebook', 'page', 'liveVideo'],
  ] as const)('matches %s event changes only on the same owner or page', (eventSourceId, slug, account, event) => {
    const client = connectClient();
    // Restream connection_info, 15 Dec 2026. Only identity fields retained, IDs replaced. — GPT-6.3 Astra
    const key = (id: string, accountId: string) => {
      const connectionIdentifier = `123-${slug}-${id}`;
      sendFrame({ action: 'connection_info', payload: {
        userId: 123, eventSourceId, connectionIdentifier, connectionUuid: `uuid-${id}`, status: 'connected',
        target: { websiteChannelId: 456, [account]: { id: accountId }, [event]: { id } },
      } });
      return client.getConnections().find((c) => c.connectionIdentifier === connectionIdentifier)?.followKey;
    };
    const previous = key('first', '123');
    expect(previous).toBeTruthy();
    expect(key('second', '123')).toBe(previous);
    expect(key('second', '987')).not.toBe(previous);
    client.stop();
  });

  it('still forwards another viewer with the same display name', () => {
    const client = connectClient();
    const received = vi.fn();
    client.on('message', received);
    const connectionIdentifier = '5849342-twitter-x';

    sendFrame(connectionInfo({
      connectionIdentifier,
      eventSourceId: 28,
      ownerId: '1473468965313814530',
    }));
    sendFrame(platformEvent({
      connectionIdentifier,
      eventTypeId: 24,
      authorId: 'different-account-id',
      messageId: 'viewer-1',
    }));

    expect(received).toHaveBeenCalledOnce();
    expect(received).toHaveBeenCalledWith(expect.objectContaining({
      id: 'viewer-1',
      target: { kind: 'restream', platform: 'x', channelId: connectionIdentifier, name: 'REEEthan' },
    }));
    client.stop();
  });

  it('does not guess self identity when Restream omits the owner id', () => {
    const client = connectClient();
    const received = vi.fn();
    client.on('message', received);
    const connectionIdentifier = '5849342-twitter-x';

    sendFrame(connectionInfo({ connectionIdentifier, eventSourceId: 28 }));
    sendFrame(platformEvent({
      connectionIdentifier,
      eventTypeId: 24,
      authorId: '1473468965313814530',
      messageId: 'unverified-1',
    }));

    expect(received).toHaveBeenCalledOnce();
    client.stop();
  });
});
