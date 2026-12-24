import { parse } from 'node-html-parser';
import { describe, expect, it } from 'vitest';
import { cleanUrl, pickExcerpt, readText } from '../../../src/widget/page.ts';

const read = (html: string) => readText(parse(html) as unknown as Element);
const text = (html: string) =>
  read(html)
    .blocks.map((b) => b.text)
    .join('\n');

describe('readText', () => {
  it('keeps the content and skips the furniture', () => {
    const { blocks, headings } = read(`
      <header><a>Logo</a><nav><a>Home</a></nav></header>
      <h1>Pricing <small>2026</small></h1>
      <p>Pro costs <b>$20</b>
         a month.</p>
      <ul><li>One</li><li>Two</li></ul>
      <div role="navigation">Breadcrumbs</div><aside>Ads</aside>
      <div class="cookie-banner"><p>We use cookies</p></div>
      <script>var secret = 1</script><style>p{}</style>
      <footer>Imprint</footer>`);
    expect(blocks.map((b) => b.text)).toEqual(['Pricing 2026', 'Pro costs $20 a month.', 'One', 'Two']);
    expect(headings).toEqual(['Pricing 2026']);
  });

  it('never reads what the visitor typed or the owner excluded', () => {
    const out = text(`
      <p>Visible</p>
      <form><label>Card number</label><input value="4111 1111 1111 1111"><input type="password" value="hunter2"></form>
      <input value="stray"><textarea>draft letter</textarea><select><option>Mr</option></select>
      <div contenteditable="true">my private note</div>
      <div contenteditable="">another note</div>
      <section data-popbell-ignore><p>Balance: 1234.56</p></section>
      <div hidden>hidden</div><div aria-hidden="true">decoration</div>`);
    expect(out).toBe('Visible');
  });

  it('reads pages wrapped in one big form, as WebForms sites are', () => {
    expect(text('<form><main><h1>Docs</h1><p>Body</p><input value="x"></main></form>')).toBe('Docs\nBody');
  });

  it('applies the visibility check', () => {
    const root = parse('<p id="a">shown</p><p id="b">collapsed</p>') as unknown as Element;
    expect(readText(root, (el) => el.id !== 'b').blocks.map((b) => b.text)).toEqual(['shown']);
  });
});

describe('pickExcerpt', () => {
  const texts = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} ${'x'.repeat(90)}`);

  it('sends short pages whole', () => {
    expect(pickExcerpt(['a', 'b'], 1)).toBe('a\nb');
  });
  it('covers the start of the page and what is on screen', () => {
    const out = pickExcerpt(texts, 120);
    expect(out.length).toBeLessThanOrEqual(4000);
    expect(out).toContain('Paragraph 0 ');
    expect(out).toContain('Paragraph 120 ');
    expect(out).not.toContain('Paragraph 60 ');
  });
  it('stays full-size at the end of the page', () => {
    const out = pickExcerpt(texts, 199);
    expect(out).toContain('Paragraph 199 ');
    expect(out.length).toBeGreaterThan(3900);
  });
});

describe('cleanUrl', () => {
  it('drops fragments and credentials, keeps content parameters and hash routes', () => {
    expect(cleanUrl('https://u:p@a.com/x?id=7&access_token=abc&email=a%40b.c#top')).toBe(
      'https://a.com/x?id=7',
    );
    expect(cleanUrl('https://a.com/#/docs/start')).toBe('https://a.com/#/docs/start');
  });

  const LONG = 'Zk3vQ9xT7bLm2RpW';
  it.each([
    'token=1',
    'access_token=1',
    'accessToken=1',
    'ACCESS_TOKEN=1',
    'csrf-token=1',
    'tokens=1',
    'authtoken=1',
    'user%5Btoken%5D=1',
    'secret=1',
    'clientSecret=1',
    'password=1',
    'newPassword=1',
    'passwd=1',
    'pwd=1',
    'signature=1',
    'X-Amz-Signature=1',
    'api_key=1',
    'apikey=1',
    'apiKey=1',
    'APIKey=1',
    'otp=1',
    'otpCode=1',
    'email=1',
    'e-mail=1',
    'userEmail=1',
    'emailAddress=1',
    'phone=1',
    'phoneNumber=1',
    'phone2=1',
    'mobile=1',
    'user_mobile=1',
    'openid=1',
    'openId=1',
    `code=${LONG}`,
    `auth_code=${LONG}`,
    `authCode=${LONG}`,
    `auth=${LONG}`,
    `oauth=${LONG}`,
    `session=${LONG}`,
    `sessionId=${LONG}`,
    `session_id=${LONG}`,
    `JSESSIONID=${LONG}`,
    `PHPSESSID=${LONG}`,
    `sid=${LONG}`,
    `sig=${LONG}`,
    `key=${LONG}`,
    `state=${LONG}`,
    `ticket=${LONG}`,
  ])('drops a parameter that may be a credential or personal: %s', (param) => {
    expect(cleanUrl(`https://a.com/x?id=7&${param}`)).toBe('https://a.com/x?id=7');
  });

  it.each([
    'author=jane',
    'authors=jane-austen-and-friends',
    'authority=1',
    'code=A100',
    'postcode=10115',
    'country_code=de',
    'session=2026-spring',
    'sessions=12',
    'obsession=coffee',
    'profession=roaster-and-barista',
    'state=ny',
    'key=c-major',
    'automobile=1',
    'mobiles=1',
    'headphones=1',
    'microphone=1',
    'secretary=1',
    'design=1',
    'insider=1',
    'keyword=a-rather-long-search-term',
    'statement=a-rather-long-search-term',
  ])('keeps a parameter that only looks like one: %s', (param) => {
    expect(cleanUrl(`https://a.com/x?${param}`)).toBe(`https://a.com/x?${param}`);
  });
});
