import type {
  ChatConnection,
  ChatSendDestination,
  ChatSendDestinationResult,
  DirectChatConnection,
  DirectTarget,
  DirectChatProvider,
  DirectChatSendResult,
  SendTextResult,
} from '../shared/types';
import { channelKey, connectedChannels, isChatTarget } from '../shared/chat-target';
import type { QueuedSend } from './chat-send-queue';

interface FrozenSend {
  item: QueuedSend;
  targets: ChatSendDestination[];
  successes: Map<ChatSendDestination, ChatSendDestinationResult>;
}

export interface ChatSendFanout {
  send(item: QueuedSend): Promise<SendTextResult>;
}

/** Sends once per intended destination and remembers partial success so retries cannot duplicate it. */
export function createChatSendFanout({
  getRestreamConnections,
  getDirectConnections,
  sendRestream,
  sendDirect,
}: {
  getRestreamConnections: () => ChatConnection[];
  getDirectConnections: () => DirectChatConnection[];
  sendRestream: (item: QueuedSend) => Promise<SendTextResult>;
  sendDirect: (
    provider: DirectChatProvider,
    text: string,
    target?: DirectTarget,
  ) => Promise<DirectChatSendResult>;
}): ChatSendFanout {
  const sends = new Map<string, FrozenSend>();
  const completed = new Map<string, ChatSendDestinationResult[]>(); // Late retry clicks must not repost a confirmed send; keep completion evidence separate so it cannot evict partial-delivery progress.
  const maxRememberedSends = 500;

  return {
    async send(item): Promise<SendTextResult> {
      if (!isChatTarget(item.target)) return { ok: false, reason: 'error', error: 'Choose a channel.' };
      const previousSuccess = completed.get(item.clientId);
      if (previousSuccess) return { ok: true, destinations: previousSuccess };
      let frozen = sends.get(item.clientId);
      if (!frozen) {
        const targets: ChatSendDestination[] = item.target.kind === 'broadcast'
          ? intendedTargets(getRestreamConnections(), getDirectConnections())
          : [item.target.kind === 'restream' ? 'restream' : item.target.platform];
        if (targets.length === 0) {
          return { ok: false, reason: 'no-active-connections' };
        }
        if (sends.size >= maxRememberedSends) {
          const oldest = sends.keys().next().value;
          if (oldest !== undefined) sends.delete(oldest); // Failed messages retain progress for manual retry; cap that evidence so a long session cannot grow forever.
        }
        frozen = { item, targets, successes: new Map() };
        sends.set(item.clientId, frozen);
      }

      const { target } = frozen.item;
      if (item.text !== frozen.item.text || JSON.stringify(target) !== JSON.stringify(item.target)) {
        return { ok: false, reason: 'error', error: 'The message or channel changed. Send a new message.' };
      }
      if (target.kind !== 'broadcast' &&
          !connectedChannels(getRestreamConnections(), getDirectConnections())
            .some((channel) => channelKey(channel) === channelKey(target))) {
        const error = 'The original channel is no longer connected.';
        return {
          ok: false, reason: 'destination-send-failed', error,
          destinations: [{ destination: frozen.targets[0], ok: false, reason: 'no-active-connections', error }],
        };
      }

      const results: ChatSendDestinationResult[] = [];
      for (const destination of frozen.targets) {
        const succeeded = frozen.successes.get(destination);
        if (succeeded) {
          results.push(succeeded);
          continue;
        }
        const result =
          destination === 'restream'
            ? await sendRestream(frozen.item)
            : await sendDirect(destination, item.text, target.kind === 'direct' ? target : undefined);
        const destinationResult: ChatSendDestinationResult = {
          destination,
          ok: result.ok,
          status: result.status,
          error: result.error,
          errorCode: 'errorCode' in result ? result.errorCode : undefined,
          reason: 'reason' in result ? result.reason : undefined,
          messageId:
            'messageId' in result && typeof result.messageId === 'string'
              ? result.messageId
              : undefined,
          authorizationRequired:
            'authorizationRequired' in result &&
            result.authorizationRequired === true,
        };
        results.push(destinationResult);
        if (destinationResult.ok) frozen.successes.set(destination, destinationResult);
      }

      const failed = results.filter((result) => !result.ok);
      if (failed.length === 0) {
        sends.delete(item.clientId);
        if (completed.size >= maxRememberedSends) {
          const oldest = completed.keys().next().value;
          if (oldest !== undefined) completed.delete(oldest);
        }
        completed.set(item.clientId, results); // Restream did repost identical client UUIDs on 15 November; confirmed-success dedupe must happen here rather than relying on its server.
        return { ok: true, destinations: results };
      }
      const sent = results.filter((result) => result.ok);
      const authorizationRequired = failed.some(
        (result) => result.authorizationRequired,
      );
      return {
        ok: false,
        reason: authorizationRequired
          ? 'provider-authorization-required'
          : 'destination-send-failed',
        status: failed.find((result) => result.status)?.status,
        error: deliveryFailureText(sent, failed, authorizationRequired),
        destinations: results,
      };
    },
  };
}

export function intendedTargets(
  restreamConnections: ChatConnection[],
  directConnections: DirectChatConnection[],
): ChatSendDestination[] {
  const restreamPlatforms = new Set(
    restreamConnections
      .filter((connection) => connection.status === 'connected')
      .map((connection) => connection.platform),
  );
  const targets: ChatSendDestination[] = [];
  if (restreamPlatforms.size > 0) targets.push('restream');
  for (const provider of ['twitch', 'kick'] as const) {
    if (restreamPlatforms.has(provider)) continue;
    if (
      directConnections.some(
        (connection) =>
          connection.provider === provider && connection.status === 'connected',
      )
    ) {
      targets.push(provider);
    }
  }
  return targets;
}

function deliveryFailureText(
  sent: ChatSendDestinationResult[],
  failed: ChatSendDestinationResult[],
  authorizationRequired: boolean,
): string {
  const sentText =
    sent.length > 0
      ? `Sent to ${sent.map((result) => label(result.destination)).join(', ')}. `
      : '';
  const failedText = failed
    .map(
      (result) =>
        `${label(result.destination)} failed${result.error ? `: ${result.error}` : ''}`,
    )
    .join('; ');
  const reconnectText = authorizationRequired
    ? ' Reconnect the failed platform to approve sending.'
    : '';
  return `${sentText}${failedText}.${reconnectText}`;
}

function label(destination: ChatSendDestination): string {
  switch (destination) {
    case 'restream':
      return 'Restream';
    case 'twitch':
      return 'Twitch';
    case 'kick':
      return 'Kick';
  }
}
