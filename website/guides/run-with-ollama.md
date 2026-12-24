---
title: Run a website chatbot on your own model with Ollama
description: How to connect Popbell to Ollama on the same server or another one, why a Docker container can't reach it at first, and which two settings to change.
group: start
order: 4
updated: 2026-12-23
---
Install Ollama, download a model, and enter `http://host.docker.internal:11434` under “AI model” in the Popbell console. On Linux, Ollama also needs to accept connections from Docker and use a larger context window than the default. After that, visitors' questions aren't sent to an AI provider.

## Check first whether the machine is large enough

> The 1 GB of memory that Popbell asks for is for Popbell alone. The model is not included and needs far more.

The download size alone gives you an idea. On December 23, 2026, Ollama's library listed [`qwen3:8b` at 5.2 GB](https://ollama.com/library/qwen3) and [`qwen4:35b-a3b` at 37 GB](https://ollama.com/library/qwen4). While running, a model takes additional memory for the text it is reading. We have no measurements for your hardware, so download a model and check the time the test in Popbell shows.

We recommend models of 7B or larger. Smaller ones work, but they more often forget to name the source and may mistake similar content for the answer.

## Download a model

On the server, [install Ollama](https://docs.ollama.com/linux) and download the model that Popbell suggests for answers:

```sh
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen3:8b
```

## Let Popbell reach Ollama from its container

Popbell normally runs in Docker. Inside a container, `localhost` points to the container itself, so the host machine is called `host.docker.internal`. On Linux, Ollama only accepts connections from `127.0.0.1` at first and refuses them from the container. Open its settings:

```sh
sudo systemctl edit ollama.service
```

Add these lines. The second setting is explained below:

```ini
[Service]
Environment="OLLAMA_HOST=172.17.0.1"
Environment="OLLAMA_CONTEXT_LENGTH=32768"
```

Then restart Ollama:

```sh
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

`172.17.0.1` is the host machine's usual address on Docker's network. `ip -4 addr show docker0` shows it if yours is different. Don't use `0.0.0.0`: anyone who can reach the server would be able to use your model, because [Ollama doesn't check for a key](https://docs.ollama.com/api/openai-compatibility).

From now on, include that address when you run `ollama`, for example `OLLAMA_HOST=172.17.0.1 ollama ps`.

If you started Popbell with `--no-docker`, leave out the `OLLAMA_HOST` line.

## Give it a larger context window

The context window is the amount of text a model can take in at once. With less than 24 GiB of video memory, [Ollama sets it to 4k tokens](https://docs.ollama.com/context-length). That isn't enough for Popbell: in our tests, an answer took 2,000 to 4,500 tokens, and a single Prep request can include up to 6,500 tokens of your text, plus room for thinking and the answers. Setting it to 32768 covers that. It uses more memory than the default, and `ollama ps` shows how much of the model runs on the graphics card.

## Enter it in Popbell

1. Open “AI model” and choose “Ollama”.
2. Under “API address”, the console fills in `http://localhost:11434/v1`. With Docker, change it to `http://host.docker.internal:11434`. Without Docker, leave it as is.
3. Enter the model name as you downloaded it, for example `qwen3:8b`. Leave the key empty.
4. Press “Save and test”.

You should see “Connected, starts to answer after” followed by a time. The first test takes longer because Ollama has to load the model. If it fails with “The model service took too long to answer”, load the model first with `OLLAMA_HOST=172.17.0.1 ollama run qwen3:8b`, exit with `/bye`, and test again.

## When the test doesn't connect

Test the connection from inside the container, in the Popbell folder:

```sh
docker compose exec popbell node -e "fetch('http://host.docker.internal:11434/api/version').then(r => r.text()).then(console.log, e => console.log(e.cause.code))"
```

| Result | What to do |
|---|---|
| A version number | The connection works. Compare the model name with `OLLAMA_HOST=172.17.0.1 ollama list` |
| `ECONNREFUSED` | Ollama isn't running, or it still listens on `127.0.0.1` only |
| It waits and then reports a timeout | A firewall such as ufw blocks the way. Allow connections from Docker's networks to port 11434, and from nowhere else |

## Avoid a long wait for the first visitor

Ollama unloads a model from memory [after 5 minutes without a question](https://docs.ollama.com/faq), so the next visitor has to wait while it loads again. Meanwhile the chat window says what it is doing, and says so when it takes longer than usual. To keep the model loaded, add `Environment="OLLAMA_KEEP_ALIVE=-1"` to the settings above.

On Linux, Ollama also handles one question at a time by default, so other visitors have to wait. `OLLAMA_NUM_PARALLEL` raises that limit, though it uses more memory.

## Ollama on another machine

Enter that machine's private network address with port 11434, and allow only the Popbell server through its firewall. Keep port 11434: Popbell recognises Ollama by it and turns off thinking before answering a visitor.

## What a model of your own doesn't change

Your own model can be wrong like any other model, and smaller ones are wrong more often. If you add a [backup from a provider](connect-an-ai-model.html#add-a-backup), questions go to that provider whenever your own model fails or doesn't start answering within 8 seconds. Without a backup, visitors get quotes from your pages when that happens. Your notification address still receives leads and messages. [Where visitor data goes](where-visitor-data-goes.html) lists everything that can leave the server.
