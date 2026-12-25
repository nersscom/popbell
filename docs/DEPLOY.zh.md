# 部署指南

[English](DEPLOY.md) | 中文

正式使用需要一台 Linux 服务器和一个域名。一条命令装好服务和证书，再打开它给出的链接设置密码，就能用了。

## 一条命令装好

先准备三样东西：

- 服务器上装好 [Docker](https://docs.docker.com/engine/install/)（Compose 2.24.4 以上），至少 1 GB 内存、2 GB 空闲磁盘。
- 域名的 A 记录指向服务器的公网地址，例如 `popbell.example.com`。
- 云服务商的安全组和服务器的防火墙放行 80 和 443 端口。服务器在中国大陆时，域名要先备案，否则服务商会拦截这两个端口。

然后在服务器上运行：

```sh
git clone https://github.com/nersscom/popbell.git && cd popbell
./start.sh popbell.example.com
```

不想用 git 的话，可以在[发布页](https://github.com/nersscom/popbell/releases)下载压缩包。它已经编译好，装起来更快，要下载的也更少。把 `popbell-<版本>.tar.gz` 和旁边的 `.sha256` 文件都放到服务器上，核对以后再解压，里面是一个名叫 `popbell` 的目录：

```sh
sha256sum -c popbell-*.tar.gz.sha256
tar xzf popbell-*.tar.gz && cd popbell
```

它先检查端口、磁盘、域名和内存。端口被占用或磁盘不够时，它会说清楚怎么办并停下来，这时什么都还没有改动；域名还没指向这台服务器，或者内存偏少，它会提醒你，然后继续。接着构建并启动服务，自动申请证书，以后也会自动续期。最后打印一个链接：打开它，设置管理员密码。这个链接只能用一次。

别的情况换一种写法：

| 情况 | 命令 |
|---|---|
| 服务器上已经有 nginx、宝塔、1Panel 等在管网站 | `./start.sh --behind-proxy https://popbell.example.com`，再按[反向代理](#反向代理)设置转发 |
| 还没有域名，先在自己的电脑上试用 | `./start.sh`，加上 `--demo` 会带一个演示网站 |
| 不想装 Docker | `./start.sh --no-docker`，见[不用 Docker](#不用-docker) |
| 网站要用 JavaScript 才显示内容 | 加上 `--browser`，见[需要 JavaScript 的页面](#需要-javascript-的页面) |
| 本机的 8787 端口被占用 | 加上 `--port 9000` |
| 下载镜像或 npm 包很慢 | 见[下载慢或连不上](#下载慢或连不上) |

选项记在 `.env` 里，以后直接运行 `./start.sh` 就会照原样启动。`.env` 里你自己写的其他设置和注释，它不会动。全部变量的说明在 [.env.example](../.env.example)，改过以后再运行一次 `./start.sh` 才生效。

平时用得到的命令：

```sh
./start.sh status   # 是否在运行，后台地址是什么
./start.sh logs     # 最近的日志，加 -f 持续显示
./start.sh stop     # 停止，数据保留
./start.sh backup   # 备份，不用停机
```

## 接入你的网站

1. 打开启动时给出的链接，设置密码，添加网站（名称和网址）。以后从 `https://popbell.example.com/admin/` 登录。
2. 在“知识库”里读取网站，或上传文件。
3. 在“接入”里复制那一行脚本，放到每个页面的 `</body>` 之前，再点“检查”看装好没有。
4. 网站有 CSP 时，在 `script-src` 和 `connect-src` 里加上 `https://popbell.example.com`。
5. 想让访客和真人对话时，在“接待”页面切换到“接待中”。浏览器只在 HTTPS 地址下弹出通知，否则只有提示音和标签页标题。

注意：

- 默认只读取公网地址的 80 和 443 端口。读取内网或其他端口的网站需要 `POPBELL_ALLOW_PRIVATE_NETWORK=1`，只在你信任所有管理员时打开。
- 只有“允许使用的网站”里的来源能调用助手。
- 演示网站的内容按 `POPBELL_PUBLIC_URL`（未设置时按 `http://localhost:端口`）收录。用别的地址访问演示站时请设置它，否则页面感知不生效。

## 哪里不对，看哪里

| 现象 | 看哪里 |
|---|---|
| 链接打不开，一直等待 | `./start.sh status` 显示正在运行的话，是 80 和 443 端口没有放行：检查安全组、防火墙和备案 |
| 浏览器说证书无效，或者没有安全连接 | `./start.sh logs caddy`。多半是 A 记录没有指向这台服务器，或者 80 端口从外面连不上。改好后它会自己再申请 |
| 打开是 502 | 反向代理连不到服务。`./start.sh status` 看是否在运行，再核对转发的端口。CentOS 一类开着 SELinux 的系统还要允许 nginx 发起连接：`setsebool -P httpd_can_network_connect 1` |
| 网站上看不到助手 | 打开浏览器的开发者工具看控制台。提到 mixed content：助手的地址必须是 HTTPS。提到 Content Security Policy：按[接入你的网站](#接入你的网站)加上地址。提到 origin：把网站加进“允许使用的网站” |
| 回答等很久，然后一次全部出现 | 代理或 CDN 在缓冲：nginx 里加 `proxy_buffering off;`，CDN 关闭对这个域名的缓存 |
| 客服和访客的消息迟到，连接反复断开 | 同上，并且让代理的读取超时长于 15 秒 |
| 访客不多，却常常提示太频繁 | `POPBELL_TRUST_PROXY` 和代理的层数不一致，所有访客被当成了同一个人 |
| 上传文件时报 413 | nginx 里加 `client_max_body_size 11m;` |
| 嵌入代码、邀请链接里的地址不对 | `.env` 里的 `POPBELL_PUBLIC_URL` |
| 说安装令牌不对 | 服务重启后令牌会换新的。再运行一次 `./start.sh`，用新的链接 |
| 构建时提示需要 buildx | 按 [Docker 的说明](https://docs.docker.com/build/install-buildx/)装上 buildx 插件 |
| 服务启动后马上退出 | `./start.sh logs`，最后几行会写明是哪个变量不对 |
| 忘记密码 | 见[忘记密码](#忘记密码) |

## 反向代理

用 `./start.sh 域名` 安装的不用看这一节，它自带的 Caddy 已经设置好了。

由你自己的代理提供 HTTPS 时，把整个域名转发到 `http://127.0.0.1:8787`，并做对三件事：

1. **不缓冲回答。** 回答是一边写一边发出的（SSE）。服务端已经发送 `X-Accel-Buffering: no`，如果代理或 CDN 仍然缓冲，访客要等到写完才看见。与客服的对话也一样，被缓冲时双方都收不到对方的消息。
2. **转告访客的地址，并设置 `POPBELL_TRUST_PROXY`。** 它等于前面代理的层数，`--behind-proxy` 会设成 1。保持 0 时，所有访客看起来是同一个 IP，会一起被限流。设得比实际层数大时，访客可以伪造 IP。[API 密钥](GUIDE.zh.md)的地址限制也靠它：设得不对，拿来比对的就是代理的地址，不是智能体的。
3. **转告访客用的域名和协议**，否则登录后台的 Cookie 不会限定在 HTTPS 下。

不用 `start.sh` 时，还要设置 `POPBELL_PUBLIC_URL`。留空的话，请求里写什么域名，服务器都当成自己的。装在内网时，外面的网页可能借同事的浏览器向助手提问。后台仍然要密码才能进。

### nginx

```nginx
server {
    listen 443 ssl;
    server_name popbell.example.com;
    ssl_certificate     /etc/ssl/popbell.example.com.pem;
    ssl_certificate_key /etc/ssl/popbell.example.com.key;

    # 上传文件上限是 10 MB。
    client_max_body_size 11m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # nginx 会原样转发访客自己写的这个请求头，所以清空它。
        proxy_set_header X-Forwarded-Host "";
        proxy_buffering off;
        proxy_read_timeout 120s;
    }
}
```

### 宝塔、1Panel 等面板

在面板里新建一个网站，绑定 `popbell.example.com` 并申请证书，再给它加一个反向代理，目标地址填 `http://127.0.0.1:8787`，不要开启缓存。保存后打开这个网站的 nginx 配置，对照上面的 `location` 一段，把缺少的行补上，已经有的不要重复写。面板的界面和生成的配置随版本变化，以这几行为准。

代理自己运行在容器里、又没有使用主机网络时，`127.0.0.1` 指的是那个容器，连不到这里。这时让两个容器加入同一个 Docker 网络，目标地址写 `http://popbell:8787`。

### 你自己的 Caddy

```caddy
popbell.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

### 前面还有 CDN

nginx 前面再加一层 CDN 时，把 `POPBELL_TRUST_PROXY` 改成 2，并确认 CDN 会在 `X-Forwarded-For` 里转告访客的地址，也不缓存这个域名。

然后只让 CDN 连接服务器的 80 和 443 端口，在防火墙里设置，或者用 nginx 的 `allow` 和 `deny`。Cloudflare 公布了[它的地址段](https://www.cloudflare.com/ips/)。不这样做的话，知道服务器真实地址的人可以绕过 CDN 直接连过来，自己编一个 `X-Forwarded-For`，所有按 IP 计算的限额就都失效了，包括输错密码的次数限制。

Caddy 默认不相信别人转告的地址，访客会全部变成 CDN 的地址。需要在它的全局选项里用 [`trusted_proxies`](https://caddyserver.com/docs/caddyfile/options#trusted-proxies) 写明 CDN 的地址段。`./start.sh 域名` 自带的 Caddy 没有这项设置，所以有 CDN 时请用 `--behind-proxy` 和你自己的代理。

### 代理在另一台机器上

用 Docker 时，服务只对本机开放端口，所以先在本机放一个代理，或者自己写一个 `docker-compose.override.yml` 改变端口的绑定。不用 Docker 时，设置 `POPBELL_HOST` 为内网地址。两种情况都要用防火墙只放行那台代理：能绕过它的人可以伪造 IP。

## 升级

```sh
./start.sh backup   # 先备份
git pull            # 用压缩包安装的见下文
./start.sh
```

用压缩包安装的，下载新的压缩包，在 `popbell` 的上一级目录里解压，覆盖原来的文件：`tar xzf popbell-<新版本>.tar.gz`。压缩包里没有 `.env`、`data/` 和 `backups/`，所以你的设置、数据和备份都不受影响。

新版本构建好以后才会替换正在运行的服务，中断几秒钟。数据库结构在启动时自动升级，不支持降级；要回退就同时恢复升级前的备份。

## 备份

```sh
./start.sh backup
```

服务照常运行，得到 `backups/<UTC 时间>/`，里面有恢复所需的全部东西：

- `knowledge.db`：所有网站的知识库、对话、线索、留言和账户，是一份一致的副本。
- `secret`：用来签名访客的令牌，以及加密后台保存的 API 密钥。
- `env`：你的 `.env`。

里面有访客的个人数据和你的密钥，请存放到另一台机器上，妥善保管。磁盘至少要能再放下两个数据库外加 100 MB。不要直接复制正在写入的数据库文件。

也可以在后台“账户 › 备份”里下载（仅管理员）。那里得到的只有数据库 `popbell-backup-<时间>.db`，**不含 `secret`**，请另外保存数据目录里的这个文件，它生成后不会变。用 Docker 时，`docker compose cp popbell:/data/secret .` 可以把它复制出来。要用下面的命令恢复，先把两个文件放进同一个文件夹，并把数据库改名为 `knowledge.db`。丢失后仍能恢复数据，但访客会开始新的对话，API 密钥需要重新填写；你自己的服务器如果在给已登录的访客签名，也要换上新的密钥。

### 恢复

恢复会换掉备份之后产生的所有数据。先在 Popbell 所在的目录里停止服务，写明用哪一份备份：

```sh
./start.sh stop
from=backups/20261223T040506Z   # 改成你的备份
```

用 Docker 时，文件从标准输入写进数据卷：

```sh
docker compose run --rm -T --no-deps --entrypoint sh popbell -c \
  'cd /data && rm -f knowledge.db knowledge.db-wal knowledge.db-shm && umask 077 && cat > knowledge.db' \
  < $from/knowledge.db
docker compose run --rm -T --no-deps --entrypoint sh popbell -c 'umask 077 && cat > /data/secret' < $from/secret
```

不用 Docker 时：

```sh
rm -f data/knowledge.db data/knowledge.db-wal data/knowledge.db-shm
install -m 600 $from/knowledge.db data/knowledge.db
install -m 600 $from/secret data/secret
```

最后运行 `./start.sh`，重新启动。

由 systemd 用单独的用户运行时，用 `systemctl` 停止和启动，把 `data/` 换成 `/var/lib/popbell/`，并给两条 `install` 加上 `-o popbell -g popbell`。

旧的 `-wal` 文件一定要删掉，留着会损坏恢复出来的数据库。用备份时的密码登录。设置了 `POPBELL_SECRET` 的话没有 `secret` 文件，它的值在 `env` 里。较早的备份会把当时的 API 密钥也带回来，包括后来撤销的，恢复后请到“API 密钥”页检查一遍。

### 搬到另一台服务器

1. 在旧服务器上先运行 `./start.sh stop`，再运行 `./start.sh backup`（停止以后也能备份），这样备份里不会漏掉数据。
2. 在新服务器上按[一条命令装好](#一条命令装好)下载 Popbell，先不要启动。把那份备份的目录复制到新服务器的 `backups/` 里，再把其中的 `env` 复制为 `.env`。
3. 域名不变的话，把 A 记录改成新服务器的地址。
4. 运行 `./start.sh`，不加选项，它会按旧服务器上的方式安装。新的解析还没有完全生效时，它会说还没拿到证书，之后自己再试。
5. 按[恢复](#恢复)一节放回备份。域名没变的话，网站上什么都不用改。

## 卸载

先从网站上删掉那行代码。以后可能还要用到数据的话，做一份备份，存到别的地方。然后在 Popbell 所在的目录里运行：

```sh
docker compose down --volumes --rmi local   # 数据、证书和镜像都会删掉
```

不用 Docker 的，运行 `./start.sh stop`；交给 systemd 管理的，改用 `systemctl disable --now popbell`，再删掉 `/etc/systemd/system/popbell.service`。数据在 `data/` 里，单独存放的在 `/var/lib/popbell/`。

最后删掉 Popbell 的目录。里面还有 `backups/` 和写着密钥的 `.env`。

## 多人使用

一个人用时只需要密码。要和别人一起用，在“团队”里邀请：选好角色，把生成的链接发给对方，对方自己设置密码。有人加入后，每个人登录时都要填登录名；第一个账户的登录名是 `admin`，可以在“团队”里改。

先把 `POPBELL_PUBLIC_URL` 设为正式地址，否则邀请链接用的是你当时打开后台的地址。

## 忘记密码

- 团队成员：由管理员在“团队”里生成重设密码的链接。
- 第一位管理员，也是唯一能这样恢复的账户：在 `.env` 里写一行 `POPBELL_ADMIN_PASSWORD=`，后面是新密码（至少 10 位），再运行 `./start.sh`。这个账户会恢复为可用的管理员，之前登录过的设备都要重新登录，其他成员不受影响。只要这一行还在，密码就由它决定，不能在后台修改。之后可以删掉这一行，再运行一次 `./start.sh`，新密码仍然有效。由 systemd 运行时，改它读取的那个设置文件，再用 `systemctl restart popbell` 重启。

## 通知到群里

访客留下线索或留言，或者在等待客服时，除了后台页面，还可以通知到群里：在后台“设置 › 通知”里填群机器人的地址。支持企业微信、钉钉、飞书、Lark 和 Slack 的群机器人，其他地址收到的是 [JSON](API.md#webhook)。

- 设置 `POPBELL_PUBLIC_URL`，通知里才会有直接打开后台的链接。
- 钉钉和飞书的机器人要求安全设置时，选“自定义关键词”，填后台里的网站名称：每条通知都包含它。不支持“加签”。选 IP 白名单时，填这台服务器的出口地址。
- 发送失败的原因写在服务日志里。

反向代理的读取超时要长于 15 秒，否则客服和访客的连接会不断重连；[反向代理](#反向代理)里的配置已经满足。

### 每周一的小结

每周一，同一个地址还会收到一份上周的小结：访客问了多少个问题，助手答上了多少，再前一周问了多少；来了几条线索，其中几条还没联系；没答上的问题里，问得最多的是哪一个。

- 统计的是这个周一之前的 7 天，按 UTC 日期算。UTC 周一 01:00（北京时间上午 9 点）起发送，每周最多一次。那时服务没有运行的话，周二结束之前（UTC）会补发，再晚这一周就不发了。没有送到的小结不会重发。
- 一周里既没有人提问，也没有新线索，就不发。
- 用网站设定的界面语言来写。界面语言跟随访客时，用最近多数访客的语言。
- 开关是“设置 › 通知”里的“每周发一份小结”，填了地址才会显示，默认开启。
- 地址保存以后，点“现在发一份看看”，会马上发送最近 7 天的小结，今天也算在内。它会告诉你有没有送到，没送到时写明对方的说明，所以也是测试地址最快的办法。

## 每日上限

在后台“设置”里调整，按 UTC 日期重置：

- **每天 token 额度**：回答访客所花费用的硬上限。每次请求前按提示词加最长回答预留，并发提问不会一起冲过上限；剩余额度不够一次请求时，不再调用大模型。模型服务卡住没有回应时，也按它可能已经推理的时间计入（一次最多约 5000），所以服务商长时间故障会用掉一部分额度。
- **每天备课 token 额度**：与上面分开计算，备课再多也不影响回答访客。用完后备课暂停，第二天自己继续。6 页的演示网站完整备课一次用了约 35 万 token，约 10 页的小网站可以按 60 万来准备。
- 向量模型用掉的 token 不计入这两份额度。它用得很少：每个提问的长度，加上全部内容处理一遍。
- **全站每天提问**：超过后不再调用大模型，常见问题、缓存和原文摘录照常回答，不会拒绝访客。只有达到设定值的 10 倍（至少 1000 次）才拒绝提问，防止写满磁盘。

## 备用模型

模型服务出故障时，访客只能看到从网页上摘录的原文。想避免这种情况，可以在后台“大模型”里选一到两个备用模型，或者用环境变量：

```sh
# 第一个备用模型，这里用 DeepSeek
POPBELL_LLM2_BASE_URL=https://api.deepseek.com
POPBELL_LLM2_MODEL=deepseek-flash
POPBELL_LLM2_API_KEY=...

# 第二个备用模型，这里用 Gemini
POPBELL_LLM3_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
POPBELL_LLM3_MODEL=gemini-3.5-flash-lite
POPBELL_LLM3_API_KEY=...
```

- 前一个模型报错、连不上、8 秒内没有开始回答，或者什么都没写就结束了，就由备用模型来回答。回答到一半断掉的，不会换一个模型接着写，访客可以重新提问。
- 模型出错后先停用半分钟，然后拿一个提问去试它，其他提问仍由备用模型回答。试了还是失败，停用时间就加倍，最长 10 分钟。只要它恢复了，后面的提问又都由它回答。改好密钥或者充值以后，点一下“保存并测试”，测试通过就马上恢复使用。
- 后台“大模型”会显示上一次请求失败的时间和原因，概览页也会提醒。备用模型一般按用量收费，所以第一个模型坏了要尽快修好。
- 备用模型用掉的 token 计入同一份每日额度。
- 备课不会换用备用模型，会等自己的模型恢复。给每个网页写推荐问题时会换用，所以网页内容也可能发给备用模型的服务商。
- 换用备用模型时，访客的问题和相关的网页段落也会发给那家服务商。如果你的隐私说明里写了服务商的名字，请把它也写上。使用 Gemini 的免费额度时，Google 可能会用你发送的内容改进它的产品。

## 备课模型

备课（读资料、写答案、核对、读图片）默认用回答访客的那个模型。想换一个更强的，在后台“大模型”里设置，或者用环境变量：

```sh
# 同一个服务商：只写模型名，地址和密钥沿用 POPBELL_LLM_*
POPBELL_PREP_MODEL=deepseek-v4-pro

# 另一个服务商：anthropic，或 openai（所有 OpenAI 兼容接口，要写 POPBELL_PREP_BASE_URL）
POPBELL_PREP_PROVIDER=anthropic
POPBELL_PREP_MODEL=claude-opus-5-6
POPBELL_PREP_API_KEY=...
```

在后台保存过模型设置后，以后台的为准。保存后点“测试”，会顺便确认这个模型能不能读图片。[DeepSeek 列出的两个模型](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)里（2026 年 12 月 23 日查看），`deepseek-flash` 能读，`deepseek-v4-pro` 不能。

## 需要 JavaScript 的页面

React、Vue、Angular 等单页应用，服务器只返回一个空壳，正文要等脚本运行后才出现。默认不读这类页面，只在后台“知识库”里提示有多少页。要读它们，给服务器装一个浏览器：

1. 安装 Chrome 或 Chromium，例如 Debian 上 `apt install chromium`。Ubuntu 自带的 Chromium 是 snap 包，用不了，请安装 [Google Chrome](https://www.google.com/chrome/) 的 deb 包。
2. 设置 `POPBELL_CHROME=auto`（自动查找），或写程序的完整路径。
3. 重启服务，在后台重新读取网站。

用 Docker 时不用自己安装：运行 `./start.sh --browser`，换成带 Chromium 的镜像，体积多几百 MB。

工作方式：

- 普通方式读到的文字很少、又像空壳时才用浏览器。一次只开一页，每页最多 15 秒、约 1 GB 内存、250 个请求、40 MB，空闲一分钟后关闭。平时约占 250 MB。
- 浏览器自己不能联网：它的每个请求都由服务端代为发出，与爬虫一样拒绝内网地址；WebSocket 和 WebRTC 不通。只发 GET 请求，所以靠 POST 加载正文的页面读不到。图片、视频、字体和页内框架不加载。
- 每页用全新的无痕环境，不带登录状态；用完即删，不留文件。
- 访客打开新页面触发的自动学习，每个网站每小时最多用 10 次浏览器。
- 只有 `#` 后面不同的地址（如 `/#/about`）算同一个页面。

网站的脚本会在你的服务器上运行，所以浏览器的沙箱必须能启动。日志提示沙箱启动不了时：

- 不要用 root 运行服务。
- 允许用户命名空间。Ubuntu 23.10 以后默认只放行有 AppArmor 配置的程序：安装官方 deb 包的 Chrome 即可。systemd 服务里不要设 `RestrictNamespaces=`。
- Docker 里需要 `seccomp:unconfined`，`docker-compose.browser.yml` 已经写好。
- 都做不到、而且整个服务已经隔离在单独的容器或虚拟机里时，才用 `POPBELL_CHROME_NO_SANDBOX=1`。沙箱不会自动关闭。

## 读取其他网址的内容

帮助中心、文档站常在另一个域名上。在“备课”里接受推荐的来源，或用管理接口把它（如 `https://help.example.com`）加进网站设置的 `behavior.sources`，之后读取网站时会一起读，回答里也能链接过去。这些页面同样遵守 robots.txt。挂件不会在那里运行，来自那里的提问仍然被拒绝；要让挂件也在那里工作，把它加进“允许使用的网站”。

## 内存和磁盘

512 MB 内存够运行，要上传或抓取 Office、PDF 文件或图片时建议 1 GB。文件一次读一个，在单独的子进程里进行，最多临时占用约 400 MB，结束后归还。启用浏览器时建议 2 GB。

## 下载慢或连不上

构建时要从 Docker Hub 下载 Node 和 Caddy 的镜像，从源代码构建时还要下载 npm 包。连接很慢时，换成你能连上的地址：

```sh
./start.sh popbell.example.com --mirror mirror.example.com --npm-registry https://npm.example.com/
```

`--mirror` 后面写 Docker Hub 的镜像站，云服务商的容器镜像服务里通常有给你的加速地址；npm 的镜像也常由它们提供。程序是从那里下载的，所以只用你信任的地址，本项目不预设任何一个。它们记在 `.env` 的 `POPBELL_IMAGE_PREFIX` 和 `POPBELL_NPM_REGISTRY` 里。

发布版的压缩包已经编译好，不需要下载 npm 包。

## 不用 Docker

需要 Node 22（22.20 以上）、24（24.7 以上）或 26。更早的版本自带的 SQLite 接口不够用，会拒绝安装和启动。

```sh
./start.sh --no-docker --behind-proxy https://popbell.example.com
```

服务在后台运行，数据和日志在 `data/` 里，只监听本机，由你自己的代理提供 HTTPS。机器重启后它不会自动启动，所以正式使用时交给 systemd。`./start.sh unit` 打印一份按当前目录写好的服务文件，开头几行写着怎么启用。

还没有域名、只想在这台机器上试，运行 `./start.sh --no-docker` 就行。大模型可以以后在后台填。由脚本或智能体来装、想一次装好的，先把 `.env.example` 复制成 `.env`，填上 `POPBELL_LLM_BASE_URL`、`POPBELL_LLM_MODEL` 和 `POPBELL_LLM_API_KEY`，再运行 `start.sh`。用 Docker 时也一样。

`dist/` 是自包含的，运行时不需要 `node_modules`，所以也可以完全手动：

```sh
npm ci && npm run build   # 发布版不需要这一步
cp .env.example .env      # 至少填好里面的 POPBELL_PUBLIC_URL 和 POPBELL_TRUST_PROXY
node --env-file=.env --disable-warning=ExperimentalWarning dist/server.js
```

想让服务用单独的用户运行、和程序分开存放数据，先把程序放到 `/opt/popbell`，再用 root 运行：

```sh
useradd --system popbell
cp /opt/popbell/.env.example /etc/popbell.env   # 同样要在里面填好地址
chmod 600 /etc/popbell.env                      # 由 systemd 读取，服务自己不需要读它
```

然后可以这样写 `/etc/systemd/system/popbell.service`。用 `systemctl enable --now popbell` 启动，设置密码的链接在 `journalctl -u popbell` 里：

```ini
[Unit]
Description=Popbell
After=network.target

[Service]
User=popbell
WorkingDirectory=/opt/popbell
EnvironmentFile=/etc/popbell.env
Environment=POPBELL_DATA_DIR=/var/lib/popbell
StateDirectory=popbell
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning dist/server.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

没设 `POPBELL_HOST` 时，服务只监听 `127.0.0.1`，避免有人绕过代理直连端口、伪造 IP。

## 直接用 Docker Compose

`start.sh` 只是替你写 `.env` 和运行 `docker compose`，不用它也可以：

```sh
cp .env.example .env    # 设置 POPBELL_PUBLIC_URL 和 POPBELL_TRUST_PROXY=1
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
docker compose logs     # 首次启动时，里面有设置密码的链接
```

- `docker-compose.yml` 是服务本身，端口只绑定在 `127.0.0.1`。
- `docker-compose.https.yml` 加上 Caddy 和自动证书，服务自己的端口不再开放。证书在 `popbell_caddy-data` 卷里，不要随手删掉，频繁重新申请会被证书机构限制。
- `docker-compose.browser.yml` 换成带 Chromium 的镜像。

在 `.env` 里写 `COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml`，以后就不用再写 `-f`，`start.sh` 也是这样记住的。你自己的文件可以接在后面。数据在 `popbell_popbell-data` 卷里。`GET /healthz` 用于健康检查。

### 不要源文件，只用镜像

每次发布还有一个现成的镜像，amd64 和 arm64 都能用。它不带 Chromium，HTTPS 由你自己的代理提供：

```sh
docker run -d --name popbell --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v popbell-data:/data \
  -e POPBELL_PUBLIC_URL=https://popbell.example.com -e POPBELL_TRUST_PROXY=1 \
  ghcr.io/nersscom/popbell:0.9.2
docker logs popbell     # 里面有设置密码的链接
```

这个容器不归 `start.sh` 管。备份时，在后台下载数据库，再用 `docker cp popbell:/data/secret .` 复制密钥文件。升级时，用 `docker rm -f popbell` 删掉容器，换上新版本号，把第一条命令再运行一次；数据在 `popbell-data` 卷里，不会丢。

一个进程、一个数据目录，不支持多实例共享同一个数据库。
