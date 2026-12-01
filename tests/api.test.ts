import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from '../server/index.ts';
import { defaultProvider, Store } from '../server/store.ts';
import { DEFAULT_PREFS, makeParticipant } from '../src/domain.ts';
import type { Message, Room, Usage } from '../src/domain.ts';

async function setup(t: TestContext, options: Parameters<typeof createApp>[0] = {}) {
  const instance = await createApp({ dbFile: ':memory:', seed: false, ...options });
  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  t.after(async () => { await instance.close(); server.closeAllConnections(); server.close(); });
  async function request<T>(path: string, method = 'GET', body: unknown = {}, code = 200) {
    const res = await fetch(base + path, method === 'GET' ? undefined : {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, code, JSON.stringify(result));
    return result as T;
  }
  async function create(patch: Partial<Room> = {}) {
    const room = await request<Room>('/rooms', 'POST', { name: 'Research room', purpose: 'Test a concept' }, 201);
    return request<Room>('/rooms/' + room.id, 'PUT', { ...room, participants: [
      makeParticipant('atlas', 'Atlas'), makeParticipant('sage', 'Sage', 'violet'),
    ], ...patch });
  }
  const messages = (id: string) => request<{ messages: Message[] }>('/rooms/' + id).then(result => result.messages);
  const send = (id: string, text: string, values: object = {}) => request<Message>('/rooms/' + id + '/messages', 'POST', { text, attachments: [], ...values }, 202);
  return { ...instance, request, create, send, messages, base };
}
test('SQLite persists messages, settings, call history, participant presets and validated exports', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agora-db-'));
  const file = join(dir, 'agora.sqlite');
  const x = await setup(t, { dbFile: file });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const room = await x.create();
  await x.request('/presets', 'POST', room.participants[0]);
  const user = await x.send(room.id, '@Atlas What would you build?');
  await x.engine.settle();
  const [original, answer] = await x.messages(room.id);
  assert.equal(original.id, user.id);
  assert.equal(answer.name, 'Atlas');
  assert.equal(answer.replyTo, user.id);
  const other = new Store(file, false);
  try {
    assert.equal(other.room(room.id)?.purpose, 'Test a concept');
    assert.equal(other.messages(room.id)[1].status, 'complete');
    assert.equal(other.presets()[0].name, 'Atlas');
    assert.equal(other.usage(room.id).length, 1);
    assert.equal(other.usage(room.id)[0].inputTokens, undefined);
  } finally { other.close(); }
  await x.request('/rooms/' + room.id + '/messages/' + user.id, 'PUT', { text: 'Updated question' });
  const copy = await x.request<Room>('/rooms/' + room.id + '/duplicate', 'POST', { message: user.id }, 201);
  assert.equal(copy.branchedFrom, room.id);
  assert.equal((await x.messages(copy.id))[0].text, 'Updated question');
  const backup = await x.request('/backup');
  await x.request('/import?replace=true', 'POST', backup, 201);
  assert.equal((await x.messages(room.id))[1].replyTo, user.id);
  const markdown = await fetch(x.base + '/rooms/' + room.id + '/export?format=md').then(r => r.text());
  assert.match(markdown, /### Atlas · demo/);
  await x.request('/rooms/' + copy.id, 'DELETE');
  await x.request('/rooms/' + copy.id, 'GET', {}, 404);
});
test('SSE streams sequential replies with speaker context and enforces explicit reply targets', async t => {
  const x = await setup(t);
  const room = await x.create();
  const abort = new AbortController();
  t.after(() => abort.abort());
  const stream = await fetch(x.base + '/events', { signal: abort.signal });
  assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
  assert.ok(stream.body);
  const read = (async () => {
    let streamText = '';
    for await (const bytes of stream.body!) {
      streamText += Buffer.from(bytes).toString();
      if ((streamText.match(/"status":"complete"/g) ?? []).length >= 2) return streamText;
    }
    return streamText;
  })();
  await x.send(room.id, 'What approach should we try?');
  await x.engine.settle();
  const [user, atlas, sage] = await x.messages(room.id);
  assert.equal(atlas.replyTo, user.id);
  assert.equal(sage.replyTo, atlas.id);
  assert.match(sage.text, /Building on \*\*Atlas\*\*/);
  assert.match(await read, /"status":"streaming"/);
  await x.send(room.id, 'Please expand', { replyTo: sage.id });
  await x.engine.settle();
  assert.equal((await x.messages(room.id)).at(-1)?.name, 'Sage');
});
test('bounds optional classifier and retries, enforces pinning, and stops on quota', async t => {
  const x = await setup(t);
  let room = await x.create();
  room = await x.request('/rooms/' + room.id, 'PUT', { ...room, mode: 'Auto', limits: { ...room.limits, calls: 2 },
    participants: room.participants.map(person => ({ ...person, autoRoute: true, limit: 3 })) });
  await x.request('/preferences', 'PUT', { ...DEFAULT_PREFS, router: 'model' });
  await x.send(room.id, 'Hello, what do you think?');
  await x.engine.settle();
  let usage = await x.request<Usage[]>('/usage?room=' + room.id);
  assert.equal(usage.length, 2);
  assert.equal(usage.filter(call => call.kind === 'router').length, 1);
  assert.equal(usage.find(call => call.kind === 'answer')?.model, 'mock-swift');
  await x.request('/preferences', 'PUT', DEFAULT_PREFS);
  const setScenario = (scenario: string) => x.request('/providers/mock', 'PUT', { ...defaultProvider('mock'), scenario });
  await setScenario('network');
  await x.send(room.id, '@Atlas Retry a network error');
  await x.engine.settle();
  usage = await x.request<Usage[]>('/usage?room=' + room.id);
  assert.equal(usage.slice(0, 2).filter(call => call.outcome === 'failed').length, 2);
  await setScenario('quota');
  await x.send(room.id, '@Atlas Try again');
  await x.engine.settle();
  await x.send(room.id, '@Sage Try a different participant');
  await x.engine.settle();
  assert.equal((await x.request<Usage[]>('/usage?room=' + room.id)).length, 5);
  assert.match((await x.messages(room.id)).at(-1)?.error ?? '', /Usage limit/);
});
test('supports skip, pause/resume, stop and user intervention', async t => {
  const x = await setup(t);
  const room = await x.create();
  await x.send(room.id, 'Begin with two speakers');
  await x.request('/rooms/' + room.id, 'PUT', { ...room, paused: true });
  await sleep(800);
  assert.equal((await x.messages(room.id)).filter(item => item.provider).length, 1);
  await x.request('/rooms/' + room.id, 'PUT', { ...room, paused: false });
  await x.engine.settle();
  assert.equal((await x.messages(room.id)).filter(item => item.provider && item.status === 'complete').length, 2);
  await x.send(room.id, 'Start another turn');
  await x.request('/rooms/' + room.id + '/skip', 'POST');
  await x.engine.settle();
  assert.equal((await x.messages(room.id)).filter(item => item.error === 'Turn skipped.').length, 1);
  await x.send(room.id, 'Unfinished thought');
  await x.send(room.id, '@Sage New message takes over');
  await x.engine.settle();
  assert.equal((await x.messages(room.id)).at(-1)?.name, 'Sage');
  await x.send(room.id, '@Atlas This turn should stop');
  await x.request('/stop', 'POST');
  await x.engine.settle();
  assert.equal((await x.messages(room.id)).at(-1)?.status, 'stopped');
});
test('validates attachment shape, URL origins, access controls, and maximum timeouts', async t => {
  const x = await setup(t);
  let room = await x.create();
  const attachment = { name: 'notes.csv', size: 7, mime: 'text/plain', text: 'yes,no\n' };
  await x.send(room.id, '@Atlas Read my file', { attachments: [attachment] });
  await x.engine.settle();
  assert.deepEqual((await x.messages(room.id))[0].attachments, [attachment]);
  await x.request('/rooms/' + room.id + '/messages', 'POST', { text: '', attachments: [{ ...attachment, name: '../note.csv' }] }, 400);
  const cross = await fetch(x.base + '/rooms', { method: 'POST', headers: { Origin: 'https://invalid.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Blocked' }) });
  assert.equal(cross.status, 403);
  room = await x.request<Room>('/rooms/' + room.id, 'PUT', { ...room, limits: { ...room.limits, timeout: 2 } });
  await x.request('/providers/mock', 'PUT', { ...defaultProvider('mock'), scenario: 'timeout' });
  await x.send(room.id, '@Atlas timeout');
  await x.engine.settle();
  assert.match((await x.messages(room.id)).at(-1)?.error ?? '', /timed out/);
  const locked = await setup(t, { access: 'test-secret' });
  assert.equal((await fetch(locked.base + '/health')).status, 401);
  assert.equal((await fetch(locked.base + '/health', { headers: { Authorization: 'Basic ' + Buffer.from('agora:test-secret').toString('base64') } })).status, 200);
});

test('runs all nine modes through the API, including independent and ordered manual turns', async t => {
  const x = await setup(t);
  const modes = ['Group Chat', 'Independent', 'Discussion', 'Debate', 'Collaboration', 'Cross Review', 'Spectator', 'Auto', 'Manual'] as const;
  for (const mode of modes) {
    const room = await x.create({
      mode,
      participants: ['Atlas', 'Sage', 'Nova'].map((name, i) => ({ ...makeParticipant('p' + i, name), length: 100, limit: 2 })),
    });
    const input = mode === 'Manual' ? { targets: ['p2', 'p0'] } : {};
    await x.send(room.id, 'Build a small wiki', input);
    await x.engine.settle();
    const ai = (await x.messages(room.id)).filter(item => item.provider);
    assert.equal(ai.length, mode === 'Auto' ? 1 : mode === 'Manual' || mode === 'Cross Review' ? 2 : mode === 'Spectator' ? 4 : 3, mode);
    assert.ok(ai.every(item => item.status === 'complete'), mode);
    if (mode === 'Independent') assert.ok(ai.every(item => item.replyTo === ai[0].sourceId && !item.text.includes('Building on')));
    if (mode === 'Manual') assert.deepEqual(ai.map(item => item.name), ['Nova', 'Atlas']);
    if (mode === 'Collaboration') assert.deepEqual(ai.map(item => item.phase), ['Plan', 'Contribute', 'Synthesize']);
    if (mode === 'Cross Review') assert.deepEqual(ai.map(item => item.phase), ['Draft', 'Review']);
  }
});

test('restarts cleanly after an interrupted streaming message', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agora-crash-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'agora.sqlite');
  const store = new Store(file, false);
  const template = await setup(t);
  const room = store.saveRoom(await template.create());
  store.saveMessage({
    id: 'interrupted', roomId: room.id, authorId: 'atlas', name: 'Atlas', tone: 'mint', provider: 'mock',
    text: 'Still writing', createdAt: new Date().toISOString(), attachments: [], status: 'streaming',
  });
  store.close();
  const reopened = new Store(file, false);
  try { assert.equal(reopened.messages(room.id)[0].status, 'stopped'); }
  finally { reopened.close(); }
});

test('extracts selectable PDF text through the local helper when installed', async t => {
  const x = await setup(t);
  const stream = 'BT /F1 12 Tf 50 100 Td (Agora PDF extract) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const start = pdf.length;
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return start;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
    + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  const response = await fetch(x.base + '/attachments/pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'notes.pdf', base64: Buffer.from(pdf).toString('base64') }) });
  const result = await response.json();
  if (response.status === 422 && /Install Poppler/.test(result.error)) { t.skip('pdftotext is not installed'); return; }
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.text, 'Agora PDF extract');
  assert.equal(result.mime, 'application/pdf');
});
