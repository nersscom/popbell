---
title: 用 Ollama 本地模型搭建网站 AI 客服
description: Popbell 怎么接本机或内网的 Ollama，Docker 容器为什么连不上，监听地址和上下文长度要改成多少，1 GB 内存够不够。
group: start
order: 4
updated: 2026-12-23
---
装好 Ollama，下载一个模型，在 Popbell 后台的“大模型”里选“Ollama”，“接口地址”填 `http://host.docker.internal:11434`。在 Linux 上还要改 Ollama 的两项设置：让它接受 Docker 的连接，再把上下文长度调大。这样，访客的提问不会发给任何大模型服务商。

## 先看机器够不够

> Popbell 说的 1 GB 内存只够它自己用，不包括模型。模型要的内存多得多，另外计算。

看下载大小就有个大概：2026 年 12 月 23 日，Ollama 的模型库里 [`qwen3:8b` 是 5.2 GB](https://ollama.com/library/qwen3)，[`qwen4:35b-a3b` 是 37 GB](https://ollama.com/library/qwen4)。跑起来以后，模型读进来的文字还会再占一部分内存。至于在你的机器上有多快，我们没有数据，直接下载一个模型，看 Popbell 测出来的时间最准。

模型建议 7B 以上。更小的也能用，但更容易漏标出处，或者把相近的内容当成答案。

## 下载模型

在服务器上[安装 Ollama](https://docs.ollama.com/linux)，再下载 Popbell 推荐用来回答的模型：

```sh
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen3:8b
```

## 让容器连得上 Ollama

Popbell 一般在 Docker 里运行。容器里的 `localhost` 是容器自己，不是你的服务器，要连服务器得用 `host.docker.internal` 这个名字。而 Linux 上的 Ollama 默认只接受 `127.0.0.1` 的连接，容器连进来会被拒绝。打开它的服务设置：

```sh
sudo systemctl edit ollama.service
```

加上这几行，第二项设置的用处见下一节：

```ini
[Service]
Environment="OLLAMA_HOST=172.17.0.1"
Environment="OLLAMA_CONTEXT_LENGTH=32768"
```

保存后重启：

```sh
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

`172.17.0.1` 通常就是这台机器在 Docker 内部网络里的地址，不放心可以用 `ip -4 addr show docker0` 核对。很多教程让你写 `0.0.0.0`，在有公网地址的服务器上不要这样做：[Ollama 不检查密钥](https://docs.ollama.com/api/openai-compatibility)，能连到这台机器的人都能用你的模型。

改完以后，在终端里用 `ollama` 命令也要带上地址，例如 `OLLAMA_HOST=172.17.0.1 ollama ps`。

如果你的 Popbell 是用 `--no-docker` 装的，就不需要 `OLLAMA_HOST` 那一行。

## 把上下文长度调大

上下文长度指的是模型一次能读多少文字。显存不到 24 GiB 时，[Ollama 默认只给 4k token](https://docs.ollama.com/context-length)，对 Popbell 来说不够：我们测试时，一次回答要用掉 2,000 到 4,500 个 token；备课时（就是 AI 读内容、列问题并写答案那一步），一次请求最多会带上 6,500 个 token 的原文，还要给思考和答案留出空间。设成 32768 就够用了。不过调大以后比默认值占更多内存，用 `ollama ps` 可以看到模型有多少跑在显卡上。

## 在 Popbell 后台填写

1. 打开“大模型”，服务商选“Ollama”。
2. “接口地址”里自动填的是 `http://localhost:11434/v1`。用 Docker 装的，改成 `http://host.docker.internal:11434`；没用 Docker 的不用改。
3. “模型”填你下载的名字，例如 `qwen3:8b`。密钥留空。
4. 点“保存并测试”。

看到页面显示“已连通”和开始回答的时间，就说明接好了。第一次测试会慢一些，因为 Ollama 要先把模型装进内存。如果提示 The model service took too long to answer，就先运行 `OLLAMA_HOST=172.17.0.1 ollama run qwen3:8b` 把模型装进内存，再输入 `/bye` 退出，然后回后台再测一次。

## 显示“没有连通”怎么查

在 Popbell 的目录里运行下面这行命令，从容器里面试着连一次：

```sh
docker compose exec popbell node -e "fetch('http://host.docker.internal:11434/api/version').then(r => r.text()).then(console.log, e => console.log(e.cause.code))"
```

| 结果 | 怎么办 |
|---|---|
| 显示版本号 | 连接是通的。用 `OLLAMA_HOST=172.17.0.1 ollama list` 核对模型名 |
| `ECONNREFUSED` | Ollama 没有运行，或者还在只监听 `127.0.0.1` |
| 等很久，最后超时 | 被 ufw 之类的防火墙拦住了。放行 Docker 网络到 11434 端口的连接，别的来源不要放行 |

## 别让第一个访客等太久

只要 [5 分钟没有人提问](https://docs.ollama.com/faq)，Ollama 就会把模型从内存里卸掉，下一个访客就得等它重新装回来。等的时候，对话窗口会写着正在做什么，时间久了也会说明。在上面的服务设置里再加一行 `Environment="OLLAMA_KEEP_ALIVE=-1"`，模型就会一直留在内存里。

另外，Linux 上的 Ollama 默认一次只处理一个问题，几个访客同时发问就得排队。可以用 `OLLAMA_NUM_PARALLEL` 调大这个数，不过内存也会跟着多占一些。

## Ollama 在另一台机器上

“接口地址”填那台机器的内网地址，端口用 11434，并在那台机器的防火墙里只放行 Popbell 所在的服务器。端口不要换成别的：Popbell 是靠 11434 认出 Ollama 的，认出来了，回答访客时才会关掉“深度思考”。

## 用自己的模型也改变不了的事

自己的模型一样会答错，小模型错得更多。如果另外加了[云端的备用模型](connect-an-ai-model.zh.html#加一个备用模型)，自己的模型出错或者 8 秒内没有开始回答时，访客的提问就会发给那家服务商。不加备用模型的话，这时访客看到的是网页原文摘录。线索和留言仍会发到你设置的通知地址。哪些内容可能离开服务器，见[访客的数据去了哪里](where-visitor-data-goes.zh.html)。
