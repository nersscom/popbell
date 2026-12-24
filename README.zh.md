# Popbell

[English](README.md) | 中文

Popbell（泡贝）是装在网站上的客服窗口：访客提问，AI 按你写过的内容回答。

运费多少、能不能退、几天能到，这些你的网站上多半写过，只是访客不一定找得到。装上 Popbell 以后，他们在任何一页都能直接问，几秒钟就有答案，点一下出处，网页会翻到原文那一句。遇到问价格、想订货的，它会请对方留个联系方式，由你来跟进。

它是开源软件，装在你自己的服务器上，只有一个 Node 进程和一个 SQLite 文件。大模型由你选；不接也能用，它会用写好的问答和网页原文来回答。

![演示商店的使用说明，右下角是回答访客的小窗口，答案依据的那句话在网页上标成黄色](website/images/zh/clip.webp)

不用安装就能试：在[演示网站](https://popbell.dev/demo/zh/)上当访客提问，或者打开[试用后台](https://popbell.dev/try/?lang=zh)看店主那一边，登录名 `guest`，密码 `popbell-guest`。

## 在自己的电脑上跑起来，不需要大模型密钥

需要 Node 22（22.20 以上）、24（24.7 以上）或 26。

```sh
git clone https://github.com/nersscom/popbell.git && cd popbell
npm ci
npm run demo
```

终端里会打印演示网站的地址，中文的默认是 <http://localhost:8787/demo/zh/>。还会打印一个一次性的链接，打开它设置密码，就能进管理后台。没接大模型时，它用写好的常见问答和网页原文来回答。

## 装到服务器上，再把一行代码放进网站

准备一台装了 Docker 的 Linux 服务器，把域名解析过去，放行 80 和 443 端口，然后运行：

```sh
git clone https://github.com/nersscom/popbell.git && cd popbell
./start.sh popbell.example.com
```

它会检查环境、申请 HTTPS 证书，最后打印一个链接，打开就能设置后台密码。服务器上已经有 nginx 或宝塔时，用 `./start.sh --behind-proxy https://popbell.example.com`；不用 Docker 就运行 `./start.sh --no-docker --behind-proxy https://popbell.example.com`，HTTPS 由你自己的 Web 服务器提供。以后升级，换上新版本再运行一次 `./start.sh`。详细的步骤、备份和排错在[部署指南](docs/DEPLOY.zh.md)里。

进后台填上你的网址，它就开始读你的网站，同时给出一行代码：

```html
<script src="https://popbell.example.com/popbell.js" data-site="你的站点ID" async></script>
```

把它放在每个页面的 `</body>` 之前。用模板或建站工具做的网站，放进公共页脚一次就够。WordPress、Shopify、App、微信小程序，以及没有网站的情况，在[接入指南](docs/INTEGRATE.zh.md)里都有写法。

## 答案从哪里来，答不上的时候怎么办

Popbell 读你的网页，也读你上传的 Word、Excel、PDF 和图片。上线之前可以先“备课”：AI 列出访客可能问的问题，对照原文写好答案，再核对两遍：先由程序检查引文和数字对不对得上，再由大模型逐句判断。原文没写的、前后说法不一的，会单独列出来等你处理，每条选一个或者补一句话就行。演示网站的 98 个问题里，AI 写好了 92 个。

![后台的备课页面，列着已经有答案的问题和等人处理的问题](website/images/zh/prep.webp)

访客想找人时，同事可以在后台接过对话；没有人在线，或者 3 分钟内没人接，就请访客留言。同事回答过的问题，经你确认以后会加进知识库。

访客问价格、定制、库存或试用时，答案下面会多一个输入框，请他留下电话、微信或邮箱。留下的线索在后台可以看到，也会通知到你的企业微信、钉钉、飞书或 Slack 群。每周一，群里还会收到一份上周的小结。

![访客问价格，答案下面有一个留联系方式的输入框](website/images/zh/lead.webp)

这些每周都要有人打理。你可以自己在后台做，也可以开一个 API 密钥，让你自己的 AI 智能体（Agent）来做：准备备课用的资料，给没答上的问题补答案，或者汇报问了多少、来了几条线索。密钥能做什么、从哪些地址能用、什么时候到期，都由你定。怎么操作写在[给 AI 智能体的说明](docs/AGENT.zh.md)里，你的服务器上也有一份，地址是 `/agent.zh.md`。

每个部分的细节、选项和限制，都在[使用说明](docs/GUIDE.zh.md)里。

## 费用、数据和它做不到的事

- **软件免费。** MIT 许可，可以商用，不按访客数或客服人数收费。大模型的费用由你直接付给服务商，后台可以设每天的上限，用完以后改用写好的问答和原文来回答。
- **数据在你的服务器上。** 接了大模型以后，访客的问题、相关的几段原文和最近几句对话会发给你选的服务商。如果访客正在看的页面 Popbell 没有读过，比如订单页，页面上的一部分文字也可能一起发过去；不想发的内容，用 [`data-popbell-ignore`](docs/GUIDE.zh.md#隐私限额和防护) 标出来。手机号、邮箱、银行卡号和身份证号会先遮住，姓名和地址不会。接自己机器上的模型，Popbell 就不会把提问发给别人。给 AI 智能体开了 API 密钥的话，它读到的内容会发给它自己用的模型。
- **大模型会有答错的时候。** 所以答案都附出处，你也可以把正确的答案写成常见问答，以后就按你写的回答。
- **它只回答问题。** 不能替访客下单、改订单或者查物流。
- **只能在一台服务器上运行。** 访问量大到要几台机器分担的网站不适合。
- **脚本刷提问很难完全挡住。** 每段对话、每个 IP 和整个网站都有次数限制，最坏的情况是当天的额度被刷完，当天不会再为回答花钱，但真正的访客在第二天之前也只能看到写好的问答和网页原文。

## 接入大模型

在后台的“大模型”里填写就行，支持 Claude 和兼容 OpenAI 接口的服务，例如 DeepSeek、通义千问、OpenAI、Gemini 和本机的 Ollama。也可以用环境变量：

```sh
POPBELL_LLM_BASE_URL=https://api.deepseek.com
POPBELL_LLM_MODEL=deepseek-flash
POPBELL_LLM_API_KEY=...
```

再加一个备用模型，前一个出故障时就由它来回答。其他写法和对模型的要求见[使用说明](docs/GUIDE.zh.md#接入大模型)。

## 文档

- [使用说明](docs/GUIDE.zh.md)：备课、线索、转人工、权限、API 密钥、限额、JavaScript 接口、环境变量
- [部署指南](docs/DEPLOY.zh.md)：反向代理、升级、备份和恢复、排错
- [接入指南](docs/INTEGRATE.zh.md)：各种网站、聊天页、App、微信小程序、识别已登录的访客
- [给 AI 智能体的说明](docs/AGENT.zh.md)：智能体怎么用 API 密钥操作后台，怎么准备好资料
- 给开发者的文档只有英文：[架构](docs/ARCHITECTURE.md)、[HTTP 接口](docs/API.md)、[文案与界面规范](docs/STYLE.md)、[参与贡献](CONTRIBUTING.md)

发现安全问题，请按 [SECURITY.md](SECURITY.md) 里的办法告诉我们，不要公开提 issue。

## 参与开发

```sh
npm run dev      # 监听构建并启动，带演示网站，允许读取内网地址
npm run check    # 类型检查、代码规范、单元测试
npm run build && npm run test:e2e   # 需要 Google Chrome
node scripts/mock-llm.mjs --port 8790   # 不花钱的模拟模型，用法见文件开头
```

由 Nerss Digital Intelligence 维护 · [官网](https://popbell.dev/zh.html) · [MIT 许可](LICENSE)
