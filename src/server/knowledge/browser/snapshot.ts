/** What `takeSnapshot` returns. */
export interface Snapshot {
  /** The document as HTML, with the content of open shadow roots in place. Empty unless asked for. */
  html: string;
  /** Characters of text. A Chinese or Japanese one counts three times, because it says as much as three letters. */
  length: number;
  isLoaded: boolean;
  /** The address bar, which scripts can change. */
  location: string;
}

/**
 * Runs inside the page, in a world of its own that the page's scripts cannot touch. It is sent as source text, so it
 * must not use anything from outside.
 */
export function takeSnapshot(withHtml: boolean, maxLength: number): Snapshot {
  const ATTRIBUTE =
    /^(id|class|role|href|rel|name|property|content|hidden|style|lang|charset|open|type|aria-[a-z]+)$/;
  const NOT_TEXT =
    /^(script|style|template|noscript|iframe|object|textarea|svg|canvas|video|audio|select|datalist|math)$/;
  const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
  const quoted = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const parts: string[] = [];
  let size = 0;
  let length = 0;

  const write = (text: string) => {
    if (withHtml) parts.push(text);
    size += text.length;
  };
  const visitAll = (nodes: ArrayLike<Node>, depth: number) => {
    for (let i = 0; i < nodes.length && size < maxLength; i++) visit(nodes[i]!, depth);
  };
  const visit = (node: Node, depth: number): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue ?? '';
      length += text.trim().replace(/[\u3040-\u9fff\uac00-\ud7af]/g, '   ').length;
      write(quoted(text));
      return;
    }
    if (!(node instanceof Element) || depth > 400) return;
    const tag = node.localName;
    if (tag === 'script' && /ld\+json/i.test(node.getAttribute('type') ?? '')) {
      write(`<script type="application/ld+json">${node.textContent!.replace(/<\//g, '<\\/')}</script>`);
      return;
    }
    if (NOT_TEXT.test(tag)) return;
    // A slot shows what the page put into the element.
    if (tag === 'slot') {
      const assigned = (node as HTMLSlotElement).assignedNodes();
      visitAll(assigned.length > 0 ? assigned : node.childNodes, depth + 1);
      return;
    }
    let open = `<${tag}`;
    for (const { name, value } of node.attributes) {
      if (!ATTRIBUTE.test(name)) continue;
      // Relative links depend on the address bar, which may have changed since the document was loaded.
      const isLink = name === 'href' && node instanceof HTMLAnchorElement;
      open += ` ${name}="${quoted((isLink ? node.href : value).slice(0, 4096))}"`;
    }
    write(`${open}>`);
    if (VOID.test(tag)) return;
    visitAll((node.shadowRoot ?? node).childNodes, depth + 1);
    write(`</${tag}>`);
  };

  if (document.documentElement) visit(document.documentElement, 0);
  return {
    html: parts.join(''),
    length,
    isLoaded: document.readyState === 'complete',
    location: location.href,
  };
}
