import type {
  AskRequest,
  BootResponse,
  Lang,
  PageContext,
  PowChallenge,
  SessionResponse,
  StreamEvent,
  Suggestion,
  SuggestResponse,
} from '../../shared/api.ts';
import { createClient, RequestError as WidgetError } from '../../widget/client.ts';
import { solve } from '../../widget/pow.ts';
import { RequestError } from './api.ts';

/** Asks questions through the public API, exactly as a visitor's browser does. Nothing is kept after a reload. */
export class Visitor {
  private token: string | null = null;
  private challenge: PowChallenge | null = null;
  private readonly client = createClient('');

  constructor(
    private readonly siteId: string,
    private readonly lang: Lang,
  ) {}

  async boot(page: PageContext): Promise<Suggestion[]> {
    const res = await this.call(() =>
      this.client.post<BootResponse>('boot', { site: this.siteId, page, lang: this.lang }),
    );
    this.challenge = res.challenge ?? null;
    return res.suggestions;
  }

  async suggest(page: PageContext): Promise<Suggestion[]> {
    const res = await this.call(() =>
      this.client.post<SuggestResponse>('suggest', { site: this.siteId, page, lang: this.lang }),
    );
    return res.suggestions;
  }

  async *ask(text: string, page: PageContext, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const token = await this.session(page);
    const request: AskRequest = {
      token,
      text,
      clientId: newId(),
      page,
      lang: this.lang,
    };
    try {
      yield* this.client.stream('ask', request, signal);
    } catch (error) {
      if (!(error instanceof WidgetError)) throw error;
      if (error.code !== 'challenge_required' || !error.challenge) throw translate(error);
      const pow = await solve(error.challenge);
      yield* this.client.stream('ask', { ...request, pow }, signal);
    }
  }

  async stop(messageId: string): Promise<void> {
    if (this.token) await this.client.post('stop', { token: this.token, messageId }).catch(() => {});
  }

  private async session(page: PageContext): Promise<string> {
    if (this.token) return this.token;
    const open = async (challenge: PowChallenge | null) =>
      this.client.post<SessionResponse>('session', {
        site: this.siteId,
        page,
        lang: this.lang,
        pow: challenge ? await solve(challenge) : undefined,
      });
    const { token } = await this.call(async () => {
      try {
        return await open(this.challenge);
      } catch (error) {
        // The challenge from boot expires while the owner is still reading the page.
        if (error instanceof WidgetError && error.challenge) return open(error.challenge);
        throw error;
      }
    });
    this.token = token;
    return token;
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw error instanceof WidgetError ? translate(error) : error;
    }
  }
}

const translate = (e: WidgetError) => new RequestError(e.code, e.message, 0, e.retryAfter);

/** crypto.randomUUID is missing on plain http. */
export function newId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const hex = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}
