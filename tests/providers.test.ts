import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { codexAdapter } from '../server/codex.ts';
import { Providers } from '../server/providers.ts';
import type { Generation } from '../server/provider-types.ts';
import { defaultProvider, Store } from '../server/store.ts';

const fixture = fileURLToPath(new URL('./fixtures/codex-app-server.mjs', import.meta.url));
const codex = codexAdapter(fixture);
const settings = { ...defaultProvider('codex'), enabled: true, consent: true };
const request = (text: string, onText: (part: string) => void, signal = AbortSignal.timeout(4000)): Generation => ({
  model: 'cli-fixture', reasoning: 'low', instructions: 'Respond as one chat participant.', phase: 'Respond',
  transcript: text, latest: text, images: [], length: 400, signal, onText,
});
test('CLI protocol discovers models and quota, opens ephemeral sessions, and streams usage', async () => {
  const status = await codex.status(settings);
  assert.equal(status.ready, true);
  assert.deepEqual(status.models, [{ id: 'cli-fixture', tier: 'standard', reasoning: ['low'] }]);
  assert.equal(status.remaining?.primaryUsedPercent, 7);
  const parts: string[] = [];
  const usage = await codex.generate(settings, request('Hello', part => parts.push(part)));
  assert.deepEqual(parts, ['CLI ', 'stream']);
  assert.deepEqual(usage, { inputTokens: 12, outputTokens: 4 });
  assert.equal((await codexAdapter('/nowhere/agora-test').status(settings)).executable, false);
});
test('CLI turns handle quota and terminate on user abort', async () => {
  await assert.rejects(codex.generate(settings, request('RATE LIMIT', () => {})), /usage limit/);
  const controller = new AbortController();
  await assert.rejects(codex.generate(settings, request('SLOW', () => controller.abort(new Error('cancelled')), controller.signal)), /cancelled/);
});
test('OpenAI-compatible adapter uses opted-in endpoint, parses split SSE packets and records actual usage', async t => {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(req.method + ' ' + req.url);
    if (req.url === '/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'local-text' }] }));
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.write('data: {"choices":[{"delta":{"co');
    setTimeout(() => res.end('ntent":"Fixture API"}}]}\n\ndata: {"usage":{"prompt_tokens":13,"completion_tokens":2}}\n\ndata: [DONE]\n\n'), 20);
  });
  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const old = process.env.AGORA_PROVIDER_ORIGINS;
  process.env.AGORA_PROVIDER_ORIGINS = origin;
  t.after(() => { if (old === undefined) delete process.env.AGORA_PROVIDER_ORIGINS; else process.env.AGORA_PROVIDER_ORIGINS = old; });
  const store = new Store(':memory:', false);
  t.after(() => store.close());
  const providers = new Providers(store);
  const configured = { ...defaultProvider('compatible'), endpoint: origin + '/v1', enabled: true };
  store.set('provider:compatible', configured);
  assert.equal((await providers.status('compatible')).ready, false);
  assert.deepEqual(calls, []);
  store.set('provider:compatible', { ...configured, consent: true });
  assert.ok((await providers.status('compatible')).ready);
  let answer = '';
  const usage = await providers.generate('compatible', { ...request('hello', part => { answer += part; }), model: 'local-text', reasoning: '' });
  assert.equal(answer, 'Fixture API');
  assert.deepEqual(usage, { inputTokens: 13, outputTokens: 2 });
  assert.deepEqual(calls, ['GET /v1/models', 'POST /v1/chat/completions']);
});
