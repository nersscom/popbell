/** Code that developers copy from the console. */

/** Tag managers drop attributes they do not know, so the script is made by hand. */
export function tagManagerSnippet(publicUrl: string, siteId: string): string {
  return `<script>
  var popbell = document.createElement('script');
  popbell.src = '${publicUrl}/popbell.js';
  popbell.async = true;
  popbell.setAttribute('data-site', '${siteId}');
  document.head.appendChild(popbell);
</script>`;
}

export function chatPageUrl(publicUrl: string, siteId: string, query?: Record<string, string>): string {
  const params = new URLSearchParams(query).toString();
  return `${publicUrl}/chat/${siteId}${params && `?${params}`}`;
}

export function frameSnippet(publicUrl: string, siteId: string, title: string): string {
  const name = title.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return `<iframe src="${chatPageUrl(publicUrl, siteId)}" title="${name}" allow="clipboard-write" style="width:100%;height:640px;border:0"></iframe>`;
}

/** How the owner's server signs who the visitor is: a JWT, HS256, without any library. */
export const SIGNING = {
  node: `import { createHmac } from 'node:crypto';

const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function identityOf(user) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const text = part({ alg: 'HS256', typ: 'JWT' }) + '.' + part({ sub: user.id, name: user.name, exp });
  const secret = process.env.POPBELL_IDENTITY_SECRET;
  return text + '.' + createHmac('sha256', secret).update(text).digest('base64url');
}`,
  python: `import base64, hashlib, hmac, json, os, time

def part(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

def identity_of(user):
    claims = {"sub": user.id, "name": user.name, "exp": int(time.time()) + 3600}
    text = part(b'{"alg":"HS256","typ":"JWT"}') + "." + part(json.dumps(claims).encode())
    secret = os.environ["POPBELL_IDENTITY_SECRET"].encode()
    return text + "." + part(hmac.new(secret, text.encode(), hashlib.sha256).digest())`,
  php: `function part(string $data): string {
    return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}

function identityOf($user): string {
    $claims = ['sub' => (string) $user->id, 'name' => $user->name, 'exp' => time() + 3600];
    $text = part('{"alg":"HS256","typ":"JWT"}') . '.' . part(json_encode($claims));
    return $text . '.' . part(hash_hmac('sha256', $text, getenv('POPBELL_IDENTITY_SECRET'), true));
}`,
} as const;

export const PASS_IDENTITY = `<script>
  (window.Popbell = window.Popbell || []).push(['identify', '{{ identity }}']);
</script>`;

/** A file of integrations/app, with the address of this site in it. */
export async function appSample(name: string, publicUrl: string, siteId: string, signal?: AbortSignal) {
  const res = await fetch(`/admin/samples/${name}.txt`, { signal });
  if (!res.ok) throw new Error(`${res.status}`);
  return fillIn(await res.text(), publicUrl, siteId);
}

export const fillIn = (sample: string, publicUrl: string, siteId: string) =>
  sample.replaceAll('https://popbell.example.com', publicUrl).replaceAll('site_xxx', siteId);

/** [for app.json, for the page's wxml] */
export function miniProgramSnippets(publicUrl: string, siteId: string): [string, string] {
  return [
    `"usingComponents": {
  "popbell": "/popbell/index"
}`,
    `<popbell server="${publicUrl}" site="${siteId}" page-title="{{title}}" />`,
  ];
}
