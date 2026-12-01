import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_PDF_PAGES } from '../src/attachments.ts';
import type { Message, Room, StoredAttachment } from '../src/domain.ts';
import { messageContext, modelContextBudget } from '../server/attachment-context.ts';
import { createApp } from '../server/index.ts';

async function workspace(t: TestContext, dbFile = ':memory:') {
  const app = await createApp({ dbFile, seed: false });
  const server = app.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.close();
    server.closeAllConnections();
    server.close();
  };
  t.after(close);
  async function post<T>(path: string, input: unknown, expected: number) {
    const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result as T;
  }
  const create = (name = 'Uploads') => post<Room>('/rooms', { name }, 201);
  const send = (roomId: string, files: { id: string }[], code = 202, text = '') => post<Message>(
    '/rooms/' + roomId + '/messages', { text, attachments: files.map(file => ({ id: file.id })) }, code,
  );
  const path = (roomId: string, id?: string) => base + '/rooms/' + roomId + '/attachments' + (id ? '/' + id : '');
  async function upload(roomId: string, name: string, body: BodyInit, bytes?: number, expected = 201) {
    const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream', 'X-Agora-Filename': encodeURIComponent(name) };
    if (bytes !== undefined) headers['Content-Length'] = String(bytes);
    const options = { method: 'POST', headers, body, duplex: 'half' };
    const response = await fetch(path(roomId), options);
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result as StoredAttachment;
  }
  return { ...app, base, close, create, send, path, upload, post };
}

function repeatedText(size: number, suffix: string) {
  const text = Buffer.from(('background discussion with nothing to find here\n').repeat(1200));
  const needle = Buffer.from(suffix);
  return Readable.toWeb(Readable.from((function* () {
    for (let n = size - needle.length; n > 0; n -= text.length) yield text.subarray(0, Math.min(n, text.length));
    yield needle;
  })())) as ReadableStream<Uint8Array>;
}

test('streams a 50 MB file to disk, ranks late relevant chunks, and downloads exact bytes', { timeout: 30_000 }, async t => {
  const x = await workspace(t);
  const room = await x.create();
  const suffix = '\nquartzneedle is located at the very end of the file\n';
  const attached = await x.upload(room.id, 'résumé.txt', repeatedText(MAX_ATTACHMENT_BYTES, suffix), MAX_ATTACHMENT_BYTES);
  assert.equal(attached.size, MAX_ATTACHMENT_BYTES);
  assert.ok(attached.chunks > 10_000);
  assert.equal(attached.text, undefined);
  assert.equal(attached.image, undefined);
  assert.equal((await fetch(x.path(room.id, attached.id))).status, 404);

  const message = await x.send(room.id, [attached], 202, 'Where is quartzneedle mentioned?');
  const budget = modelContextBudget(64_000, { id: 'small', tier: 'light', reasoning: [], contextTokens: 2048 }, 'include cited sources', 120);
  const context = messageContext(x.db, [message], message, budget, false);
  assert.match(context.transcript, /quartzneedle is located at the very end of the file/);
  assert.ok(Buffer.byteLength(context.transcript) <= budget.limit);
  assert.equal(message.attachments[0].id, attached.id);

  const response = await fetch(x.path(room.id, attached.id));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition') ?? '', /attachment/);
  assert.equal(Number(response.headers.get('content-length')), MAX_ATTACHMENT_BYTES);
  const reader = response.body!.getReader();
  let size = 0;
  let tail = Buffer.alloc(0);
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    size += result.value.byteLength;
    tail = Buffer.concat([tail, result.value]).subarray(-100);
  }
  assert.equal(size, MAX_ATTACHMENT_BYTES);
  assert.ok(tail.toString('utf8').endsWith(suffix));
});

test('rejects excessive declared and streamed sizes without buffering the request', { timeout: 30_000 }, async t => {
  const x = await workspace(t);
  const room = await x.create();
  const earlyStatus = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(x.path(room.id), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Agora-Filename': 'declared.txt', 'Content-Length': MAX_ATTACHMENT_BYTES + 1 },
    }, response => {
      response.resume();
      response.once('end', () => { resolve(response.statusCode); req.destroy(); });
    });
    req.on('error', reject);
    req.flushHeaders();
  });
  assert.equal(earlyStatus, 413);
  await x.upload(room.id, 'large.txt', repeatedText(MAX_ATTACHMENT_BYTES + 1, '\nend\n'), undefined, 413);
  assert.equal(x.db.pendingCount(room.id), 0);
});

test('accepts ten attachments per message, validates ownership and rejects duplicates', async t => {
  const x = await workspace(t);
  const room = await x.create();
  const other = await x.create('Other');
  const files = [];
  for (let i = 0; i < MAX_ATTACHMENTS; i++) files.push(await x.upload(room.id, 'notes-' + i + '.txt', 'Content ' + i));
  const nextDraft = await x.upload(room.id, 'next-draft.txt', 'Another unsent draft');
  await x.send(room.id, [...files, nextDraft], 400);
  await x.send(room.id, [files[0], files[0]], 400);
  await x.send(other.id, [files[0]], 409);
  const message = await x.send(room.id, files);
  assert.equal(message.attachments.length, MAX_ATTACHMENTS);
  await x.send(room.id, [files[0]], 409);
  assert.equal((await fetch(x.path(other.id, files[0].id))).status, 404);
  const removed = await fetch(x.path(room.id, nextDraft.id), { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(removed.status, 200);
  await x.send(room.id, [nextDraft], 409);
});

test('validates empty, unsafe, unsupported and mislabeled files', async t => {
  const x = await workspace(t);
  const room = await x.create();
  await x.upload(room.id, 'empty.txt', '', 0, 400);
  await x.upload(room.id, '../bad.txt', 'bad path', undefined, 400);
  await x.upload(room.id, 'unknown.exe', 'label', undefined, 415);
  await x.upload(room.id, 'binary.txt', new Uint8Array([0, 255, 32]), undefined, 422);
  await x.upload(room.id, 'mislabeled.pdf', 'this is not a PDF', undefined, 422);
  assert.equal(x.db.pendingCount(room.id), 0);
});

function makePdf(pages: number) {
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>', '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const children: string[] = [];
  for (let i = 1; i <= pages; i++) {
    const pageId = objects.length + 1;
    const text = i === 200 ? 'Agora quartzneedle page' : i === 201 ? 'Beyondlimit' : 'Agora PDF extract';
    const stream = 'BT /F1 12 Tf 50 100 Td (' + text + ') Tj ET';
    children.push(pageId + ' 0 R');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
      (pageId + 1) + ' 0 R >>', '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream');
  }
  objects[1] = '<< /Type /Pages /Count ' + pages + ' /Kids [' + children.join(' ') + '] >>';
  let file = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = file.length;
    file += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return offset;
  });
  const xref = file.length;
  file += 'xref\n0 ' + (offsets.length + 1) + '\n0000000000 65535 f \n' +
    offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + (offsets.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return file;
}

test('indexes PDF text with the system parser and automatically falls back to PDF.js when Poppler is absent', { timeout: 30_000 }, async t => {
  const x = await workspace(t);
  const room = await x.create();
  const sample = await x.upload(room.id, 'sample.pdf', makePdf(1));
  assert.equal(sample.pages, 1);
  assert.match(x.db.findAttachmentChunks(sample.id, [], 1)[0].text, /Agora PDF extract/);
  const document = makePdf(MAX_PDF_PAGES + 1);
  const indexed = await x.upload(room.id, 'system-parser.pdf', document);
  assert.equal(indexed.pages, MAX_PDF_PAGES);
  assert.equal(x.db.findAttachmentChunks(indexed.id, ['quartzneedle'], 1)[0].page, MAX_PDF_PAGES);

  const path = process.env.PATH;
  process.env.PATH = '/nonexistent-agora-test-bin';
  try {
    const big = await x.upload(room.id, 'large.pdf', document);
    assert.equal(big.pages, MAX_PDF_PAGES);
    assert.equal(big.chunks, MAX_PDF_PAGES);
    assert.equal(big.partial, true);
    const relevant = x.db.findAttachmentChunks(big.id, ['quartzneedle'], 1)[0];
    assert.equal(relevant.page, MAX_PDF_PAGES);
    assert.match(relevant.text, /quartzneedle/);
    assert.doesNotMatch(x.db.findAttachmentChunks(big.id, ['beyondlimit'], 1)[0].text, /Beyondlimit/);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});

test('preserves attachment files across branch, server restart, and streamed portable backup', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agora-file-restart-'));
  const dbFile = join(directory, 'chat.sqlite');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const x = await workspace(t, dbFile);
  const room = await x.create();
  const file = await x.upload(room.id, 'persist.txt', 'Persistent document\n');
  await x.send(room.id, [file]);
  const copy = await x.post<Room>('/rooms/' + room.id + '/duplicate', {}, 201);
  const deleted = await fetch(x.base + '/rooms/' + room.id, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(deleted.status, 200);
  await x.close();

  const reopened = await workspace(t, dbFile);
  assert.equal(await (await fetch(reopened.path(copy.id, file.id))).text(), 'Persistent document\n');
  const backup = await fetch(reopened.base + '/backup?format=tar');
  assert.equal(backup.status, 200);
  assert.match(backup.headers.get('content-type') ?? '', /application\/x-tar/);
  assert.ok(backup.body);
  const other = await workspace(t);
  const options = { method: 'POST', headers: { 'Content-Type': 'application/x-tar' }, body: backup.body, duplex: 'half' };
  const imported = await fetch(other.base + '/import?replace=true', options);
  const result = await imported.json();
  assert.equal(imported.status, 201, JSON.stringify(result));
  const message = other.db.messages(result[0].id)[0];
  assert.notEqual(message.attachments[0].id, file.id);
  assert.equal(await (await fetch(other.path(result[0].id, message.attachments[0].id))).text(), 'Persistent document\n');
});
