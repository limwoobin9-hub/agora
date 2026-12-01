import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import { extract, pack } from 'tar-stream';
import { ATTACHMENT_ID } from '../src/attachments.ts';
import type { StoredAttachment } from '../src/domain.ts';
import type { Attachments } from './attachments.ts';
import { HttpError } from './http-error.ts';
import { BackupSchema, StoredAttachmentSchema } from './schema.ts';
import type { Backup } from './store.ts';

export const MAX_BACKUP_JSON_BYTES = 24 * 1024 * 1024;
const MANIFEST = 'workspace.json';

async function* entryBuffers(entry: AsyncIterable<unknown>) {
  for await (const bytes of entry) {
    if (!Buffer.isBuffer(bytes)) throw new HttpError(400, 'The archive contains an invalid entry.');
    yield bytes;
  }
}

function listedFiles(backup: Backup) {
  const result = new Map<string, StoredAttachment>();
  for (const { messages } of backup.rooms) {
    for (const message of messages) {
      for (const file of message.attachments) {
        if (file.id && !result.has(file.id)) result.set(file.id, StoredAttachmentSchema.parse(file));
      }
    }
  }
  return result;
}

export async function writeArchive(res: Response, backup: Backup, storage: Attachments) {
  const manifest = Buffer.from(JSON.stringify(backup));
  if (manifest.length > MAX_BACKUP_JSON_BYTES) throw new HttpError(413, 'Workspace metadata exceeds the backup size limit.');
  const files = listedFiles(backup);
  const release = storage.holdFiles();
  const output = pack();
  res.type('application/x-tar').attachment('agora-backup.tar');
  const sent = pipeline(output, res);
  void sent.catch(() => {});
  try {
    output.entry({ name: MANIFEST, mode: 0o600 }, manifest);
    for (const file of files.values()) {
      await pipeline(storage.open(file.id), output.entry({ name: 'files/' + file.id, size: file.size, mode: 0o600 }));
    }
    output.finalize();
    await sent;
  } finally {
    output.destroy();
    release();
  }
}

export async function restoreArchive(
  req: Request, storage: Attachments, signal: AbortSignal, apply: (backup: Backup) => Promise<unknown>,
) {
  const input = extract();
  const restored = new Map<string, StoredAttachment>();
  let manifest: Backup | undefined;
  let expected = new Map<string, StoredAttachment>();
  const abort = () => input.destroy(new Error('Archive upload cancelled.'));
  const failed = () => input.destroy(new Error('Archive upload interrupted.'));
  signal.addEventListener('abort', abort, { once: true });
  req.once('error', failed);
  req.pipe(input);
  try {
    for await (const entry of input) {
      signal.throwIfAborted();
      const { name, type, size } = entry.header;
      if (type !== 'file') throw new HttpError(400, 'The archive contains an unsupported entry.');
      if (!manifest) {
        if (name !== MANIFEST || !size || size > MAX_BACKUP_JSON_BYTES) throw new HttpError(400, 'The archive needs a valid workspace.json entry first.');
        const chunks: Buffer[] = [];
        for await (const bytes of entryBuffers(entry)) chunks.push(bytes);
        manifest = BackupSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        expected = listedFiles(manifest);
        continue;
      }
      const id = name.slice('files/'.length);
      const file = name.startsWith('files/') && ATTACHMENT_ID.test(id) ? expected.get(id) : undefined;
      if (!file || file.size !== size || restored.has(id)) throw new HttpError(400, 'The archive contains an unexpected attachment.');
      restored.set(id, await storage.restore(entryBuffers(entry), file, signal));
    }
    if (!manifest || restored.size !== expected.size) throw new HttpError(400, 'The archive is incomplete.');
    for (const { messages } of manifest.rooms) {
      for (const message of messages) {
        message.attachments = message.attachments.map(file => file.id ? restored.get(file.id)! : file);
      }
    }
    return await apply(manifest);
  } catch (error) {
    if (error instanceof HttpError || error instanceof SyntaxError || error instanceof Error && error.name === 'ZodError') throw error;
    if (signal.aborted) throw signal.reason;
    throw new HttpError(400, 'Could not read this Agora archive.');
  } finally {
    req.unpipe(input);
    input.destroy();
    signal.removeEventListener('abort', abort);
    req.removeListener('error', failed);
    await storage.releaseRestored(restored.values());
  }
}
