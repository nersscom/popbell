import type { FindingId, FindingValues } from '../../lib/deployment.ts';

export interface FindingText {
  title: string;
  /** What visitors notice. */
  effect?: string;
  fix?: string;
  /** To copy: a command, a line for .env or for nginx. */
  code?: string;
}
type Findings = Record<FindingId, (v: FindingValues) => FindingText>;

const size = (mb: number) => (mb >= 10_240 ? `${Math.floor(mb / 1024)} GB` : `${mb} MB`);
const FORWARDED_FOR = 'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;';
const HOST_AND_PROTOCOL = 'proxy_set_header Host $host;\nproxy_set_header X-Forwarded-Proto $scheme;';

const findingsZh: Findings = {
  https: () => ({ title: '访客的连接是加密的' }),
  publicUrl: (v) => ({ title: `对外地址是 ${v.address}` }),
  proxy: () => ({ title: '每位访客单独限流' }),
  stream: () => ({ title: '回答能逐字到达' }),
  disk: (v) => ({ title: `磁盘还有 ${size(v.freeMb)}` }),

  noHttps: (v) => ({
    title: '访客的连接没有加密',
    effect:
      '你的网站是 HTTPS 时，浏览器会拦下从这里加载的脚本，助手不会出现。后台密码和对话在途中也可能被别人看到。',
    fix: '服务器的 80 和 443 端口空着的话，运行这条命令，会自动申请证书。已经有 nginx 等反向代理时，在那里给域名配好证书，再把 .env 里的 POPBELL_PUBLIC_URL 改成 https:// 开头的地址。',
    code: `./start.sh ${v.domain || '你的域名'}`,
  }),
  localOnly: (v) => ({
    title: `${v.address} 只能在这台机器或内网打开`,
    effect: '别处的访客连不上它，看不到助手。自己试用不受影响。',
    fix: '正式使用时，准备一个域名，解析到这台服务器的公网地址，然后运行这条命令。',
    code: './start.sh 你的域名',
  }),
  publicUrlMissing: (v) => ({
    title: '还没有设置对外地址',
    effect: '嵌入代码和邀请链接只能用你此刻打开后台的地址，换个地址打开就会变。通知里也没有打开对话的链接。',
    fix: '在 .env 里加上这一行。',
    code: `POPBELL_PUBLIC_URL=${v.used}`,
  }),
  publicUrlDiffers: (v) => ({
    title: '你打开的地址，和设置的对外地址不一样',
    effect: `嵌入代码、邀请链接和通知用的都是 ${v.address}，访客打不开它的话，助手就不会出现。从 ${v.used} 打开后台时，试问用不了，反向代理也没法检查。`,
    fix: `如果 ${v.address} 是对的，从那里打开后台再检查一次。如果不对，把 .env 里的这一行改成下面这样。`,
    code: `POPBELL_PUBLIC_URL=${v.used}`,
  }),
  proxyUntrusted: (v) => ({
    title: '前面有反向代理，但服务器还不知道',
    effect: '在服务器看来，所有访客都来自同一个地址，所以会一起被限流：几个人问得多，其他人也得不到回答。',
    fix: '在 .env 里写明前面有几层代理。',
    code: `POPBELL_TRUST_PROXY=${v.entries}`,
  }),
  proxySilent: () => ({
    title: '反向代理没有转告访客的地址',
    effect: '在服务器看来，所有访客都来自同一个地址，所以会一起被限流：几个人问得多，其他人也得不到回答。',
    fix: '在 nginx 的 location 里加上这一行，重新加载 nginx，再把 .env 里的 POPBELL_TRUST_PROXY 设为代理的层数，通常是 1。前面其实没有代理的话，把它设为 0。',
    code: FORWARDED_FOR,
  }),
  proxyCount: (v) => ({
    title: `这次经过了 ${v.entries} 层代理，而 POPBELL_TRUST_PROXY 是 ${v.trusted}`,
    effect:
      v.entries > v.trusted
        ? '服务器把中间一层代理的地址当成了访客的地址，所以许多访客会一起被限流。'
        : '访客可以编造自己的地址，绕过限流。',
    fix: '访客也都经过这几层的话，把 .env 里的这一行改成下面这样。',
    code: `POPBELL_TRUST_PROXY=${v.entries}`,
  }),
  proxyHeaders: () => ({
    title: '反向代理没有转告你打开的地址',
    effect: '后台的登录状态没有限定只走加密连接。没有设置对外地址时，嵌入代码和邀请链接也会是错的。',
    fix: '在 nginx 的 location 里加上这两行，重新加载 nginx。',
    code: HOST_AND_PROTOCOL,
  }),
  sharedAddress: () => ({
    title: '服务器看到的是一个内网地址',
    effect: '访客也都这样的话，会一起被限流。你和服务器在同一个内网时，这是正常的。',
    fix: '用手机的移动网络打开后台，再检查一次。结果不变的话，是最外面那层代理没有转告访客的地址：在它的 location 里加上这一行，重新加载。',
    code: FORWARDED_FOR,
  }),
  streamBuffered: () => ({
    title: '回答被反向代理攒着，写完才一次出现',
    effect: '访客要对着空白等到整段写完。和客服对话时，双方的消息也到不了对方那里。',
    fix: '在 nginx 的 location 里加上这一行，重新加载 nginx。前面还有 CDN 的话，关掉它对这个域名的缓存。',
    code: 'proxy_buffering off;',
  }),
  streamFailed: () => ({
    title: '没能测出回答是不是逐字到达',
    effect: '测试的连接中途断开了，访客的回答可能也会中断。',
    fix: '再检查一次。还是这样的话，把 nginx 的 location 里的读取超时设得长一些，重新加载 nginx。',
    code: 'proxy_read_timeout 120s;',
  }),
  diskLow: (v) => ({
    title: `磁盘只剩 ${size(v.freeMb)}`,
    effect: '写满以后，新的对话和留言都存不下来，助手也就不能回答了。',
    fix: '清理或扩大数据目录所在的磁盘。用 Docker 运行的话，这条命令会删掉没有用到的旧镜像。',
    code: 'docker image prune',
  }),
  dataReadOnly: () => ({
    title: '数据目录不能写入',
    effect: '对话、留言和设置都保存不了。',
    fix: '让运行服务的用户能写入数据目录（POPBELL_DATA_DIR），并确认磁盘没有变成只读。',
  }),
};

/** Texts of one part of the console. Both languages have the same shape. */
export const deploymentZh = {
  title: '部署检查',
  intro: '从你的浏览器到服务器走一遍，看访客会不会遇到问题。',
  run: '重新检查',
  running: '正在检查…',
  allGood: '没有发现问题。',
  apply: '改过 .env 以后，在服务器上重新运行 ./start.sh 才会生效。不是用它启动的，就重启服务。',
  findings: findingsZh,
};

const findingsEn: Findings = {
  https: () => ({ title: 'Visitors have an encrypted connection' }),
  publicUrl: (v) => ({ title: `The public address is ${v.address}` }),
  proxy: () => ({ title: 'Rate limits count each visitor separately' }),
  stream: () => ({ title: 'Answers arrive word by word' }),
  disk: (v) => ({ title: `${size(v.freeMb)} of disk space left` }),

  noHttps: (v) => ({
    title: 'Visitors have no encrypted connection',
    effect:
      'If your website uses HTTPS, browsers block a script that comes from here, and the assistant does not appear. Anyone on the network in between can also read your password and the conversations.',
    fix: 'If ports 80 and 443 of the server are free, this command gets a certificate by itself. If you have nginx or another reverse proxy, add a certificate for the domain there, then change POPBELL_PUBLIC_URL in .env to the address with https://.',
    code: `./start.sh ${v.domain || 'your.domain'}`,
  }),
  localOnly: (v) => ({
    title: `${v.address} opens only on this machine or in its network`,
    effect: 'Visitors from elsewhere cannot reach it and do not see the assistant. Trying it yourself works.',
    fix: 'For real use, point a domain to the public address of this server and run this command.',
    code: './start.sh your.domain',
  }),
  publicUrlMissing: (v) => ({
    title: 'The public address is not set',
    effect:
      'The embed code and invitations use whatever address you have opened the console with, and change with it. Notifications come without a link to the conversation.',
    fix: 'Add this line to .env.',
    code: `POPBELL_PUBLIC_URL=${v.used}`,
  }),
  publicUrlDiffers: (v) => ({
    title: 'You have opened another address than the public one',
    effect: `The embed code, invitations and notifications use ${v.address}. If visitors cannot open that, the assistant does not appear. From ${v.used} you cannot try questions in the console, and the reverse proxy could not be checked.`,
    fix: `If ${v.address} is right, open the console there and check again. If not, change the line in .env to this.`,
    code: `POPBELL_PUBLIC_URL=${v.used}`,
  }),
  proxyUntrusted: (v) => ({
    title: 'There is a reverse proxy that the server does not know about',
    effect:
      'To the server, all visitors come from one address, so they share one rate limit: when a few ask a lot, the others get no answers.',
    fix: 'Say in .env how many proxies there are.',
    code: `POPBELL_TRUST_PROXY=${v.entries}`,
  }),
  proxySilent: () => ({
    title: 'The reverse proxy does not pass on the address of the visitor',
    effect:
      'To the server, all visitors come from one address, so they share one rate limit: when a few ask a lot, the others get no answers.',
    fix: 'Add this line to the location in nginx and reload it. Then set POPBELL_TRUST_PROXY in .env to the number of proxies, usually 1. If there is no proxy at all, set it to 0.',
    code: FORWARDED_FOR,
  }),
  proxyCount: (v) => ({
    title: `This request passed ${v.entries} ${v.entries === 1 ? 'proxy' : 'proxies'}, but POPBELL_TRUST_PROXY is ${v.trusted}`,
    effect:
      v.entries > v.trusted
        ? 'The server takes the address of a proxy for that of the visitor, so many visitors share one rate limit.'
        : 'Visitors can make up their address and get around the rate limits.',
    fix: 'If visitors come the same way, change the line in .env to this.',
    code: `POPBELL_TRUST_PROXY=${v.entries}`,
  }),
  proxyHeaders: () => ({
    title: 'The reverse proxy does not pass on the address you have opened',
    effect:
      'Your sign-in to the console is not limited to encrypted connections. Without a public address, the embed code and invitations are wrong too.',
    fix: 'Add these two lines to the location in nginx and reload it.',
    code: HOST_AND_PROTOCOL,
  }),
  sharedAddress: () => ({
    title: 'The server sees an address from a private network',
    effect:
      'If it is the same for visitors, they all share one rate limit. If you are in the same network as the server, this is normal.',
    fix: 'Open the console over the mobile network of a phone and check again. If nothing changes, the outermost proxy does not pass on the address: add this line to its location and reload it.',
    code: FORWARDED_FOR,
  }),
  streamBuffered: () => ({
    title: 'The reverse proxy holds answers back until they are complete',
    effect:
      'Visitors look at an empty space until the whole answer is written. In live support, neither side gets the messages of the other.',
    fix: 'Add this line to the location in nginx and reload it. If there is a CDN in front, turn off its cache for this domain.',
    code: 'proxy_buffering off;',
  }),
  streamFailed: () => ({
    title: 'Could not tell whether answers arrive word by word',
    effect: 'The connection of the test broke off, so answers to visitors may break off too.',
    fix: 'Check again. If it stays like this, allow a longer pause in the location in nginx and reload it.',
    code: 'proxy_read_timeout 120s;',
  }),
  diskLow: (v) => ({
    title: `Only ${size(v.freeMb)} of disk space left`,
    effect:
      'Once the disk is full, new conversations and messages cannot be saved, and the assistant stops answering.',
    fix: 'Free space on the disk with the data directory, or enlarge it. With Docker, this command deletes old images that are not in use.',
    code: 'docker image prune',
  }),
  dataReadOnly: () => ({
    title: 'The data directory cannot be written to',
    effect: 'Conversations, messages and settings are not saved.',
    fix: 'Give the user who runs the server write access to the data directory (POPBELL_DATA_DIR), and make sure that the disk has not become read-only.',
  }),
};

export const deploymentEn: typeof deploymentZh = {
  title: 'Deployment check',
  intro: 'Tests the route from your browser to the server for problems that visitors would run into.',
  run: 'Check again',
  running: 'Checking…',
  allGood: 'Nothing to fix.',
  apply:
    'A change in .env takes effect when you run ./start.sh on the server again. If you did not start it that way, restart the service.',
  findings: findingsEn,
};
