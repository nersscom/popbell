import type { Lang } from '../../shared/api.ts';

/** Text the server itself says to visitors. */
export const PHRASES = {
  zh: {
    greeting: '你好，想了解什么，直接问我就行。',
    thanks: '不客气，还有问题随时问我。',
    who: (site: string) => `我是${site}的问答助手，根据本站内容回答问题，并注明出处。`,
    noAnswer: '本站现有内容里没有找到答案。可以换个说法，或者问得更具体一些。',
    offTopic: (site: string) => `这个我帮不上忙，我只回答和${site}有关的问题。`,
    onThisPage: '本页内容',
    summarise: '这一页主要讲了什么？',
    about: (topic: string) => `介绍一下“${topic}”`,
    starters: ['这个网站提供什么？', '怎么联系你们？'],
    interrupted: '回答中断了，请重试。',
    /** No answer for someone who may want to buy. The contact field is right below. */
    noAnswerForBuyer: '本站内容里没写这一点。留下联系方式，我们来答复你。',
    unavailable: '这个问题我现在答不了，请晚一点再问一次。',
    unavailableForBuyer: '这个问题我现在答不了。留下联系方式，我们来答复你。',
    confirmContact: '想让我们联系你的话，请核对下面的联系方式，然后点“发送”。',
    personOnline: '好的，客服现在在线，可以直接和真人对话。',
    personAway: '现在没有客服在线。你可以先留言，我们看到后会联系你。',
    /** Stands for a member of staff without a name. */
    staff: '客服',
  },
  en: {
    greeting: 'Hi, ask me anything about this site.',
    thanks: "You're welcome. Ask me anytime.",
    who: (site: string) =>
      `I'm the assistant for ${site}. I answer from this site's content and cite my sources.`,
    noAnswer: "I couldn't find this in the site's content. Try other words or a more specific question.",
    offTopic: (site: string) => `I can't help with that. I only answer questions about ${site}.`,
    onThisPage: 'On this page',
    summarise: 'What is this page about?',
    about: (topic: string) => `Tell me about “${topic}”`,
    starters: ['What does this site offer?', 'How can I contact you?'],
    interrupted: 'The answer was interrupted. Please try again.',
    noAnswerForBuyer:
      "This site doesn't say. Leave your email or phone number and we'll get back to you with an answer.",
    unavailable: "I can't answer this right now. Please ask again later.",
    unavailableForBuyer:
      "I can't answer this right now. Leave your email or phone number and we'll get back to you.",
    confirmContact: 'If you would like us to get in touch, check your details below and press “Send”.',
    personOnline: 'Of course. Someone from our team is online, and you can talk to them right here.',
    personAway: "Nobody from our team is online right now. Leave a message and we'll get back to you.",
    staff: 'Support',
  },
} satisfies Record<Lang, unknown>;
