import { setTimeout as delay } from 'node:timers/promises';
import { MOCK_MODELS, PROVIDER_NAMES } from '../src/domain.ts';
import type { Model, ProviderId, ProviderInfo, ProviderSettings } from '../src/domain.ts';
import type { Store } from './store.ts';
import { codexAdapter } from './codex.ts';
import type { Adapter, Generation, Tokens } from './provider-types.ts';
import { fetchError, ProviderError, token } from './provider-types.ts';

type RemoteId = Exclude<ProviderId, 'mock' | 'codex'>;
// Provider responses are streamed JSON from trusted configured endpoints.
type ProviderJSON = any;
interface RemoteSpec { base: string; key?: string; protocol: 'openai' | 'anthropic' | 'gemini' | 'ollama'; images: boolean; }
const remotes: Record<RemoteId, RemoteSpec> = {
  openai: { base: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY', protocol: 'openai', images: true },
  anthropic: { base: 'https://api.anthropic.com/v1', key: 'ANTHROPIC_API_KEY', protocol: 'anthropic', images: true },
  gemini: { base: 'https://generativelanguage.googleapis.com/v1beta', key: 'GEMINI_API_KEY', protocol: 'gemini', images: true },
  deepseek: { base: 'https://api.deepseek.com/v1', key: 'DEEPSEEK_API_KEY', protocol: 'openai', images: false },
  qwen: { base: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', key: 'DASHSCOPE_API_KEY', protocol: 'openai', images: false },
  ollama: { base: 'http://127.0.0.1:11434', protocol: 'ollama', images: false },
  compatible: { base: '', key: 'AGORA_COMPATIBLE_API_KEY', protocol: 'openai', images: false },
  custom: { base: '', key: 'AGORA_CUSTOM_API_KEY', protocol: 'openai', images: false },
};
function connection(id: RemoteId, settings: ProviderSettings) {
  const spec = remotes[id];
  let url: URL;
  try { url = new URL(settings.endpoint || spec.base); }
  catch { throw new ProviderError('configuration', 'Configure a valid provider base URL first.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || local && url.protocol === 'http:')) {
    throw new ProviderError('configuration', 'Use an HTTPS base URL or a local HTTP endpoint without credentials or query parameters.');
  }
  if (id === 'ollama' && !local) throw new ProviderError('configuration', 'Ollama is restricted to local endpoints.');
  const allowed = (process.env.AGORA_PROVIDER_ORIGINS ?? '').split(',').map(value => value.trim());
  if (url.origin !== (spec.base ? new URL(spec.base).origin : '') && !(id === 'ollama' && local) && !allowed.includes(url.origin)) {
    throw new ProviderError('configuration', 'Add this endpoint origin to AGORA_PROVIDER_ORIGINS on the server.');
  }
  // Credentials for built-in providers never travel to a custom origin.
  if (spec.base && id !== 'ollama' && url.origin !== new URL(spec.base).origin) {
    throw new ProviderError('configuration', 'Use a custom gateway entry for a different provider origin.');
  }
  const key = spec.key ? process.env[spec.key] : undefined;
  if (spec.key && !key && !['custom', 'compatible'].includes(id)) throw new ProviderError('auth', 'Set ' + spec.key + ' on the server.');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (spec.protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (key) headers['x-api-key'] = key;
  } else if (spec.protocol === 'gemini') {
    if (key) headers['x-goog-api-key'] = key;
  } else if (key) headers.authorization = 'Bearer ' + key;
  return { base: url.toString().replace(/\/+$/, ''), headers };
}
async function upstream(url: string, options: RequestInit) {
  let response: Response;
  try { response = await fetch(url, { ...options, redirect: 'error' }); }
  catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw new ProviderError('network', 'Could not reach the provider.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw fetchError(response.status);
  }
  return response;
}
async function* packets(response: Response, ndjson = false): AsyncGenerator<ProviderJSON> {
  if (!response.body) throw new ProviderError('response', 'The provider did not return a stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  const parse = (payload: string) => {
    try { return JSON.parse(payload); }
    catch { throw new ProviderError('response', 'Invalid streaming response from the provider.'); }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true });
      if (buffer.length > 4_000_000) throw new ProviderError('response', 'Provider streamed an oversized packet.');
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (ndjson && line.trim()) yield parse(line);
        if (ndjson) continue;
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        if (!line && data.length) {
          const payload = data.join('\n');
          data = [];
          if (payload === '[DONE]') return;
          yield parse(payload);
        }
      }
      if (data.reduce((sum, line) => sum + line.length, 0) > 4_000_000) throw new ProviderError('response', 'Provider streamed an oversized event.');
      if (done) break;
    }
  } finally { await reader.cancel().catch(() => {}); }
}
function remoteAdapter(id: RemoteId): Adapter {
  const { protocol, images } = remotes[id];
  return {
    async status(settings) {
      const { base, headers } = connection(id, settings);
      const path = protocol === 'ollama' ? '/api/tags' : protocol === 'gemini' ? '/models?pageSize=100' : '/models';
      const response = await upstream(base + path, { headers, signal: AbortSignal.timeout(6500) });
      const raw = await response.json() as ProviderJSON;
      const items: unknown[] = protocol === 'ollama' ? raw?.models?.map((x: ProviderJSON) => x.name)
        : protocol === 'gemini' ? raw?.models?.filter((x: ProviderJSON) => x.supportedGenerationMethods?.includes('generateContent')).map((x: ProviderJSON) => x.name)
        : raw?.data?.map((x: ProviderJSON) => x.id);
      const catalog: Model[] = Array.from(new Set((items ?? []).filter((x): x is string => typeof x === 'string' && /^[\w./:+@-]{1,140}$/.test(x))))
        .slice(0, 150).map(id => {
          const model = settings.models.find(item => item.id === id);
          const reported = protocol === 'gemini' ? raw?.models?.find((entry: ProviderJSON) => entry.name === id)?.inputTokenLimit : undefined;
          const contextTokens = Number.isSafeInteger(reported) && reported >= 512 ? reported as number : undefined;
          return { id, tier: model?.tier ?? 'standard', reasoning: [], contextTokens: model?.contextTokens ?? contextTokens };
        });
      // An operator-selected model can be used with gateways whose discovery lists a subset of models.
      if (id === 'compatible' || id === 'custom') {
        for (const model of settings.models) if (!catalog.some(item => item.id === model.id)) catalog.push({ ...model, reasoning: [] });
      }
      return { models: catalog, ready: catalog.length > 0, auth: 'verified', message: catalog.length ? 'Endpoint verified through model discovery.' : 'The endpoint returned no selectable models.' };
    },
    async generate(settings, req) {
      const { base, headers } = connection(id, settings);
      const maximum = Math.min(4000, Math.max(80, Math.ceil(req.length / 2)));
      const imageParts = images ? req.images.filter(attachment => attachment.image) : [];
      let path: string;
      let body: object;
      switch (protocol) {
        case 'anthropic':
          path = '/messages';
          body = { model: req.model, stream: true, system: req.instructions, max_tokens: maximum,
            messages: [{ role: 'user', content: [{ type: 'text', text: req.transcript }, ...imageParts.map(image => ({
              type: 'image', source: { type: 'base64', media_type: image.mime, data: image.image!.split(',')[1] },
            }))] }] };
          break;
        case 'gemini':
          path = '/' + req.model.split('/').map(encodeURIComponent).join('/') + ':streamGenerateContent?alt=sse';
          body = { systemInstruction: { parts: [{ text: req.instructions }] },
            contents: [{ role: 'user', parts: [{ text: req.transcript }, ...imageParts.map(image => ({
              inlineData: { mimeType: image.mime, data: image.image!.split(',')[1] },
            }))] }], generationConfig: { maxOutputTokens: maximum } };
          break;
        case 'ollama':
          path = '/api/chat';
          body = { model: req.model, stream: true, options: { num_predict: maximum },
            messages: [{ role: 'system', content: req.instructions }, { role: 'user', content: req.transcript }] };
          break;
        default:
          path = '/chat/completions';
          body = { model: req.model, stream: true, ...(id === 'openai' ? { max_completion_tokens: maximum } : { max_tokens: maximum }),
            ...(['openai', 'deepseek'].includes(id) ? { stream_options: { include_usage: true } } : {}),
            messages: [{ role: 'system', content: req.instructions }, { role: 'user', content: imageParts.length
              ? [{ type: 'text', text: req.transcript }, ...imageParts.map(image => ({ type: 'image_url', image_url: { url: image.image } }))]
              : req.transcript }] };
          break;
      }
      const response = await upstream(base + path, { method: 'POST', headers, body: JSON.stringify(body), signal: req.signal });
      const usage: Tokens = {};
      for await (const packet of packets(response, protocol === 'ollama')) {
        if (packet?.error || packet?.type === 'error') {
          const errorType = String(packet?.error?.type ?? packet?.error?.code ?? '');
          if (/rate_limit|quota|insufficient_quota/.test(errorType)) throw fetchError(429);
          throw new ProviderError('response', 'The provider returned an error during generation.');
        }
        let text: string | undefined;
        let input: unknown;
        let output: unknown;
        if (protocol === 'anthropic') {
          text = packet.delta?.type === 'text_delta' ? packet.delta.text : undefined;
          input = packet.message?.usage?.input_tokens;
          output = packet.usage?.output_tokens;
        } else if (protocol === 'gemini') {
          text = packet.candidates?.[0]?.content?.parts?.filter((part: ProviderJSON) => !part.thought).map((part: ProviderJSON) => part.text ?? '').join('');
          input = packet.usageMetadata?.promptTokenCount;
          output = packet.usageMetadata?.candidatesTokenCount;
        } else if (protocol === 'ollama') {
          text = packet.message?.content;
          input = packet.prompt_eval_count;
          output = packet.eval_count;
        } else {
          text = packet.choices?.[0]?.delta?.content;
          input = packet.usage?.prompt_tokens;
          output = packet.usage?.completion_tokens;
        }
        if (typeof text === 'string') req.onText(text);
        usage.inputTokens = token(input) ?? usage.inputTokens;
        usage.outputTokens = token(output) ?? usage.outputTokens;
      }
      return usage;
    },
  };
}
const mockAdapter: Adapter = {
  async status() { return { models: MOCK_MODELS, ready: true, auth: 'none', message: 'Local simulation · credentials and network access are not required.' }; },
  async generate(settings, req) {
    await delay(85, undefined, { signal: req.signal });
    if (settings.scenario === 'timeout') await delay(181_000, undefined, { signal: req.signal });
    if (settings.scenario === 'auth') throw fetchError(401);
    if (settings.scenario === 'quota') throw fetchError(429);
    if (settings.scenario === 'network') throw fetchError(503);
    const topic = req.latest.replace(/\s+/g, ' ').trim().slice(0, 120);
    const reply = req.previousSpeaker ? `Building on **${req.previousSpeaker}**’s point, ` : '';
    const opener: Record<string, string> = {
      'Draft': 'I’d turn the request into a short proposal with a goal, a constraint, and a testable first step.',
      'Review': reply + 'I’d check the proposed first step against the strongest counterexample and make the success criteria explicit.',
      'Make the case': 'The strongest case for this approach is that it gives us a concrete baseline before we optimize.',
      'Challenge': reply + 'the key question is whether the approach still works when the input grows by an order of magnitude.',
      'Plan': 'Let’s define the smallest useful deliverable and agree on what the result needs to demonstrate.',
      'Contribute': reply + 'I’ll take the implementation angle and identify the piece we can test in isolation.',
      'Synthesize': reply + 'I’d combine the proposed baseline and the review criteria into one short experiment.',
      'Follow up': reply + 'what would change our decision? I’d pick one uncertainty we can measure.',
      'Exchange': reply + 'I’d pick a single trade-off and explore its practical consequences.',
    };
    const isKorean = /[가-힣]/.test(topic);
    let text = opener[req.phase] ?? (reply
      ? reply + 'I’d start by testing the most important assumption with a small, measurable example.'
      : 'I’d start by identifying the most important constraint and building a small example to test it.');
    if (isKorean) text = (req.previousSpeaker ? `${req.previousSpeaker}의 의견을 바탕으로, ` : '') +
      (req.phase === 'Review' || req.phase === 'Challenge' ? '가장 까다로운 예외 사례에서 이 접근이 통하는지 검토해 보겠습니다.' : '먼저 가장 중요한 제약을 정하고 작은 예시로 검증해 볼게요.');
    if (topic) text += isKorean ? `\n\n검토할 주제는 “${topic}”입니다.` : `\n\nFor “${topic}”, one concrete next step is to compare two approaches using the same input.`;
    if (req.phase === 'Route') text = req.latest.length >= 300 ? 'advanced' : req.latest.length >= 100 ? 'standard' : 'light';
    if (/markdown demo/i.test(topic)) text += '\n\n### Experiment checklist\n\n| Approach | Metric |\n| --- | --- |\n| SQLite | Cold-start latency |\n| WASM | Download size |\n\n> Measure before optimizing.\n\n```sql\nSELECT title FROM articles LIMIT 10;\n```\n\nFor throughput, use $r = n / t$.';
    for (const part of text.match(/.{1,19}|\n/gu) ?? []) {
      await delay(24, undefined, { signal: req.signal });
      req.onText(part);
    }
    return {};
  },
};

export class Providers {
  private blocked = new Set<ProviderId>();
  private cache = new Map<ProviderId, { expires: number; info: ProviderInfo }>();
  private adapters: Record<ProviderId, Adapter>;
  private readonly store: Store;
  constructor(store: Store, codex = codexAdapter()) {
    this.store = store;
    this.adapters = { mock: mockAdapter, codex, openai: remoteAdapter('openai'), anthropic: remoteAdapter('anthropic'), gemini: remoteAdapter('gemini'),
      deepseek: remoteAdapter('deepseek'), qwen: remoteAdapter('qwen'), ollama: remoteAdapter('ollama'),
      compatible: remoteAdapter('compatible'), custom: remoteAdapter('custom') };
  }
  invalidate(id?: ProviderId) {
    if (id) { this.cache.delete(id); this.blocked.delete(id); }
    else { this.cache.clear(); this.blocked.clear(); }
  }
  async status(id: ProviderId, check = false): Promise<ProviderInfo> {
    const settings = this.store.provider(id);
    const remote = id !== 'mock' && id !== 'codex' ? remotes[id] : undefined;
    const info: ProviderInfo = { id, settings, name: PROVIDER_NAMES[id], ready: false, auth: 'unknown',
      method: id === 'mock' ? 'Local simulation' : id === 'codex' ? 'Official App Server · stdio'
        : id === 'ollama' ? 'Local HTTP API' : 'HTTPS API · optional paid usage',
      streaming: true, images: !!remote?.images, files: 'Extracted text', limits: 'Remaining usage unavailable',
      models: id === 'mock' ? MOCK_MODELS : settings.models, message: 'Disabled. Enable this connection after checking account eligibility.',
    };
    if (id !== 'mock' && (!settings.enabled || !settings.consent)) return info;
    const cached = this.cache.get(id);
    if (!check && cached && cached.expires > Date.now()) {
      return { ...cached.info, ready: cached.info.ready && !this.blocked.has(id),
        message: this.blocked.has(id) ? 'Usage limit reached. Test the connection again when the limit resets.' : cached.info.message };
    }
    const result = await this.adapters[id].status(settings).catch(error => ({
      ready: false, models: info.models, auth: error instanceof ProviderError && error.code === 'auth' ? 'required' as const : 'unknown' as const,
      message: error instanceof ProviderError ? error.message : 'Connection check failed.',
    }));
    if (check && result.ready) this.blocked.delete(id);
    const combined = { ...info, ...result };
    this.cache.set(id, { expires: Date.now() + 60000, info: combined });
    return this.blocked.has(id) ? { ...combined, ready: false, message: 'Usage limit reached. Test the connection again when the limit resets.' } : combined;
  }
  async generate(id: ProviderId, req: Generation) {
    const settings = this.store.provider(id);
    if (id !== 'mock' && (!settings.enabled || !settings.consent)) throw new ProviderError('configuration', 'This provider is disabled.');
    if (this.blocked.has(id)) throw new ProviderError('quota', 'Provider calls are paused after reaching a usage limit.');
    try { return await this.adapters[id].generate(settings, req); }
    catch (error) {
      if (error instanceof ProviderError && error.code === 'quota') this.blocked.add(id);
      throw error;
    }
  }
}
