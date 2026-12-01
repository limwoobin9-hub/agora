import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  ATTACHMENT_ID, MAX_ATTACHMENT_BYTES, MAX_INLINE_IMAGE_BYTES, MAX_PDF_PAGES, attachmentMime, attachmentSizeError, validAttachmentName,
} from '../src/attachments.ts';
import type { StoredAttachment } from '../src/domain.ts';
import { HttpError } from './http-error.ts';
import { uuid } from './store.ts';
import type { AttachmentChunk, Store } from './store.ts';

const CHUNK_SIZE = 1_800;
const EXPIRY = 24 * 60 * 60 * 1000;

export function validateUpload(name: string, size?: number) {
  if (!validAttachmentName(name)) throw new HttpError(400, 'Choose a file with a shorter name and no slashes.');
  const mime = attachmentMime(name);
  if (!mime) throw new HttpError(415, 'Choose a text, source code, PDF, PNG, or JPEG file.');
  if (size !== undefined) {
    const error = attachmentSizeError(size);
    if (error) throw new HttpError(size > MAX_ATTACHMENT_BYTES ? 413 : 400, error);
  }
  return mime;
}

export class Attachments {
  private readonly db: Store;
  private readonly dir: string;
  private readonly temporary: boolean;
  private readonly javascriptPdf: boolean;
  private readonly transfers = new Set<AbortController>();
  private readonly jobs = new Set<Promise<unknown>>();
  private readonly staged = new Set<string>();
  // Keep files readable while they are being downloaded or packed.
  private readers = 0;
  private closed = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(db: Store, dbFile: string, javascriptPdf: boolean) {
    this.db = db;
    this.temporary = dbFile === ':memory:';
    this.dir = this.temporary ? mkdtempSync(join(tmpdir(), 'agora-uploads-')) : resolve(dbFile + '.files');
    this.javascriptPdf = javascriptPdf;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.timer = setInterval(() => { void this.collect().catch(() => {}); }, 60 * 60 * 1000);
    this.timer.unref();
    for (const name of readdirSync(this.dir)) {
      const id = name.slice(0, -5);
      if (name.endsWith('.blob') && ATTACHMENT_ID.test(id) && !db.hasAttachment(id)) {
        this.track(this.discard(id)).catch(() => {});
      }
    }
    void this.collect().catch(() => {});
  }
  path(id: string) {
    if (!ATTACHMENT_ID.test(id)) throw new HttpError(404, 'Attachment not found.');
    return join(this.dir, id + '.blob');
  }
  open(id: string) { return createReadStream(this.path(id)); }
  async image(file: StoredAttachment) {
    if (file.size > MAX_INLINE_IMAGE_BYTES) return undefined;
    const bytes = await readFile(this.path(file.id));
    return 'data:' + file.mime + ';base64,' + bytes.toString('base64');
  }
  holdFiles() {
    this.readers++;
    return () => {
      if (--this.readers === 0) void this.collect().catch(() => {});
    };
  }
  private track<T>(promise: Promise<T>) {
    this.jobs.add(promise);
    void promise.then(() => this.jobs.delete(promise), () => this.jobs.delete(promise));
    return promise;
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const transfer of this.transfers) transfer.abort();
    await Promise.allSettled(this.jobs);
    if (this.temporary) await rm(this.dir, { recursive: true, force: true });
  }
  async collect() {
    if (this.closed || this.readers) return;
    const files = this.db.collectableAttachments(Date.now() - EXPIRY).filter(id => !this.staged.has(id));
    await this.track(Promise.all(files.map(id => this.discard(id))));
  }
  private async discard(id: string) {
    this.db.dropAttachment(id);
    await rm(this.path(id), { force: true });
  }
  removeDraft(roomId: string, id: string) {
    if (this.db.attachment(id, roomId)) return this.track(this.discard(id));
  }
  upload(roomId: string, body: Readable, name: string, expectedSize: number | undefined, signal: AbortSignal) {
    const mime = validateUpload(name, expectedSize);
    return this.transfer(async transferSignal => {
      transferSignal.throwIfAborted();
      const cancel = () => body.destroy();
      transferSignal.addEventListener('abort', cancel, { once: true });
      try {
        const file = await this.receive(body.iterator({ destroyOnReturn: false }), name, mime, expectedSize, transferSignal, roomId);
        if (!this.db.room(roomId)) {
          await this.discard(file.id);
          throw new HttpError(404, 'Room not found.');
        }
        return file;
      } finally {
        transferSignal.removeEventListener('abort', cancel);
      }
    }, signal);
  }
  transfer<T>(task: (signal: AbortSignal) => Promise<T>, signal: AbortSignal) {
    if (this.closed || this.transfers.size >= 4) throw new HttpError(429, 'Agora is processing other uploads. Try again shortly.');
    const controller = new AbortController();
    this.transfers.add(controller);
    return this.track(task(AbortSignal.any([signal, controller.signal])).finally(() => this.transfers.delete(controller)));
  }
  async restore(body: AsyncIterable<Buffer>, file: StoredAttachment, signal: AbortSignal) {
    const mime = validateUpload(file.name, file.size);
    if (mime !== file.mime) throw new HttpError(400, 'An archive entry has invalid attachment metadata.');
    const stored = await this.receive(body, file.name, mime, file.size, signal, null);
    this.staged.add(stored.id);
    return stored;
  }
  async releaseRestored(files: Iterable<StoredAttachment>) {
    for (const file of files) this.staged.delete(file.id);
    await this.collect();
  }
  private async receive(body: AsyncIterable<Buffer>, name: string, mime: StoredAttachment['mime'], expectedSize: number | undefined, signal: AbortSignal, pendingRoom: string | null) {
    const id = uuid();
    const path = this.path(id);
    let size = 0;
    try {
      const handle = await open(path, 'wx+', 0o600);
      try {
        for await (const bytes of body) {
          signal.throwIfAborted();
          size += bytes.length;
          if (size > MAX_ATTACHMENT_BYTES) throw new HttpError(413, attachmentSizeError(size)!);
          if (expectedSize !== undefined && size > expectedSize) throw new HttpError(400, 'File size does not match the request.');
          await handle.writeFile(bytes);
        }
        signal.throwIfAborted();
        validateUpload(name, size);
        if (expectedSize !== undefined && size !== expectedSize) throw new HttpError(400, 'File size does not match the request.');
        if (mime !== 'text/plain') {
          const header = Buffer.alloc(8);
          await handle.read(header, 0, header.length, 0);
          const signature = mime === 'application/pdf' ? Buffer.from('%PDF-')
            : Buffer.from(mime === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff', 'hex');
          if (!header.subarray(0, signature.length).equals(signature)) throw new HttpError(422, 'The file contents do not match its extension.');
        }
      } finally { await handle.close(); }
      const stats = mime === 'application/pdf' ? await this.indexPdf(id, path, signal)
        : mime === 'text/plain' ? await this.index(id, createReadStream(path, { signal }), false, signal) : { chunks: 0 };
      signal.throwIfAborted();
      const file: StoredAttachment = { id, name, size, mime, ...stats };
      this.db.addAttachment(file, pendingRoom);
      return file;
    } catch (error) {
      await this.discard(id);
      throw error;
    }
  }
  private async index(id: string, source: AsyncIterable<Buffer>, pdf: boolean, signal: AbortSignal) {
    const decoder = new TextDecoder('utf-8', { fatal: !pdf });
    let batch: AttachmentChunk[] = [];
    let buffer = '';
    let page = 1;
    let chunks = 0;
    let total = 0;
    let partial = false;
    const flush = () => {
      if (batch.length) this.db.indexAttachment(id, batch);
      batch = [];
    };
    const emit = (length: number) => {
      const value = buffer.slice(0, length).trim();
      buffer = buffer.slice(length);
      if (!value) return;
      batch.push({ ordinal: ++chunks, page: pdf ? page : null, text: value });
      if (batch.length >= 64) flush();
    };
    const append = (text: string) => {
      buffer += text;
      while (buffer.length > CHUNK_SIZE) {
        const prefix = buffer.slice(0, CHUNK_SIZE);
        const space = Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf(' '));
        const split = space > CHUNK_SIZE / 2 ? space + 1 : CHUNK_SIZE;
        const beforePair = /[\uD800-\uDBFF]/.test(buffer[split - 1]);
        emit(beforePair ? split - 1 : split);
      }
    };
    const processText = (value: string) => {
      if (!pdf && value.includes('\0')) throw new HttpError(422, 'This attachment does not contain readable UTF-8 text.');
      if (!pdf) { append(value); return; }
      const parts = value.replaceAll('\0', '').split('\f');
      for (const [i, part] of parts.entries()) {
        append(part);
        if (i + 1 < parts.length) { emit(buffer.length); page++; }
      }
    };
    const decode = (bytes?: Buffer) => {
      try { return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode(); }
      catch { throw new HttpError(422, 'This attachment does not contain readable UTF-8 text.'); }
    };
    for await (const bytes of source) {
      signal.throwIfAborted();
      const text = decode(bytes);
      const remaining = MAX_ATTACHMENT_BYTES - total;
      processText(text.slice(0, remaining));
      total += text.length;
      if (total > MAX_ATTACHMENT_BYTES) { partial = true; break; }
    }
    if (!partial) processText(decode());
    const pages = Math.min(MAX_PDF_PAGES, page - (buffer.trim() || page === 1 ? 0 : 1));
    emit(buffer.length);
    flush();
    return { chunks, ...(pdf ? { pages, partial: partial || pages === MAX_PDF_PAGES } : {}) };
  }
  private async indexPdf(id: string, path: string, parent: AbortSignal) {
    const timeout = AbortSignal.timeout(120_000);
    const signal = AbortSignal.any([parent, timeout]);
    const child = async (javascript: boolean) => {
      const script = new URL(import.meta.url.endsWith('.ts') ? './pdf-text.ts' : './pdf-text.js', import.meta.url);
      const command = javascript ? process.execPath : 'pdftotext';
      const args = javascript ? ['--max-old-space-size=192', fileURLToPath(script), path]
        : ['-f', '1', '-l', String(MAX_PDF_PAGES), '-enc', 'UTF-8', path, '-'];
      const proc = spawn(command, args, {
        shell: false, stdio: ['ignore', 'pipe', 'ignore'], signal,
        env: { PATH: process.env.PATH, LANG: 'C.UTF-8' },
      });
      let error: NodeJS.ErrnoException | undefined;
      proc.on('error', cause => { error = cause; });
      const completed = new Promise<number | null>(resolve => proc.once('close', resolve));
      let stats;
      try { stats = await this.index(id, proc.stdout, true, signal); }
      catch (cause) {
        proc.kill('SIGKILL');
        await completed;
        throw cause;
      }
      if (stats.partial) proc.kill('SIGKILL');
      const code = await completed;
      if (error?.code === 'ENOENT' && !javascript) return undefined;
      signal.throwIfAborted();
      if (code !== 0 && !stats.partial) throw new HttpError(422, 'Could not read this PDF. Check whether it is damaged or password protected.');
      return stats;
    };
    try {
      const poppler = this.javascriptPdf ? undefined : await child(false);
      const stats = poppler ?? await child(true);
      if (!stats) throw new HttpError(422, 'Could not start the PDF parser.');
      return stats;
    } catch (error) {
      if (timeout.aborted) throw new HttpError(422, 'PDF text extraction timed out.');
      throw error;
    }
  }
}
