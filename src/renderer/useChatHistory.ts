import { useEffect, useRef, useState } from 'react';
import { MAX_CHAT_MESSAGES, type ChatMessage } from '../shared/types';
import { rcpp } from './api';

export type ChatHistoryStatus = 'ready' | 'loading' | 'exhausted' | 'error';

interface HistoryState {
  messages: ChatMessage[];
  status: ChatHistoryStatus;
  nextBefore?: number;
}

const EMPTY_HISTORY: HistoryState = { messages: [], status: 'ready' };

export function useChatHistory() {
  const [history, setHistory] = useState(EMPTY_HISTORY);
  const [cleared, setCleared] = useState(false);
  const requestRef = useRef<symbol | undefined>(undefined);

  function resetHistory(): void {
    requestRef.current = undefined;
    setCleared(true);
    setHistory(EMPTY_HISTORY);
  }

  async function loadOlderMessages(beforeLive?: number): Promise<void> {
    if (requestRef.current || history.status === 'exhausted') return;
    const request = Symbol();
    requestRef.current = request;
    setHistory((previous) => ({ ...previous, status: 'loading' }));
    try {
      const page = await rcpp.loadOlderChatMessages(history.nextBefore ?? beforeLive);
      // Clear Chat can run while the IPC reply is on its way back.
      if (requestRef.current !== request) return;
      setHistory((previous) => ({
        messages: [...page.messages, ...previous.messages],
        nextBefore: page.nextBefore,
        status: page.nextBefore === undefined ? 'exhausted' : 'ready',
      }));
    } catch {
      if (requestRef.current === request) {
        setHistory((previous) => ({ ...previous, status: 'error' }));
      }
    } finally {
      if (requestRef.current === request) requestRef.current = undefined;
    }
  }

  return { history, loadOlderMessages, resetHistory, cleared };
}

/**
 * After a restart Follow latest waited for a new viewer even with a verified
 * destination in local chat. Read just far enough to find the last eligible
 * row, independently of scrolling, notifications and speech.
 * Found and fixed by GPT-6.3 Astra.
 */
export function useStartupViewer(enabled: boolean, findViewer: (rows: ChatMessage[]) => ChatMessage | undefined) {
  const [result, setResult] = useState<{ find: typeof findViewer; viewer: ChatMessage }>();
  useEffect(() => {
    if (!enabled) {
      setResult(undefined);
      return;
    }
    let cancelled = false;
    async function read() {
      let before: number | undefined;
      let remaining = MAX_CHAT_MESSAGES;
      while (remaining > 0) {
        const page = await rcpp.loadOlderChatMessages(before);
        if (cancelled || !page?.messages.length) return;
        const viewer = findViewer(page.messages);
        if (viewer) {
          setResult({ find: findViewer, viewer });
          return;
        }
        if (!page.nextBefore || page.nextBefore >= (before ?? Infinity)) return;
        before = page.nextBefore;
        remaining -= page.messages.length;
      }
    }
    // Missing scrollback must never block typing or the live feed.
    void read().catch(() => undefined);
    return () => { cancelled = true; };
  }, [enabled, findViewer]);
  return enabled && result?.find === findViewer ? result.viewer : undefined;
}
