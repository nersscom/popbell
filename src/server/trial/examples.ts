/** What the trial console shows about each of the two demo websites. The texts are in en.json and zh.json. */

/** A passage of a demo page. `page` is its file, such as "guide.html". */
export interface Passage {
  page: string;
  heading: string | null;
  quote: string;
}

/** One question of a visitor with the answer of the assistant. */
export interface ExampleTurn {
  question: string;
  answer: string;
  /** The page the visitor was looking at. */
  page: string;
  mode: 'faq' | 'cache' | 'llm';
  answered: boolean;
  sources: Passage[];
}

export interface Examples {
  faqs: {
    question: string;
    variants: string[];
    answer: string;
    topic: string;
    importance: 1 | 2 | 3;
    evidence: Passage[];
  }[];
  /** Questions that Prep leaves to a person. */
  open: {
    question: string;
    topic: string;
    status: 'conflict' | 'missing' | 'unsure';
    asked: number;
    reason: string;
    options: { answer: string; evidence: Passage[] }[];
  }[];
  talks: ExampleTurn[];
  /** Questions of visitors who want to buy. Without a contact they left none. */
  leads: (ExampleTurn & { name: string; contact: string; read: boolean })[];
  messages: { name: string; contact: string; message: string; page: string; read: boolean }[];
  /** What the assistant could not answer. */
  gaps: { question: string; page: string; count: number }[];
  /** Conversations with a person. "staff" lines are by the first one of the team. */
  live: {
    stage: 'waiting' | 'active';
    page: string;
    lines: { by: 'visitor' | 'assistant' | 'staff'; text: string }[];
  }[];
  team: { login: string; name: string; role: 'owner' | 'editor' | 'agent' }[];
}
