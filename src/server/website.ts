/** The website of this project, at "/" when POPBELL_WEBSITE is on. Its pages are in website/. */
import type { OwnSite } from './seed.ts';

const REPOSITORY = 'https://github.com/nersscom/popbell';

export const WEBSITE: OwnSite = {
  id: 'popbell',
  name: 'Popbell',
  path: '/',
  dir: 'website',
  folders: ['guides/'],
  owns: (pathname) => /^\/(guides\/)?([\w-]+(\.zh)?\.html)?$/.test(pathname),
  settings: {
    // The pages are light, but their upper part is as dark as a blackboard.
    appearance: { title: 'Popbell', accent: '#17664b', theme: 'light' },
    behavior: {
      autoLearn: false,
      // The first screen already has an ask box with questions.
      proactive: false,
      instructions:
        'You speak for Popbell, an open-source customer service assistant for websites. Answer in the language of the question, briefly and to the point. Do not promise dates, prices or features that the text does not state. Whoever wants the setup service or a price can leave their contact details.',
      starters: [],
      pinned: [
        // The questions of the first screen are on the page itself, so these are others.
        { pattern: '/zh*', questions: ['可以接哪些大模型？', '答错了怎么办？', '能请你们代装吗？'] },
        {
          pattern: '/details.zh.html',
          questions: ['可以接哪些大模型？', '会拖慢我的网站吗？', '怎么试用？'],
        },
        {
          pattern: '/',
          questions: [
            'Which AI models work with it?',
            'What if an answer is wrong?',
            'Can you set it up for me?',
          ],
        },
        {
          pattern: '/details.html',
          questions: ['Which AI models work with it?', 'Does it slow down my website?', 'How can I try it?'],
        },
      ],
    },
  },
  questions: {
    'index.html': [
      'What if an answer is wrong?',
      'Where is the data stored?',
      'Which AI models work with it?',
    ],
    'zh.html': ['答错了怎么办？', '数据存在哪里？', '可以接哪些大模型？'],
    'details.html': ['Which AI models work with it?', 'Does it slow down my website?', 'How can I try it?'],
    'details.zh.html': ['可以接哪些大模型？', '会拖慢我的网站吗？', '怎么试用？'],
  },
  faqs: [
    {
      question: 'How do I add it to my website?',
      variants: [
        'How do I install it?',
        'How to install',
        'How does the setup work?',
        'How do I get started?',
      ],
      answer:
        '1. Take a Linux server with Docker, point a domain at it and run the three lines from the [installation guide](/guides/install-on-your-server.html).\n2. Open the link they print, set your password and enter the address of your website.\n3. Copy the code from the console into the footer that all your pages share. Where that is in WordPress, Shopify and others is in [this guide](/guides/add-ai-chat-to-your-website.html).\nYou do not need an AI model key first.',
      from: {
        file: 'index.html',
        heading: 'One command installs it on your server, and one line of code adds it to your website',
        quote: 'You need a Linux server with 1 GB of memory and Docker, and a domain that points to it.',
      },
    },
    {
      question: '怎么装到我的网站上？',
      variants: ['怎么安装？', '怎么部署？', '怎么开始用？'],
      answer:
        '1. 准备一台装了 Docker 的 Linux 服务器，把域名解析过去，运行[安装指南](/guides/install-on-your-server.zh.html)里的三行命令。\n2. 打开它打印的链接，设置后台密码，填上你的网址。\n3. 把后台给出的代码贴到网站的公共页脚里，各种网站贴在哪里，见[这一篇](/guides/add-ai-chat-to-your-website.zh.html)。\n安装时不用先准备大模型密钥。',
      from: {
        file: 'zh.html',
        heading: '服务器上一条命令装好，网站上贴一行代码',
        quote: '你要有一台装了 Docker 的 Linux 服务器，1 GB 内存就够，再把一个域名解析过去。',
      },
    },
    {
      question: 'What does it cost in total?',
      variants: ['How much does it cost?', 'Is it free?', 'What does Popbell cost?'],
      answer:
        'The software is free. You pay for a server, where 1 GB of memory is enough, and for the AI model. The model is paid to the provider you choose: in our tests it used 2,000 to 4,500 tokens per answer, and you can set a daily limit. Popbell also works without a model.',
      from: {
        file: 'index.html',
        heading: 'The software is free, however many colleagues and conversations you have',
        quote: 'You pay for your server and for the AI model you choose.',
      },
    },
    {
      question: '一共要花多少钱？',
      variants: ['多少钱？', 'Popbell 多少钱？', '是免费的吗？', '要收费吗？'],
      answer:
        '软件免费，要花钱的是服务器和大模型。服务器有 1 GB 内存就够。大模型的费用直接付给你选的服务商，在我们的测试里，回答一个问题用 2,000 到 4,500 个 token，后台可以设每天的上限。不接大模型也能用。',
      from: {
        file: 'zh.html',
        heading: '软件免费，加多少个客服、答多少个问题都不收钱',
        quote: '要花钱的是服务器和大模型，用常见问答回答的不消耗 token。',
      },
    },
    {
      question: 'What if an answer is wrong?',
      variants: ['Can it give wrong answers?', 'How accurate is it?', 'Does it make things up?'],
      answer:
        'AI can be wrong, so answers come with the passage they are based on, and visitors can check it. You can read every conversation in the console. If you find a wrong answer, write the right one as an FAQ, and Popbell uses yours when the same question comes up again.',
      from: {
        file: 'details.html',
        heading: 'What if an answer is wrong?',
        quote:
          'If you find a wrong answer, write the right one as an FAQ, and Popbell uses yours when the same question comes up again.',
      },
    },
    {
      question: '答错了怎么办？',
      variants: ['会不会答错？', '准不准？', '它会瞎编吗？'],
      answer:
        '大模型会有答错的时候，所以答案都附出处，访客自己就能核对。你在后台能看到每一段对话，发现答错了，就把正确的答案写成一条常见问答，以后同样的问题都按你写的回答。',
      from: {
        file: 'details.zh.html',
        heading: '答错了怎么办？',
        quote:
          '你在后台能看到每一段对话，发现答错了，就把正确的答案写成一条常见问答，以后同样的问题都按你写的回答。',
      },
    },
    {
      question: 'What if my pages do not have the answer?',
      variants: [
        'What if it does not know the answer?',
        'What if my pages have no answer?',
        'Can visitors talk to a person?',
        'Can a person take over the chat?',
        'Can I hand over to a human?',
      ],
      answer:
        'Then it tells the visitor that your pages do not say, and offers a message or a person. Whoever is set to “Available” in the console hears a sound and takes over the same conversation, with the earlier messages in front of them. If nobody picks up within 3 minutes, the visitor is asked to leave a message.',
      from: {
        file: 'index.html',
        heading: 'Questions your pages don’t answer can go to your team',
        quote: 'If they don’t cover a question, it says so and offers to take a message.',
      },
    },
    {
      question: '网页上没写的问题怎么办？',
      variants: ['答不上来怎么办？', '网页上没写的怎么办？', '可以转人工吗？'],
      answer:
        '它会告诉访客没有找到，请对方留言或者转人工。后台设成“接待中”的同事会听到提示音，点一下就能接着这段对话聊，前面的内容都看得到。超过 3 分钟没人接手，就请访客留言。',
      from: {
        file: 'zh.html',
        heading: '网页上没写的问题，可以转给你的同事',
        quote: '它只按你的网页、文档和常见问答回答，里面没有的，就告诉访客没有找到，请他留言。',
      },
    },
    {
      question: 'Does the chat window cover my page?',
      variants: ['Does the chat cover my page?', 'Does the chat hide my content?', 'Is it a popup?'],
      answer:
        'It opens as a small window in the corner, and gets lower when it would cover the sentence it has just marked. One click puts it to the side: then the page gets narrower and stays readable next to the chat. You can also put an ask box into the page. On a phone the chat fills the screen, and it closes when the visitor goes to a source.',
      from: {
        file: 'index.html',
        heading: 'As a sidebar, the chat doesn’t cover your page',
        quote:
          'When the sidebar opens, the page gets narrower and stays readable next to it, prices and buttons included.',
      },
    },
    {
      question: '对话窗口会挡住我的网页吗？',
      variants: ['会挡住正文吗？', '是弹窗吗？', '窗口会盖住页面吗？'],
      answer:
        '打开时是角落里的小窗口，如果会盖住刚标黄的那句话，它会自己变矮。点一下就能贴到右侧变成侧边栏，这时网页变窄，排在对话旁边照常能看。你也可以把提问框直接放进页面。在手机上窗口占满屏幕，访客点出处时会自动收起。',
      from: {
        file: 'zh.html',
        heading: '展开成侧边栏，对话就不会挡住网页',
        quote: '侧边栏打开时，网页会变窄，价格表和下单按钮都还看得见、点得到。',
      },
    },
    {
      question: 'How long does it take to prepare the answers?',
      variants: [
        'How long until it knows my products?',
        'How does Prep work?',
        'Do I have to write all the answers myself?',
      ],
      answer:
        'For the 6 pages of the demo shop, Prep took 10 minutes with a Qwen4 35B model on our own server: it answered 95 of 102 questions and left 7 under “Needs you”. How long your website takes depends on how much there is to read and on the model.',
      from: {
        file: 'index.html',
        heading: 'Popbell reads your website and documents, and writes your FAQ from them',
        quote: 'The shop has 6 pages, and it took 10 minutes.',
      },
    },
    {
      question: '备课要多长时间？',
      variants: ['多久能让它熟悉我的产品？', '备课是怎么做的？', '答案要我自己一条条写吗？'],
      answer:
        '6 个页面的演示商店，用我们自己服务器上的千问4 35B 备课用了 10 分钟：98 个问题备好了 92 个，剩下 6 个列在“需要你定”里。你的网站要多久，看内容有多少，也看用的模型。',
      from: {
        file: 'zh.html',
        heading: '填上网址，传几份文档，常见问答由它来写',
        quote: '演示商店有 6 个页面，98 个问题，一共用了 10 分钟。',
      },
    },
    {
      question: 'What happens when a visitor asks about prices?',
      variants: [
        'How does it collect leads?',
        'What happens at night when nobody is there?',
        'Does it ask visitors for their contact details?',
      ],
      answer:
        'It answers the question and then shows a field below the answer for an email address or a phone number. It asks once per conversation, and visitors can ignore it. What they leave is listed under “Leads” in the console next to their question, and can be posted to a Slack, Lark, DingTalk or WeCom group.',
      from: {
        file: 'index.html',
        heading:
          'When someone asks about prices or stock after hours, Popbell answers and then asks for their contact details',
        quote:
          'Below the answer there is a field for an email address or a phone number, which visitors can ignore.',
      },
    },
    {
      question: '访客问价格的时候会怎样？',
      variants: ['怎么收集线索？', '半夜有人问价，没人在怎么办？', '它会让访客留联系方式吗？'],
      answer:
        '它先照常回答，再在答案下面放一个输入框，请对方留下电话、微信或邮箱。同一段对话只主动问一次，访客不填也能接着问。留下的联系方式收在后台的“线索”里，旁边是当时问的那句话，也可以推到企业微信、飞书、钉钉或 Slack 群。',
      from: {
        file: 'zh.html',
        heading: '非工作时间有人问价格、问库存，答完就请他留个联系方式',
        quote: '答案下面有个输入框，可以留电话、微信或邮箱，不填也能接着问。',
      },
    },
    {
      question: 'Does it slow down my website?',
      variants: [
        'How big is the script?',
        'Does it affect page speed?',
        'Is the script loaded asynchronously?',
      ],
      answer:
        'Visitors see your page as soon as before, because it does not wait for the script. The script is 47 KB compressed and loads asynchronously, so it adds a little until everything has loaded.',
      from: {
        file: 'details.html',
        heading: 'Does it slow down my website?',
        quote: 'Your page appears without waiting for the script, which is 47 KB compressed.',
      },
    },
    {
      question: '会拖慢我的网站吗？',
      variants: ['脚本有多大？', '会影响网页打开速度吗？', '脚本是异步加载的吗？'],
      answer:
        '访客看到网页的时间不会变晚，因为网页不用等它。脚本压缩后 47 KB，异步加载，所以整页加载完会稍晚一点。',
      from: {
        file: 'details.zh.html',
        heading: '会拖慢我的网站吗？',
        quote: '网页照常显示，不用等这段脚本，它压缩后有 47 KB。',
      },
    },
    {
      question: 'How can I try it?',
      variants: ['Is there a demo?', 'Can I see the console?', 'Is there a test account?'],
      answer:
        'Open the [demo shop](/demo/) and ask it something. The [trial console](/try/?lang=en#/sites/demo-en/overview) shows what the owner of that shop sees: sign in as `guest` with the password `popbell-guest`. It holds example data only, and you can’t change anything.',
    },
    {
      question: '怎么试用？',
      variants: ['有演示吗', '能看看后台吗', '有测试账号吗', '试用账号是什么'],
      answer:
        '打开[演示网站](/demo/zh/)，问它一句试试。这家店的后台在[试用后台](/try/?lang=zh#/sites/demo/overview)，登录名 `guest`，密码 `popbell-guest`，里面都是示例数据，改不了内容。',
    },
    {
      question: 'Which AI models work with it?',
      variants: [
        'Which model should I use?',
        'Does it work with OpenAI?',
        'Does it work with Ollama?',
        'Can I use a local model?',
        'Do I need an API key?',
      ],
      answer:
        'Claude, and services with an OpenAI-compatible interface, such as OpenAI, DeepSeek, Gemini and Qwen. A model on your own machine works too, for example with Ollama, and then no question goes to a provider. You can add up to two models as backups. Popbell also works without a model. It then answers from your FAQ and by quoting your pages. How to connect one is in [this guide](/guides/connect-an-ai-model.html).',
    },
    {
      question: '可以接哪些大模型？',
      variants: ['支持 DeepSeek 吗', '能用本地模型吗', '必须要 API 密钥吗', '支持哪些模型', '要用什么模型'],
      answer:
        'Claude，以及兼容 OpenAI 接口的服务，例如 DeepSeek、通义千问、OpenAI 和 Gemini。用 Ollama 等跑在自己机器上的模型也可以，这时提问不会发给别人。还可以再加两个备用模型。不接大模型也能用，它会用写好的常见问答和网页原文来回答。怎么接，见[这一篇](/guides/connect-an-ai-model.zh.html)。',
    },
    {
      question: 'Does it work with WordPress, Shopify or other website builders?',
      variants: [
        'How do I add it to WordPress?',
        'Can I use it on Shopify?',
        'Does it work with my CMS?',
        'Can I use it with React?',
        'Which websites does it work with?',
      ],
      answer:
        'Yes, wherever you can add a script to all pages. Most website builders have a field for that, called something like “custom code” or “footer scripts”. There are guides for [WordPress](/guides/wordpress-ai-chatbot.html), [Shopify](/guides/shopify-ai-chatbot.html) and [React, Next.js and Vue](/guides/react-nextjs-vue-chat.html). You can also share it as a standalone chat link or QR code, or add it to iOS, Android, HarmonyOS apps and WeChat mini programs.',
    },
    {
      question: '支持 WordPress、Shopify 这类建站工具吗？',
      variants: [
        'WordPress 怎么装',
        'Shopify 能用吗',
        '我的网站是 WordPress 做的能用吗',
        '用什么做的网站都能装吗',
        'React 或 Vue 的网站能用吗',
      ],
      answer:
        '能在所有页面上加一段脚本的网站都可以用。多数建站工具里有“自定义代码”或“页脚代码”这样的地方，把那一行贴进去就行。具体步骤见 [WordPress](/guides/wordpress-ai-chatbot.zh.html)、[Shopify](/guides/shopify-ai-chatbot.zh.html) 和 [Vue、React](/guides/react-nextjs-vue-chat.zh.html) 的指南。没有网站，也可以单独开一个聊天页，发链接或二维码，或者接进微信小程序和 iOS、Android、鸿蒙 App。',
    },
    {
      question: 'Can an AI agent manage it for me?',
      variants: [
        'Who looks after it every week?',
        'Can an AI agent run the console?',
        'Is there an API for the console?',
        'Can I use it with my own AI agent?',
        'Does Popbell have API keys?',
      ],
      answer:
        'Yes, with an API key that you make in the console. Your agent can then upload material and start Prep, add missing answers, and report how many questions and leads there were. The agent isn’t part of Popbell: you bring your own, and any that can send HTTP requests will do. You choose the role of the key, the addresses it works from and its end date. How to set it up is in [this guide](/guides/let-an-ai-agent-run-it.html).',
      from: {
        file: 'index.html',
        heading: 'Your own AI agent can do the weekly work in the console, with an API key',
        quote:
          'The agent isn’t part of Popbell: you bring your own, and any that can send HTTP requests will do.',
      },
    },
    {
      question: '能让 AI 智能体替我打理后台吗？',
      variants: [
        '每周谁来打理？',
        '可以用 Agent 管理后台吗',
        '后台有 API 吗',
        '能接我自己的智能体吗',
        '有没有 API 密钥',
      ],
      answer:
        '可以，在后台开一个 API 密钥交给它就行。智能体能上传资料、开始备课，给没答上的问题补答案，也能汇报问了多少、来了几条线索。智能体不是 Popbell 自带的，用你自己的，只要它能发 HTTP 请求。密钥是什么角色、从哪些地址能用、什么时候到期，都由你定。做法见[这一篇](/guides/let-an-ai-agent-run-it.zh.html)。',
      from: {
        file: 'zh.html',
        heading: '每周要打理的事，开一个 API 密钥，就能交给你的 AI 智能体',
        quote: '智能体不是 Popbell 自带的，用你自己的就行，只要它能发 HTTP 请求。',
      },
    },
    {
      question: 'What can an API key not do?',
      variants: [
        'Is it safe to give an AI agent an API key?',
        'What happens if the API key is stolen?',
        'How do I revoke an API key?',
      ],
      answer:
        'It can’t make or change API keys, change passwords or touch owner accounts, and it never allows more than the account that made it. You can limit it to certain addresses and let it end on a date. “Activity” lists changed settings, content that was added, changed or deleted, and exports, but not what was only read. If a key may be in the wrong hands, revoke it in the console: the next request is refused.',
      from: {
        file: 'details.html',
        heading: 'With an API key, an AI agent can do almost everything a person does in the console',
        quote: 'Making and changing API keys, changing passwords, and everything about owner accounts.',
      },
    },
    {
      question: 'API 密钥不能做什么？',
      variants: ['把 API 密钥给智能体安全吗', 'API 密钥泄露了怎么办', '怎么撤销 API 密钥'],
      answer:
        '不能新建和修改 API 密钥，不能改密码，也动不了管理员账户，权限不会超过开它的那个账户。可以限定从哪些地址能用，也可以定一个到期的日子。用它改过的设置，加了、改了和删了的内容，导出过什么，“操作记录”里都有，只是看过的不记。怀疑泄露了，就在后台撤销，下一次请求就会被拒绝。',
      from: {
        file: 'details.zh.html',
        heading: '有了 API 密钥，AI 智能体能做后台里的大部分事',
        quote: '新建和修改 API 密钥，改密码，以及和管理员账户有关的一切。',
      },
    },
    {
      question: 'Is there a mobile app for the support team?',
      variants: ['Is there an app for agents?', 'Can my staff reply from their phones?'],
      answer:
        'No. Your team works in the console in a browser, which also opens on a phone. But phones stop pages in the background, so nobody hears a waiting visitor while another app is open. New leads and messages can be sent to your group chat.',
    },
    {
      question: '客服有手机 App 吗？',
      variants: ['有没有手机app给客服用', '客服能用手机回复吗', '客服端有 App 吗'],
      answer:
        '没有。客服在浏览器里用后台接待，手机浏览器也能打开。不过手机会让后台的网页停下来，切到别的 App 以后就听不到提示音了。新的线索和留言可以通知到你们的群里。',
    },
    {
      question: 'Can it run on several servers?',
      variants: [
        'Does it scale to several machines?',
        'Can it handle a website with a million visitors?',
        'Does it support a cluster?',
      ],
      answer:
        'No, Popbell runs on a single server. For a website with so many visitors that several machines have to share the work, it is not the right choice.',
      from: {
        file: 'details.html',
        heading: 'When is it not the right choice?',
        quote:
          'It also runs on a single server, so it isn’t meant for websites with so many visitors that several machines have to share the work.',
      },
    },
    {
      question: '能部署在多台服务器上吗？',
      variants: ['支持集群吗', '访问量很大能扛住吗', '能不能几台机器分担'],
      answer: '不能，Popbell 只能在一台服务器上运行。访问量大到要几台机器分担的网站，不适合用它。',
      from: {
        file: 'details.zh.html',
        heading: '什么情况不适合用？',
        quote: '它目前只能在一台服务器上运行，访问量大到要几台机器分担的网站不适合。',
      },
    },
    {
      question: 'What does the setup service cost?',
      variants: [
        'I would like you to set it up for me. What does that cost?',
        'Can you set it up for me?',
        'Can you install it for me?',
        'How much is the installation service?',
      ],
      answer:
        'That depends on your website: how much there is to read, and whether you want an app, a WeChat mini program or a group chat connected. Leave your website address and contact details. We’ll look at your site and then tell you what it costs. Nothing starts until you agree.',
      from: {
        file: 'index.html',
        heading: 'If you’d rather not install it yourself, we can do it for you',
        quote: 'We’ll look at your site and tell you what we would do and what it costs.',
      },
    },
    {
      question: '代装怎么收费？',
      variants: ['我想请你们代装，费用怎么算？', '能请你们代装吗？', '可以帮我装吗', '请你们安装要多少钱'],
      answer:
        '看你的网站有多少内容，以及要不要接 App、微信小程序和群通知。留下网址和联系方式，我们先看过你的网站，再告诉你要做哪些事、收多少钱，你同意了才开始。',
      from: {
        file: 'zh.html',
        heading: '不想自己动手，可以请我们代装',
        quote: '留下网址和联系方式，我们先看你的网站，再告诉你要做哪些事、收多少钱，你同意了才开始。',
      },
    },
    {
      question: 'Do you host it for me? Is there a cloud version?',
      variants: ['Is there a SaaS version?', 'Do I need my own server?'],
      answer:
        'Not at the moment. Popbell runs on your own server. If you would rather not install it yourself, we can set it up for you. Leave your contact details, and we’ll look at your website first.',
    },
    {
      question: '有云端版本吗，能不能不用自己的服务器？',
      variants: ['有 SaaS 版吗', '可以托管吗', '一定要有服务器吗'],
      answer:
        '现在没有，Popbell 装在你自己的服务器上。不想自己动手的话，可以请我们代装：留下联系方式，我们先看过你的网站再答复你。',
    },
    {
      question: 'Can I remove the name Popbell from the chat window?',
      variants: ['Is white label possible?', 'Can I hide the branding?', 'Can I change the logo and colors?'],
      answer:
        'Yes. A switch under “Appearance” in the console turns it off, at no charge. Title, color, position and greeting are up to you as well.',
    },
    {
      question: '能去掉窗口下面的 Popbell 字样吗？',
      variants: ['可以去掉品牌吗', '能改成我们自己的牌子吗', '颜色和名字能改吗'],
      answer:
        '可以。后台的“外观”里有一个开关，关掉就不显示，不另外收费。标题、颜色、位置和欢迎语也都由你定。',
    },
    {
      question: 'Where is the data stored?',
      variants: [
        'Where does my visitors’ data go?',
        'What happens to my visitors’ data?',
        'Is visitor data sent to third parties?',
        'How does privacy work?',
      ],
      answer:
        'Conversations, leads and the knowledge base stay on your own server. If you connect an AI model, each question goes to the provider you chose together with matching passages and the last few messages. Email addresses, card numbers and usual phone number formats are masked first, while names and postal addresses are not. With a model on your own machine, Popbell sends no question to anybody. If you give an AI agent an API key, what it reads goes to its own model.',
      from: {
        file: 'index.html',
        heading:
          'Conversations are stored on your own server, and phone numbers and email addresses are masked before an AI model gets them',
        quote: 'The knowledge base, conversations and leads are in one SQLite file on your server.',
      },
    },
    {
      question: '数据存在哪里？',
      variants: ['访客的数据会传到哪里？', '数据安全吗？', '隐私怎么保护？'],
      answer:
        '对话、线索和知识库都存在你自己的服务器上。接了大模型以后，访客的问题、相关的几段原文和最近几句对话会发给你选的服务商；手机号、邮箱、银行卡号和身份证号会先遮住，姓名和地址不会。接自己机器上的模型，Popbell 就不会把提问发给别人。如果给 AI 智能体开了 API 密钥，它读到的内容会发给它自己用的模型。',
      from: {
        file: 'zh.html',
        heading: '对话存在你自己的服务器上，手机号和邮箱先遮住，再发给大模型',
        quote: '知识库、对话和线索都在你服务器上的一个 SQLite 文件里。',
      },
    },
    {
      question: 'How long are conversations kept?',
      variants: ['When is the data deleted?', 'How long is the data stored?'],
      answer:
        'Conversations and leads are deleted after 90 days, unless you set another number of days under “Settings › Privacy”. A visitor who chooses “New conversation” deletes the old one right away. More is in the [guide about visitor data](/guides/where-visitor-data-goes.html).',
    },
    {
      question: '对话保留多久？',
      variants: ['数据多久删除', '聊天记录存多长时间'],
      answer:
        '对话和线索默认 90 天后自动删除，天数在“设置 › 隐私”里改。访客点“新对话”，原来那段马上就删掉。更多的在[访客数据的指南](/guides/where-visitor-data-goes.zh.html)里。',
    },
    {
      question: 'How do I update Popbell?',
      variants: ['How do I upgrade it?', 'How do I update?', 'How do updates work?'],
      answer:
        'Run `./start.sh backup` in the folder of Popbell, then `git pull` and `./start.sh`. It starts again with the options you chose at first, and visitors have to wait a few seconds. Updates don’t install themselves. The steps are in the [installation guide](/guides/install-on-your-server.html).',
    },
    {
      question: '怎么升级？',
      variants: ['怎么更新 Popbell', '怎么升级到新版本', '会自动更新吗'],
      answer:
        '在 Popbell 的目录里先运行 `./start.sh backup`，再运行 `git pull` 和 `./start.sh`。它按第一次的选项重新启动，中断几秒钟。升级要自己来做，不会自动更新。步骤在[安装指南](/guides/install-on-your-server.zh.html)里。',
    },
    {
      question: 'Can it look up orders?',
      variants: ['Can it change an order?', 'Can it track a parcel?', 'Does it know the order status?'],
      answer:
        'No. It answers from your text and can’t look up, place or change an order, or track a parcel. You can write an answer for these questions as an FAQ, for example that the tracking link is in the shipping confirmation.',
      from: {
        file: 'details.html',
        heading: 'When is it not the right choice?',
        quote: 'It can’t place or change an order, or track a parcel.',
      },
    },
    {
      question: '能查订单吗？',
      variants: ['能查物流吗', '能改订单吗', '能帮访客下单吗'],
      answer:
        '不能。它按你写的内容回答，查不了订单和物流，也不能下单、改订单。这类问题可以写一条常见问答，比如告诉访客物流链接在发货通知里。',
      from: {
        file: 'details.zh.html',
        heading: '什么情况不适合用？',
        quote: '它只回答问题，不能替访客下单、改订单或者查物流。',
      },
    },
    {
      question: 'What if somebody floods it with questions?',
      variants: ['How do I stop abuse?', 'What if a bot spams the chat?', 'Can someone run up my AI bill?'],
      answer:
        'There are limits for each conversation, each IP address and the whole website, and the AI model has a limit per day that you set. A script can’t be kept out completely. In the worst case it uses up the limit of that day, and visitors get FAQ answers and quotes from your pages until the next one. How to set the limits is in [this guide](/guides/stop-abuse-and-limit-costs.html).',
      from: {
        file: 'details.html',
        heading: 'What if somebody floods it with questions?',
        quote: 'In the worst case, a script uses up that day’s limit.',
      },
    },
    {
      question: '有人恶意刷怎么办？',
      variants: ['怎么防止被刷', '被人刷 token 怎么办', '会不会被刷爆费用'],
      answer:
        '每段对话、每个 IP 和整个网站都有次数限制，大模型每天的用量上限由你来定。用脚本刷很难完全挡住，最坏的情况是当天的额度被刷完，恢复之前访客只能看到常见问答和网页原文。怎么设，见[这一篇](/guides/stop-abuse-and-limit-costs.zh.html)。',
      from: {
        file: 'details.zh.html',
        heading: '有人恶意刷怎么办？',
        quote:
          '用脚本来提问很难完全挡住，不过每段对话、每个 IP 和整个网站都有次数限制，大模型每天的用量也有上限。',
      },
    },
    {
      question: 'The chat button does not appear. What can I do?',
      variants: ['Why is there no chat button?', 'The button does not show up', 'Chat button missing'],
      answer:
        'Press “Check” under “Channels” in the console, which names the reason in most cases. Usually the address of the website is missing under “Allowed websites”, a Content Security Policy blocks the script, or the website has HTTPS and Popbell doesn’t. What to do about each is in [this guide](/guides/add-ai-chat-to-your-website.html).',
    },
    {
      question: '看不到聊天按钮怎么办？',
      variants: ['按钮不显示怎么办', '装好了没有按钮', '聊天按钮不出现'],
      answer:
        '在后台的“接入”里点“检查”，多数时候会直接说出原因。常见的有三种：网址没有加进“允许使用的网站”；网站的内容安全策略（CSP）拦下了脚本；网站是 HTTPS，Popbell 却不是。怎么改，见[这一篇](/guides/add-ai-chat-to-your-website.zh.html)。',
    },
    {
      question: 'Where is the source code?',
      variants: ['Is it on GitHub?', 'What license does it have?', 'Is it really open source?'],
      answer: `On GitHub: ${REPOSITORY}, under the MIT license. You may use, change and sell it, also in commercial projects.`,
    },
    {
      question: '源代码在哪里？',
      variants: ['在 GitHub 上吗', '用的什么许可证', '真的开源吗', '可以商用吗'],
      answer: `在 GitHub 上：${REPOSITORY}，按 MIT 许可公开。可以用、可以改，也可以用在商业项目里。`,
    },
  ],
};
