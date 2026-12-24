import type { AdminLlm, LlmProviderKind } from '../../shared/api.ts';

export type PresetId = 'none' | 'same' | 'anthropic' | 'deepseek' | 'gemini' | 'qwen' | 'ollama' | 'custom';
type ModelNote = 'recommended' | 'strongest' | 'balanced' | 'fastest' | 'fast' | 'images' | 'local';

export interface Preset {
  id: PresetId;
  provider: LlmProviderKind;
  baseUrl: string;
  /** For answering visitors. The first one is filled in; any other name can be typed. */
  models: { name: string; note?: ModelNote }[];
  /** For prep, where nobody waits. */
  prepModels: { name: string; note?: ModelNote }[];
  needsKey: boolean;
  embedding?: string;
}

const nothing: Omit<Preset, 'id'> = {
  provider: 'none',
  baseUrl: '',
  models: [],
  prepModels: [],
  needsKey: false,
};

const SERVICES: Preset[] = [
  {
    id: 'anthropic',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    models: [
      { name: 'claude-opus-5-6', note: 'strongest' },
      { name: 'claude-sonnet-5-6', note: 'balanced' },
      { name: 'claude-haiku-5-5', note: 'fastest' },
    ],
    prepModels: [
      { name: 'claude-opus-5-6', note: 'recommended' },
      { name: 'claude-fable-5-2', note: 'strongest' },
      { name: 'claude-sonnet-5-6', note: 'balanced' },
    ],
    needsKey: true,
  },
  {
    id: 'deepseek',
    provider: 'openai',
    baseUrl: 'https://api.deepseek.com',
    models: [
      { name: 'deepseek-flash', note: 'fast' },
      { name: 'deepseek-v4-pro', note: 'strongest' },
    ],
    prepModels: [
      { name: 'deepseek-v4-pro', note: 'strongest' },
      { name: 'deepseek-flash', note: 'images' },
    ],
    needsKey: true,
  },
  {
    id: 'gemini',
    provider: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: [
      { name: 'gemini-3.5-flash-lite', note: 'fastest' },
      { name: 'gemini-helium', note: 'balanced' },
    ],
    prepModels: [
      { name: 'gemini-4-carbon', note: 'strongest' },
      { name: 'gemini-helium', note: 'balanced' },
    ],
    needsKey: true,
    embedding: 'gemini-embedding-2',
  },
  {
    id: 'qwen',
    provider: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: [
      { name: 'qwen-plus', note: 'balanced' },
      { name: 'qwen-flash', note: 'fast' },
    ],
    prepModels: [
      { name: 'qwen4-max', note: 'strongest' },
      { name: 'qwen3.7-plus', note: 'balanced' },
    ],
    needsKey: true,
    embedding: 'text-embedding-v4',
  },
  {
    id: 'ollama',
    provider: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    models: [{ name: 'qwen3:8b', note: 'local' }],
    prepModels: [{ name: 'qwen4:35b-a3b', note: 'local' }],
    needsKey: false,
    embedding: 'bge-m3',
  },
  { ...nothing, id: 'custom', provider: 'openai' },
];

/** For the model that answers visitors. */
export const PRESETS: Preset[] = [{ ...nothing, id: 'none' }, ...SERVICES];
/** For the model that prepares the knowledge base. */
export const PREP_PRESETS: Preset[] = [{ ...nothing, id: 'same' }, ...SERVICES];

export const presetById = (id: PresetId): Preset => [...PREP_PRESETS, ...PRESETS].find((p) => p.id === id)!;

export function originOf(url: string): string {
  return URL.canParse(url.trim()) ? new URL(url.trim()).origin : '';
}

/** Alibaba Cloud has one address for each region, and newer ones that begin with the id of a workspace. */
const QWEN = /^https:\/\/(?:dashscope(?:-[a-z]+)?|[\w-]+\.[a-z0-9-]+\.maas)\.aliyuncs\.com$/;

/** Finds the preset behind saved settings. */
export function presetOf(llm: Pick<AdminLlm, 'provider' | 'baseUrl'>): PresetId {
  if (llm.provider !== 'openai') return llm.provider;
  const origin = originOf(llm.baseUrl);
  if (/:11434$/.test(origin)) return 'ollama';
  if (QWEN.test(origin)) return 'qwen';
  return (
    SERVICES.find((p) => p.provider === 'openai' && p.baseUrl && originOf(p.baseUrl) === origin)?.id ??
    'custom'
  );
}
