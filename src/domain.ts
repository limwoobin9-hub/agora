export const MODES = ['Group Chat', 'Independent', 'Discussion', 'Debate', 'Collaboration', 'Cross Review', 'Spectator', 'Auto', 'Manual'] as const;
export type Mode = typeof MODES[number];
export const PROVIDERS = ['mock', 'codex', 'openai', 'anthropic', 'gemini', 'deepseek', 'qwen', 'ollama', 'compatible', 'custom'] as const;
export type ProviderId = typeof PROVIDERS[number];
export const PROVIDER_NAMES: Record<ProviderId, string> = {
  mock: 'Mock Provider', codex: 'OpenAI Codex', openai: 'OpenAI API', anthropic: 'Anthropic Claude',
  gemini: 'Google Gemini', deepseek: 'DeepSeek', qwen: 'Qwen', ollama: 'Ollama', compatible: 'OpenAI-compatible', custom: 'Custom gateway',
};
export const TONES = ['mint', 'violet', 'blue', 'sand', 'rose'] as const;
export type Tone = typeof TONES[number];
export const FAILURES = ['none', 'network', 'auth', 'quota', 'timeout'] as const;
export type Failure = typeof FAILURES[number];

export interface Participant {
  id: string; name: string; role: string; personality: string; prompt: string; language: string;
  provider: ProviderId; model: string; reasoning: string; tone: Tone; avatar: string;
  priority: number; limit: number; length: number; autoSpeak: boolean; autoRoute: boolean; pinModel: boolean; pinReasoning: boolean;
}
export interface Limits {
  calls: number; rounds: number; parallel: number; timeout: number; retries: number; context: number; continuous: boolean;
}
export interface Room {
  id: string; name: string; purpose: string; mode: Mode; parallel: boolean; favorite: boolean;
  paused: boolean; participants: Participant[]; limits: Limits; createdAt: string; updatedAt: string; branchedFrom?: string;
}
export interface Attachment {
  id?: string; chunks?: number; pages?: number;
  name: string; mime: string; size: number; text?: string; image?: string; partial?: boolean;
}
export interface StoredAttachment extends Attachment {
  id: string; chunks: number;
}
export interface Message {
  id: string; roomId: string; authorId: string; name: string; tone: Tone; avatar?: string; text: string; createdAt: string;
  replyTo?: string; sourceId?: string; status: 'complete' | 'streaming' | 'stopped' | 'failed'; provider?: ProviderId;
  model?: string; reasoning?: string; route?: string; attachments: Attachment[]; error?: string; edited?: boolean;
  phase?: string; runId?: string;
}
export interface Usage {
  id: string; roomId: string; messageId?: string; provider: ProviderId; participant: string; model: string; reasoning: string;
  reason: string; createdAt: string; outcome: 'running' | 'complete' | 'stopped' | 'failed';
  inputTokens?: number; outputTokens?: number; error?: string; kind: 'answer' | 'router';
}
export interface Model {
  id: string; tier: 'light' | 'standard' | 'advanced'; reasoning: string[]; contextTokens?: number;
}
export interface ProviderSettings {
  enabled: boolean; consent: boolean; endpoint: string; models: Model[]; scenario: Failure;
}
export interface ProviderInfo {
  id: ProviderId; name: string; method: string; message: string; ready: boolean; installed?: boolean; executable?: boolean;
  auth: 'verified' | 'required' | 'unknown' | 'none'; streaming: boolean; images: boolean; files: string; limits: string;
  models: Model[]; settings: ProviderSettings;
  remaining?: { primaryUsedPercent?: number; secondaryUsedPercent?: number };
}
export interface Preferences {
  theme: 'light' | 'dark' | 'system'; router: 'rules' | 'model'; routerModel: string; routerProvider: ProviderId;
  promote: boolean; left: number; right: number; hideLeft: boolean; hideRight: boolean;
}
export interface SendInput {
  text: string; replyTo?: string; targets?: string[]; attachments: Attachment[];
}

export type SendRequest = Omit<SendInput, 'attachments'> & { attachments: ({ id: string } | Attachment)[] };

export const DEFAULT_LIMITS: Limits = { calls: 4, rounds: 3, parallel: 2, timeout: 45, retries: 1, context: 16000, continuous: false };
export const DEFAULT_PREFS: Preferences = { theme: 'light', router: 'rules', routerModel: '', routerProvider: 'mock', promote: true, left: 248, right: 296, hideLeft: false, hideRight: false };
export const MOCK_MODELS: Model[] = [
  { id: 'mock-swift', tier: 'light', reasoning: ['low', 'medium'] },
  { id: 'mock-balanced', tier: 'standard', reasoning: ['low', 'medium', 'high'] },
  { id: 'mock-deep', tier: 'advanced', reasoning: ['medium', 'high'] },
];
export const MODE_HELP: Record<Mode, string> = {
  'Group Chat': 'Selected participants build on the conversation.',
  Independent: 'Each participant answers without seeing the other answers in this turn.',
  Discussion: 'Participants respond in sequence, with a bounded follow-up when enabled.',
  Debate: 'Alternating participants make a case and challenge it.',
  Collaboration: 'Participants plan, contribute and synthesize in sequence.',
  'Cross Review': 'One participant drafts and the next reviews the draft.',
  Spectator: 'Participants continue a bounded exchange after a starting prompt.',
  Auto: 'The router selects contributors and a conversation strategy.',
  Manual: 'Select participants or mention them in the order they should speak.',
};

export function makeParticipant(id: string, name = 'New participant', tone: Tone = 'mint'): Participant {
  return {
    id, name, role: 'Contributor', personality: '', prompt: '', language: '', provider: 'mock',
    model: 'mock-balanced', reasoning: 'medium', tone, avatar: '', priority: 0, limit: 1,
    length: 1200, autoSpeak: true, autoRoute: false, pinModel: false, pinReasoning: false,
  };
}
