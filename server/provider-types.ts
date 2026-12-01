import type { Attachment, Model, ProviderInfo, ProviderSettings } from '../src/domain.ts';

export interface Generation {
  model: string;
  reasoning: string;
  instructions: string;
  transcript: string;
  latest: string;
  previousSpeaker?: string;
  phase: string;
  length: number;
  images: Attachment[];
  signal: AbortSignal;
  onText: (part: string) => void;
}
export interface Tokens { inputTokens?: number; outputTokens?: number }
export interface Adapter {
  status(settings: ProviderSettings): Promise<Partial<ProviderInfo> & { models: Model[]; ready: boolean; message: string }>;
  generate(settings: ProviderSettings, request: Generation): Promise<Tokens>;
}
type ErrorCode = 'auth' | 'quota' | 'network' | 'timeout' | 'configuration' | 'response';
export class ProviderError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.code = code; }
}
export function token(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 100000000 ? value : undefined;
}
export function fetchError(status: number) {
  if (status === 401 || status === 403) return new ProviderError('auth', 'Authentication or account access was rejected.');
  if (status === 402 || status === 429) return new ProviderError('quota', 'Provider usage limit reached. Calls are paused for this provider.');
  if (status >= 500) return new ProviderError('network', 'The provider is temporarily unavailable.');
  return new ProviderError('configuration', 'The provider rejected this request (HTTP ' + status + '). Check the selected model and endpoint.');
}
