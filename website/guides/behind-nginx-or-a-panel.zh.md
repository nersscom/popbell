---
title: 宝塔、1Panel、nginx 反向代理部署 AI 客服
description: 服务器上已经有宝塔、1Panel 或 nginx 时怎么安装 Popbell，反向代理填什么，回答不能逐字出现、502、提示太频繁分别怎么改。
group: start
order: 2
updated: 2026-12-23
---
安装时加上 `--behind-proxy`，Popbell 就不会去占 80 和 443 端口，只在本机的 8787 端口接收请求。接着在面板里用子域名建一个网站，申请证书，反向代理到 `http://127.0.0.1:8787`，再对照下文检查一遍 nginx 配置。最容易漏的是关掉缓冲，漏了的话，访客要等整段回答写完才看得到字。

## 先把 Popbell 启动起来

准备一个子域名，例如 `popbell.example.com`，把它的 A 记录指向这台服务器。服务器在中国大陆的话，域名要备过案。然后在服务器的终端里运行：

```sh
git clone https://github.com/nersscom/popbell.git
cd popbell
./start.sh --behind-proxy https://popbell.example.com
```

需要先装好 Docker 和 Compose 2.24.4 以上，缺了什么，脚本会告诉你怎么装。8787 端口被别的程序占用时，脚本也会停下来，这时在命令后面加上 `--port 9000`，下文的 8787 就都换成 9000。

结束时会显示“服务已经启动，但 https://popbell.example.com 还没有转到这里”，后面跟着一个链接。这是正常的，因为反向代理还没设置。链接先留着，等会儿用它设置密码。

8787 端口只对本机开放，不用在安全组或面板的防火墙里放行。

## 在宝塔或 1Panel 里设置反向代理

1. 新建一个网站，域名填 `popbell.example.com`。
2. 给这个网站申请证书，开启 HTTPS。
3. 添加反向代理，目标地址填 `http://127.0.0.1:8787`，缓存不要开。
4. 打开这个网站的 nginx 配置文件，找到反向代理那一段 `location`，和下面对照。缺的行补上，已经有的不要重复写。

```nginx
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
```

另外在 `server { }` 里加一行 `client_max_body_size 11m;`，否则上传稍大的文件会报 413。

面板的菜单和生成的配置会随版本变化，以上面这几行为准。有的版本把反向代理写在单独的文件里，网站的主配置里只有一行 `include`，这时要从那条反向代理的记录里打开对应的配置文件来改。

## 自己写 nginx 配置

没有面板的话，把上面那段 `location` 放进下面这个 `server` 里，域名和证书路径换成你的：

```nginx
server {
    listen 443 ssl;
    server_name popbell.example.com;
    ssl_certificate     /etc/ssl/popbell.example.com.pem;
    ssl_certificate_key /etc/ssl/popbell.example.com.key;

    # 上传文件上限是 10 MB。
    client_max_body_size 11m;

    # 上面那段 location 放在这里
}
```

运行 `sudo nginx -t && sudo systemctl reload nginx`，配置没有写错就会生效。

## 设置密码，再做一次部署检查

打开刚才留着的链接，设置管理员密码。要是链接找不到了，运行 `./start.sh status` 会再显示一次。

进入后台后，打开“接入 › 服务器”。“部署检查”会从你的浏览器到服务器测一遍，反向代理少了哪一行，它会直接写出来让你复制。看到“每位访客单独限流”和“回答能逐字到达”，就说明代理设置对了。

## 出了问题看这里

| 现象 | 原因 |
|---|---|
| 502 | nginx 连不到 Popbell。先用 `./start.sh status` 看它有没有在运行，再核对端口。CentOS 一类开着 SELinux 的系统，还要运行 `setsebool -P httpd_can_network_connect 1` |
| 等很久，然后整段回答一次出现 | 缺 `proxy_buffering off;`，或者前面的 CDN 在缓冲 |
| 访客不多，却常提示太频繁 | 没有转告访客的地址，所有人被当成了同一个人。检查 `X-Forwarded-For` 那一行 |
| 上传文件报 413 | 缺 `client_max_body_size 11m;` |

1Panel 的 OpenResty 运行在容器里，[应用商店的配置](https://github.com/1Panel-dev/appstore/tree/dev/apps/openresty)默认用主机网络（2026 年 12 月 23 日查看），所以 `127.0.0.1` 能连到 Popbell。如果你把它改成了单独的 Docker 网络，`127.0.0.1` 指的就是容器自己，也会报 502。这时让 OpenResty 和 Popbell 加入同一个 Docker 网络，目标地址改成 `http://popbell:8787`。

## 前面还有 CDN

服务器前面加了 CDN 以后，代理就变成了两层。在 Popbell 目录的 `.env` 里写上 `POPBELL_TRUST_PROXY=2`，再运行一次 `./start.sh`，同时在 CDN 那边关掉这个域名的缓存。然后在防火墙里限制 80 和 443 端口只允许 CDN 的地址连接。不设的话，知道服务器真实地址的人可以绕过 CDN，编造访客地址，[按访客计算的限额](stop-abuse-and-limit-costs.zh.html)就失效了。

## 做不到的事

Popbell 要单独占一个域名或子域名，不能放在 `https://example.com/chat` 这样的路径下，脚本会拒绝这种地址。显示助手的网站用什么域名都可以。

现成的配置只有 nginx 和 Caddy 两种，Caddy 的写法在[部署指南](https://github.com/nersscom/popbell/blob/main/docs/DEPLOY.zh.md#反向代理)里。用 Apache 的话，要照那里说的三件事自己写：不缓冲回答，转告访客的地址，转告访客用的域名和协议。

后台能打开以后，就可以[把代码贴到网站上](add-ai-chat-to-your-website.zh.html)了。
