import { PLATFORM_LABELS, type ChatChannel, type ChatConnection, type ChatTarget, type DirectChatConnection } from './types';

export function restreamChannel(connection: ChatConnection): ChatChannel | undefined {
  const { platform, connectionIdentifier: channelId, channelName: name } = connection;
  if (!channelId || platform === 'unknown' || platform === 'tiktok') return;
  return { kind: 'restream', platform, channelId, name };
}

export function connectedChannels(restream: ChatConnection[], direct: DirectChatConnection[]): ChatChannel[] {
  const channels: ChatChannel[] = [];
  for (const connection of restream) {
    const channel = restreamChannel(connection);
    if (channel && connection.status === 'connected') channels.push(channel);
  }
  for (const { status, provider, accountId, accountName } of direct) {
    if (status === 'connected' && accountId) {
      channels.push({ kind: 'direct', platform: provider, channelId: accountId, name: accountName });
    }
  }
  return channels;
}

export function channelKey(channel: ChatChannel): string {
  return `${channel.kind}:${channel.platform}:${channel.channelId}`;
}

export function channelLabel(channel: ChatChannel): string {
  const name = channel.name || channel.channelId;
  const route = channel.kind === 'direct' ? 'Direct' : 'Restream';
  return `${PLATFORM_LABELS[channel.platform]} · ${route} · ${name}`;
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Only an explicit broadcast can reach the combined send path. — GPT-6.3 Astra */
export function isChatTarget(value: unknown): value is ChatTarget {
  if (!value || typeof value !== 'object') return false;
  const target = value as Record<string, unknown>;
  if (target.kind === 'broadcast') return Object.keys(target).length === 1;
  if (!nonempty(target.channelId) || !nonempty(target.platform)) return false;
  if (target.name !== undefined && typeof target.name !== 'string') return false;
  if (target.replyTo !== undefined) {
    const reply = target.replyTo as Record<string, unknown>;
    if (!reply || !nonempty(reply.username) || !nonempty(reply.messageId)) return false;
  }
  if (target.kind === 'direct') return target.platform === 'twitch' || target.platform === 'kick';
  return target.kind === 'restream' && Object.hasOwn(PLATFORM_LABELS, target.platform) &&
    target.platform !== 'unknown' && target.platform !== 'tiktok';
}

export function offlineReason(connection?: ChatConnection) {
  if (connection?.platform === 'tiktok') return 'Read only';
  if (connection?.reason === 'event_not_started') return 'Event hasn’t started';
  if (connection?.reason === 'youtube_livechat_ended') return 'YouTube live chat ended';
  if (connection?.reason === 'twitter_broadcast_not_running') return 'X broadcast isn’t running';
  return connection?.reason || (connection?.status === 'connecting' ? 'Connecting…' : 'Disconnected');
}
