import type { AdminLive, ChatMessage, LiveConversation } from '../../../src/shared/api.ts';

let count = 0;

export function message(change: Partial<ChatMessage> = {}): ChatMessage {
  count += 1;
  return {
    id: `msg_${count}`,
    role: 'user',
    text: 'hello',
    status: 'done',
    createdAt: count,
    pageUrl: null,
    pageTitle: null,
    ...change,
  };
}

export const conversation = (change: Partial<LiveConversation> = {}): LiveConversation => ({
  id: 'ses_1',
  siteId: 'site_1',
  siteName: 'Shop',
  stage: 'waiting',
  agentId: null,
  agentName: null,
  since: 0,
  unanswered: 0,
  lastText: '',
  lastAt: 0,
  pageUrl: null,
  pageTitle: null,
  lang: 'zh',
  ...change,
});

export const state = (...conversations: LiveConversation[]): AdminLive => ({
  available: true,
  staff: [],
  conversations,
});
