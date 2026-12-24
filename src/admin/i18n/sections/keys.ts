/** Texts of one part of the console. Both languages have the same shape. */
export const keysZh = {
  intro: 'AI 智能体（Agent）或脚本拿着 API 密钥，就能代替人使用后台：备课、维护知识库、查看运营数据。',
  guide: '给智能体看的操作指南',
  create: '创建密钥',
  empty: '还没有 API 密钥',
  emptyBody:
    '先为智能体创建一个密钥，只给它需要的权限。创建后会得到一段说明，连同密钥交给智能体，它就能开始工作。接入大模型用的密钥不在这里，在“大模型”页面填写。',

  colName: '密钥',
  colRole: '角色',
  colAddresses: '允许的地址',
  colEnds: '到期',
  colUsed: '最近使用',
  hint: (last: string) => `末四位 ${last}`,
  anywhere: '不限',
  more: (n: number) => `还有 ${n} 个`,
  noEnd: '长期有效',
  unused: '还没用过',
  from: (address: string) => `来自 ${address}`,
  expired: '已过期',
  creatorOff: '创建者账户不可用',

  createTitle: '创建 API 密钥',
  name: '名称',
  nameHint: '写清楚谁在用、做什么，例如“夜间备课”。操作记录里会显示这个名称。',
  roleNotes: {
    owner:
      '几乎什么都能改，包括网站设置、大模型和删除网站。很少需要。密钥、密码和管理员账户仍然只能由人处理。',
    editor: '备课，维护知识库，查看数据、对话和留言，也可以回复访客。',
    agent: '查看数据、对话和留言，也可以回复访客。不能改知识库。',
  },
  addresses: '允许的 IP 地址',
  addressesHint:
    '每行一个，或用逗号分开。可以写单个地址，如 203.0.113.7，也可以写网段，如 203.0.113.0/24。要填智能体所在机器的地址，不是你这个浏览器的。',
  addressWrong: (text: string) =>
    `“${text}”不是 IP 地址或网段。请写成 203.0.113.7、203.0.113.0/24 或 2001:db8::/32 这样。`,
  addressesMany: (max: number) => `最多填 ${max} 个。相邻的地址可以合成一个网段。`,
  addressesNone: '没有填地址，这个密钥在任何地方都能用。万一泄露，拿到它的人也能用。',
  thisBrowser: (address: string) => `这个浏览器的地址是 ${address}`,
  addThis: '填入这个地址',
  added: '已填入',
  addressInside:
    '服务器看到的是内网地址，可能分不清访问者来自哪里。用地址限制密钥之前，先到“接入”的“服务器”里检查反向代理。',
  ends: '有效期',
  endOptions: { '30': '30 天', '90': '90 天', '365': '365 天', none: '长期' },
  endsOn: (day: string) => `${day}到期，之后密钥不再能用。`,
  endsNever: '一直能用，直到有人撤销它。',
  passwordHint: '密钥能代替人操作后台，所以要先确认是你本人。',
  run: '创建',
  tooMany: '已经有 50 个密钥了。先撤销不再用的，再创建新的。',

  madeTitle: (name: string) => `“${name}”的密钥`,
  once: '现在就把密钥保存好，它只显示这一次。服务器不保存原文，丢了只能创建新的密钥来代替。',
  copyKey: '复制密钥',
  copyText: '复制说明',
  handover: '给智能体的说明',
  handoverBody:
    '把密钥放进智能体运行环境的环境变量 POPBELL_API_KEY，再把下面这段话发给智能体。这段话里没有密钥，可以放进提示词。',
  handoverText: (server: string, guide: string) =>
    `请通过 API 维护网站的客服助手 Popbell。\n服务器：${server}\n操作指南：${guide}\n动手之前，先把操作指南完整读一遍。\nAPI 密钥在环境变量 POPBELL_API_KEY 里。只把它发给上面这台服务器，不要显示出来，也不要写进文件或回复。`,
  localOnly:
    '这个地址只有你的电脑能打开。智能体在别的机器上运行时，要先把 POPBELL_PUBLIC_URL 设为它能访问的地址。',
  saved: '密钥已保存好',
  closeTitle: '密钥保存好了吗？',
  closeBody: '离开后不会再显示这个密钥。没有保存的话，只能创建新的来代替。',
  closeConfirm: '已保存，离开',

  manage: (name: string) => `管理密钥“${name}”`,
  createdBy: (name: string, day: string) => `${name} 在${day}创建`,
  fixed: '角色和有效期不能改。需要改时，创建新的密钥，再撤销这一个。',
  expiredNote: '这个密钥已经过期，不能再用。还需要的话，请创建新的密钥。',
  creatorNote: (name: string) =>
    `这个密钥现在不能用，因为创建它的账户“${name}”已停用或还没加入。账户恢复正常后，密钥也会恢复。`,
  revoke: '撤销密钥',
  revokeTitle: (name: string) => `撤销密钥“${name}”？`,
  revokeBody: (used: string | null) =>
    `${used ? `上次使用：${used}。` : '它还没有被用过。'}撤销后，用它的智能体或脚本会立即被拒绝。撤销不能恢复，还要用的话只能创建新的密钥。用它做过的改动会保留。`,
  revokeExpired: '它已经过期，本来就不能用了。撤销后，它会从列表里消失。用它做过的改动会保留。',
  revoked: '已撤销',
};

export const keysEn: typeof keysZh = {
  intro:
    'With an API key, an AI agent or a script uses this console in place of a person: it runs Prep, looks after the knowledge base and reads the figures.',
  guide: 'Guide for AI agents',
  create: 'Create a key',
  empty: 'No API keys yet',
  emptyBody:
    'Start by creating a key for your AI agent, with no more rights than it needs. You then get a short text to hand over together with the key, and the agent can begin. The key of your AI model does not belong here but on the page “AI model”.',

  colName: 'Key',
  colRole: 'Role',
  colAddresses: 'Allowed addresses',
  colEnds: 'Ends',
  colUsed: 'Last used',
  hint: (last) => `ends in ${last}`,
  anywhere: 'Any',
  more: (n) => `and ${n} more`,
  noEnd: 'No end',
  unused: 'Never',
  from: (address) => `from ${address}`,
  expired: 'Expired',
  creatorOff: 'Creator inactive',

  createTitle: 'Create an API key',
  name: 'Name',
  nameHint: 'Say who uses it and what for, such as “Night shift prep”. The activity list shows this name.',
  roleNotes: {
    owner:
      'Can change nearly everything, including settings, the AI model and whole websites. Seldom needed. Keys, passwords and owner accounts stay with people.',
    editor:
      'Runs Prep and looks after the knowledge base. Also reads figures, conversations and messages, and can reply to visitors.',
    agent:
      'Reads figures, conversations and messages, and can reply to visitors. Cannot change the knowledge base.',
  },
  addresses: 'Allowed IP addresses',
  addressesHint:
    'One per line, or separated by commas: single addresses such as 203.0.113.7 or networks such as 203.0.113.0/24. Enter the address of the machine where the agent runs, not the one of this browser.',
  addressWrong: (text) =>
    `“${text}” is not an IP address or network. Write it like 203.0.113.7, 203.0.113.0/24 or 2001:db8::/32.`,
  addressesMany: (max) =>
    `There is room for ${max}. Addresses next to each other can be written as one network.`,
  addressesNone:
    'Without an address, this key works from anywhere. If it leaks, whoever finds it can use it.',
  thisBrowser: (address) => `This browser has the address ${address}`,
  addThis: 'Add this address',
  added: 'Added',
  addressInside:
    'The server sees an internal address here, so it may not know where requests really come from. Check the reverse proxy under “Channels”, “Server”, before you rely on allowed addresses.',
  ends: 'Valid for',
  endOptions: { '30': '30 days', '90': '90 days', '365': '365 days', none: 'No end' },
  endsOn: (day) => `The key stops working on ${day}.`,
  endsNever: 'The key works until somebody revokes it.',
  passwordHint: 'A key can act in place of a person, so confirm that it is you.',
  run: 'Create the key',
  tooMany: 'There are 50 keys already. Revoke one that is no longer used, then create the new one.',

  madeTitle: (name) => `The key “${name}”`,
  once: 'Save the key now, because it is shown only this once. The server does not keep it. If it gets lost, only a new key can replace it.',
  copyKey: 'Copy the key',
  copyText: 'Copy the text',
  handover: 'Instructions for the AI agent',
  handoverBody:
    'Put the key into the environment variable POPBELL_API_KEY where the agent runs. Then give the agent this text. The key is not in it, so it can go into a prompt.',
  handoverText: (server, guide) =>
    `Look after Popbell, the support assistant of our website, through its API.\nServer: ${server}\nGuide: ${guide}\nRead the whole guide before you do anything.\nThe API key is in the environment variable POPBELL_API_KEY. Send it only to the server above. Do not print it, and do not write it into files or replies.`,
  localOnly:
    'Only your own computer can open this address. If the agent runs on another machine, first set POPBELL_PUBLIC_URL to an address that it can reach.',
  saved: 'I have saved the key',
  closeTitle: 'Have you saved the key?',
  closeBody:
    'It is not shown again after you leave. If you have not saved it, only a new key can replace it.',
  closeConfirm: 'Saved, leave',

  manage: (name) => `Manage the key ${name}`,
  createdBy: (name, day) => `Created by ${name} on ${day}`,
  fixed: 'The role and the end cannot be changed. For that, create a new key and revoke this one.',
  expiredNote: 'This key has expired and no longer works. Create a new one if it is still needed.',
  creatorNote: (name) =>
    `This key does not work at present, because the account of ${name}, who created it, is disabled or has not joined yet. It works again as soon as the account does.`,
  revoke: 'Revoke the key',
  revokeTitle: (name) => `Revoke the key “${name}”?`,
  revokeBody: (used) =>
    `${used ? `It was last used ${used}.` : 'It has never been used.'} Whatever uses it is refused from now on. This cannot be undone; only a new key gives access again. Changes made with the key stay.`,
  revokeExpired:
    'It has expired, so nothing can use it any more. It disappears from this list. Changes made with the key stay.',
  revoked: 'Revoked',
};
