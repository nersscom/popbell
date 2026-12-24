import { FILE_PROBLEMS, type FileProblem } from '../../shared/files.ts';
import { t } from '../i18n/index.ts';

/**
 * The server gives its reasons in English, for its log and for programs that use its API. Here the usual ones become
 * sentences that say what to do. tests/unit/admin/reasons.test.ts notices when the server learns a new one.
 */
export interface Reason {
  text: string;
  /** What the other side said word for word. Nobody else can explain that. */
  detail: string;
  /** Nothing answered at the address. */
  noConnection?: boolean;
}

const LOST = /^(?:ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ENETDOWN|EADDRNOTAVAIL)$/;
const BROKEN = /^(?:ECONNRESET|EPIPE|HPE_\w+)$/;
const CERTIFICATE = /CERT|SIGNATURE/;
const NO_HTTPS = /^(?:EPROTO|ERR_SSL_\w+)$/;

/** Why a page could not be read. */
export function pageReason(reason: string): Reason {
  const p = t.value.reasons.pages;
  const text = (): string | undefined => {
    const [, code] = /^Connection failed(?: \((\w+)\))?$/.exec(reason) ?? [];
    if (code) {
      if (LOST.test(code)) return p.unreachable;
      if (code === 'ETIMEDOUT') return p.slow;
      if (BROKEN.test(code)) return p.broken;
      if (CERTIFICATE.test(code)) return p.certificate;
      return NO_HTTPS.test(code) ? p.noHttps : undefined;
    }
    const [, status] = /^HTTP (\d+)$/.exec(reason) ?? [];
    if (status) {
      if (status === '404' || status === '410') return p.missing(status);
      if (status === '401' || status === '403') return p.refused(status);
      if (status === '429') return p.limited;
      return status >= '500' ? p.siteError(status) : p.status(status);
    }
    const [, target] = /^Redirects to (.+)$/.exec(reason) ?? [];
    if (target) return p.elsewhere(target);
    if (reason.startsWith('Cannot resolve ')) return p.unknownHost;
    if (/^No (?:complete response|answer) within /.test(reason)) return p.slow;
    if (reason.startsWith('The response is larger than ')) return p.tooLarge;
    if (reason.endsWith(' is not a public address')) return p.notPublic;
    if (/^Port \d+ is not allowed$/.test(reason)) return p.port;
    // A linked file says why with the same words as an uploaded one.
    for (const problem of Object.keys(FILE_PROBLEMS) as FileProblem[])
      if (FILE_PROBLEMS[problem] === reason) return t.value.files.problems[problem];
    const rest: Record<string, string> = {
      'Connection failed': p.unreachable,
      'The connection closed without a response': p.broken,
      'Too many redirects': p.redirects,
      'The page keeps moving to other addresses': p.redirects,
      'robots.txt does not allow it': p.robots,
      'Marked noindex': p.noindex,
      'Not an HTML page': p.notText,
      'No readable text, maybe the page needs JavaScript': p.noText,
      'No readable text, not even in a browser': p.noTextAtAll,
      'Could not be stored': p.notStored,
    };
    return Object.hasOwn(rest, reason) ? rest[reason] : undefined;
  };
  return { text: text() ?? reason, detail: '' };
}

/** Why a model did not answer, or a run of Prep stopped. */
export function modelReason(reason: string): Reason {
  const { model: m, prep: p } = t.value.reasons;
  const known: Record<string, string> = {
    'The model service rejected the API key': m.key,
    'The model account has no credit left': m.credit,
    'The model or the endpoint was not found': m.notFound,
    'The model service is rate limiting requests': m.limited,
    'The model service is unavailable': m.down,
    'The model endpoint redirects; use its final address': m.redirects,
    'The model service rejected the request': m.refused,
    'The model service could not be reached': m.unreachable,
    'The model service closed the connection': m.closed,
    'The model service took too long to answer': m.slow,
    'The model service ended the answer early': m.early,
    'The model service reported an error': m.error,
    'The model service sent an unreadable response': m.unreadable,
    'The model service did not stream its answer': m.unreadable,
    'The embedding service returned an incomplete result': m.unreadable,
    'The model returned an empty answer': m.empty,
    'No model is configured': m.none,
    'No text could be read from the website. Check its address or add documents.': p.noText,
    'It stopped because of an internal error': p.internal,
  };
  // The server puts the words of the model service in brackets behind its own.
  const [, said, detail = ''] = /^(.*?)(?: \((.*)\))?$/s.exec(reason) ?? [];
  const text = said && Object.hasOwn(known, said) ? known[said] : undefined;
  return text ? { text, detail, noConnection: text === m.unreachable } : { text: reason, detail: '' };
}
