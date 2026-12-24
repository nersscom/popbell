import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AdminDocument, AdminSite, ChatMessage, StreamEvent, Suggestion } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api, RequestError } from '../lib/api.ts';
import { useDebounced, useLoad } from '../lib/hooks.ts';
import { navigate, sitePath } from '../lib/router.ts';
import { can, lang, refreshSites, tryOpen, tryQuestion } from '../lib/store.ts';
import { Visitor } from '../lib/visitor.ts';
import { AnswerMeta, AnswerText, SourceList } from '../ui/Answer.tsx';
import { Button, IconButton, Notice } from '../ui/basics.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Dialog } from '../ui/overlays.tsx';

type Stage = 'verifying' | 'searching' | 'writing';

/** Applies one stream event to the messages on screen. */
export function applyEvent(messages: ChatMessage[], event: StreamEvent, now = Date.now()): ChatMessage[] {
  if (event.type === 'meta') {
    const answer: ChatMessage = {
      id: event.messageId,
      role: 'assistant',
      text: '',
      status: 'streaming',
      createdAt: now,
      pageUrl: null,
      pageTitle: null,
    };
    return [...messages, event.userMessage, answer];
  }
  const last = messages.at(-1);
  if (last?.role !== 'assistant') return messages;
  const replace = (message: ChatMessage) => [...messages.slice(0, -1), message];
  switch (event.type) {
    case 'snapshot':
    case 'done':
      return replace(event.message);
    case 'sources':
      return replace({ ...last, sources: event.sources });
    case 'delta':
      return replace({ ...last, text: last.text + event.text });
    default:
      return messages;
  }
}

/** A question box that talks to the public API, so the owner sees what visitors will see. */
export function TryPanel({ site, ready = true }: { site: AdminSite; ready?: boolean }) {
  const s = t.value.attempt;
  const [round, setRound] = useState(0);
  // A new round is a new visitor
  const visitor = useMemo(() => new Visitor(site.id, lang.value), [site.id, lang.value, round]);
  const [url, setUrl] = useState(site.baseUrl);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);

  const settledUrl = useDebounced(url, 500);
  const page = { url: URL.canParse(settledUrl) ? settledUrl : site.baseUrl, title: '' };
  const pages = useLoad<AdminDocument[]>(
    async (signal) => (can('knowledge') ? (await api.documents(site.id, { limit: 50 }, signal)).items : []),
    [site.id],
  );
  const booted = useRef<Visitor | null>(null);
  const suggestions = useLoad<Suggestion[]>(async () => {
    if (!ready) return [];
    if (booted.current === visitor) return visitor.suggest(page);
    booted.current = visitor;
    return visitor.boot(page);
  }, [visitor, page.url, ready]);

  useEffect(() => () => abort.current?.abort(), []);
  // Follow the newest text
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [messages, stage]);

  const send = async (question: string) => {
    if (!question.trim() || stage) return;
    setText('');
    setError(null);
    setStage('verifying');
    const control = new AbortController();
    abort.current = control;
    try {
      for await (const event of visitor.ask(question.trim(), page, control.signal)) {
        if (event.type === 'status') setStage(event.stage);
        else if (event.type === 'delta') setStage('writing');
        else if (event.type === 'error') setError(new RequestError(event.code, event.message));
        else if (event.type === 'done' && event.message.answered === false) refreshSites().catch(() => {});
        setMessages((list) => applyEvent(list, event));
      }
    } catch (e) {
      if (!control.signal.aborted) {
        setError(e);
        setText(question);
      }
    } finally {
      if (!control.signal.aborted) setStage(null);
    }
  };

  // Typed in the finder before the trial was opened.
  useEffect(() => {
    if (!ready || !tryQuestion.value) return;
    send(tryQuestion.value);
    tryQuestion.value = '';
  }, [ready]);

  const restart = () => {
    abort.current?.abort();
    setMessages([]);
    setStage(null);
    setError(null);
    setRound((n) => n + 1);
  };

  const openGaps = () => {
    tryOpen.value = false;
    navigate(sitePath(site.id, 'gaps'));
  };

  const last = messages.at(-1);
  const followups = !stage && last?.role === 'assistant' ? (last.followups ?? []) : [];
  const offers = messages.length ? followups : (suggestions.data ?? []).map((item) => item.text);

  return (
    <div class="try">
      <div class="try-page">
        <label>
          <span>{s.page}</span>
          <input
            type="url"
            list="try-pages"
            value={url}
            spellcheck={false}
            onInput={(e) => setUrl(e.currentTarget.value)}
          />
        </label>
        <datalist id="try-pages">
          {(pages.data ?? []).map((d) => d.url && <option key={d.id} value={d.url} label={d.title} />)}
        </datalist>
        {messages.length > 0 && <IconButton icon="refresh" label={s.reset} onClick={restart} />}
      </div>

      <div class="try-log" ref={log} aria-live="polite">
        {!messages.length && !stage && <p class="try-hint">{ready ? s.empty : s.waiting}</p>}
        {messages.map((m) =>
          m.role === 'user' ? (
            <p key={m.id} class="bubble">
              {m.text}
            </p>
          ) : (
            <div key={m.id} class="answer">
              {m.text && (
                <AnswerText text={m.text} sources={m.sources} site={site} live={m.status === 'streaming'} />
              )}
              {m.status !== 'streaming' && (
                <>
                  <SourceList sources={m.sources ?? []} />
                  {m.offerContact && <p class="hint">{t.value.leads.tryNote}</p>}
                  <AnswerMeta message={m}>
                    {m.answered === false && can('knowledge') && (
                      <button type="button" class="link" onClick={openGaps}>
                        {s.addAnswer}
                      </button>
                    )}
                  </AnswerMeta>
                </>
              )}
            </div>
          ),
        )}
        {stage && (stage !== 'writing' || !last?.text) && (
          <p class="try-stage" role="status">
            <span class="dots" aria-hidden="true" />
            {s[stage]}
          </p>
        )}
        {error ? <Notice tone="error">{describeError(error)}</Notice> : null}
        {!stage && offers.length > 0 && (
          <div class="offers">
            {offers.slice(0, 4).map((offer) => (
              <button type="button" key={offer} onClick={() => send(offer)}>
                {offer}
              </button>
            ))}
          </div>
        )}
      </div>

      <form
        class="try-form"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <input
          type="text"
          aria-label={s.placeholder}
          placeholder={s.placeholder}
          value={text}
          maxLength={site.settings.limits.maxQuestionChars}
          disabled={!ready}
          onInput={(e) => setText(e.currentTarget.value)}
        />
        {stage && last?.status === 'streaming' ? (
          <Button icon="stop" onClick={() => visitor.stop(last.id)}>
            {s.stop}
          </Button>
        ) : (
          <button
            type="submit"
            class="send"
            aria-label={s.send}
            disabled={!ready || !text.trim() || stage !== null}
          >
            <Icon name="send" />
          </button>
        )}
      </form>
    </div>
  );
}

export function TryDialog({ site, onClose }: { site: AdminSite; onClose: () => void }) {
  return (
    <Dialog title={t.value.attempt.title} kind="side" onClose={onClose}>
      <p class="dialog-text try-note">{t.value.attempt.note}</p>
      <TryPanel site={site} />
    </Dialog>
  );
}
