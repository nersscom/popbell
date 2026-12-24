---
title: Website chatbot with Claude, OpenAI, DeepSeek or Gemini
description: Where to enter the API key, which address and model name each provider needs, how to add a backup, and what the chat does without a model.
group: start
order: 3
updated: 2026-12-23
---
Open “AI model” in the Popbell console, choose a provider, paste your API key and press “Save and test”. Claude, DeepSeek, Gemini and Qwen are already in the list with their addresses filled in. OpenAI and any other service with an OpenAI-compatible interface go under “Other”. You pay the provider directly, and the key is stored encrypted on your own server.

## Get a key and choose the provider

Popbell fills in these values for every provider except OpenAI. You can type any other model name your provider offers.

| Provider in the console | API address | Model names to begin with | Key from |
|---|---|---|---|
| Claude | `https://api.anthropic.com` | `claude-haiku-5-5` (fastest), `claude-sonnet-5-6`, `claude-opus-5-6` | [Claude Console](https://platform.claude.com/) |
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash`, `deepseek-v4-pro` | [DeepSeek Platform](https://platform.deepseek.com/api_keys) |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.5-flash-lite`, `gemini-helium` | [Google AI Studio](https://aistudio.google.com/apikey) |
| Qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-flash`, `qwen-plus` | Alibaba Cloud Model Studio |
| Other, for OpenAI | `https://api.openai.com/v1` | `gpt-6-luna` | OpenAI's developer platform |

These model names come from the providers' own lists, including [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing), [Google](https://aistudio.google.com/docs/models) and [OpenAI](https://developers.openai.com/api/docs/models). We checked those three pages on December 23, 2026.

The Qwen address above is for Beijing. [Model Studio keys are tied to a region](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope), so if your key is from Singapore, change the address to `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`.

For a service that isn't in the table, choose “Other”. Its documentation calls this address the “base URL”. Enter everything before `/chat/completions`. If the model runs on your own machine, see [the guide for Ollama](run-with-ollama.html).

## Look at how soon it starts to answer

After you press “Save and test”, you should see “Connected, starts to answer after” followed by a time. Visitors wait for that first word, so a fast model is the better choice for answering. Popbell tells you if the wait would be long enough for them to notice.

Many models spend time thinking before they write. When answering visitors, Popbell turns this off for DeepSeek, Qwen and Ollama, and asks Claude and Gemini to do very little of it. For OpenAI and unknown services, the model's own setting stays as it is. If the test is slow there, try another model.

## If the test says “Not connected”

| Reason shown | What to do |
|---|---|
| The model service rejected the API key | Copy the key again. Check that it belongs to this provider and, with Qwen, to this region. With Gemini, the key can be right and the account still not allowed: Google [asks for billing or a verification](https://aistudio.google.com/docs/api-errors?generate-content=true) in some countries and projects |
| The model account has no credit left | Add credit at the provider |
| The model or the endpoint was not found | Compare the model name and the address, letter by letter |
| The model service is limiting requests | Wait a moment, or raise the limit at the provider |
| There is no connection to the model service | The server can't open the address. Check it for typing errors, then the firewall and the DNS of the server |
| The model returned nothing | Test again. If it happens every time, choose another model |

Below the reason, Popbell shows the provider's own reply if it returned one.

## Add a backup

Below the answering model you can add a “Backup model”, and a second one below that. Pick a different provider so an outage doesn't knock out both at once. A backup takes over if the first model returns an error, doesn't start within 8 seconds, or finishes without sending a word. After 30 seconds, Popbell tries the first model again with just one question so nobody else is kept waiting. If it keeps failing, the gap between retries grows to 10 minutes, and the console shows when and why it failed.

An answer that breaks off halfway isn't continued by the backup. The visitor has to ask again.

## Use a stronger model for Prep

Prep reads your pages, writes questions and answers, and checks them. Nobody is waiting on it live, so a slower, stronger model works well here. Pick it under “Prep model”. Testing it there also checks whether the model can read images. Prep never switches to a backup. It pauses until its own model works again.

## What works without a model

Popbell still answers from your FAQ, and it finds the matching passage on your website and shows it with its source. That costs nothing per question. Leads, messages and live support keep working as well.

Without a model, Popbell can't combine several passages into one answer, barely understands follow-up questions, and can't run Prep or read images. The same applies temporarily if your model fails with no backup set up, or if your [daily token budget](stop-abuse-and-limit-costs.html) runs out. Visitors then get quoted passages instead of written answers.

## What to know before you connect one

Each question is sent to your provider along with the matching passages from your website and the recent messages in the conversation. If you add a backup from another provider, a second company receives that data too. [Where visitor data goes](where-visitor-data-goes.html) has the full list. On Gemini's free tier, Google may use what you send to improve its products.

All websites on the same Popbell server share the same models and keys, so you can't get a separate bill per website. No matter how good a model is, it can still get things wrong, which is why every answer includes its source.

You can also put the settings in `.env` and run `./start.sh`:

```sh
POPBELL_LLM_BASE_URL=https://api.deepseek.com
POPBELL_LLM_MODEL=deepseek-flash
POPBELL_LLM_API_KEY=...
```

Once you save anything under “AI model” in the console, the console settings take over and these lines are ignored.
