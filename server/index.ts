import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { z } from 'zod';
import { Engine } from './engine.ts';
import { Providers } from './providers.ts';
import { Store, newRoom, now, uuid } from './store.ts';
import { AttachmentSchema, BackupSchema, ParticipantSchema, PrefsSchema, ProviderSchema, RoomFields, SendSchema } from './schema.ts';
import { PROVIDERS } from '../src/domain.ts';
import type { Message, Participant, Room, SendInput } from '../src/domain.ts';

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const pdfSchema = z.object({ name: z.string().max(120), base64: z.string().max(2_001_000).regex(/^[\w+/]+=*$/) });
async function extractPdf(base64: string) {
  const file = Buffer.from(base64, 'base64');
  if (!file.subarray(0, 5).equals(Buffer.from('%PDF-')) || file.length > 1_500_000) throw new HttpError(400, 'Choose a valid PDF under 1.5 MB.');
  const child = spawn('pdftotext', ['-f', '1', '-l', '20', '-enc', 'UTF-8', '-', '-'], {
    shell: false, stdio: 'pipe', env: { PATH: process.env.PATH, LANG: 'C.UTF-8' },
  });
  const text = await new Promise<string>((accept, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new HttpError(422, 'PDF extraction took too long.')); }, 4000);
    let data = '';
    let clipped = false;
    child.stdout.setEncoding('utf8').on('data', part => {
      data += part;
      if (data.length > 16000) { data = data.slice(0, 16000); clipped = true; child.kill('SIGKILL'); }
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', () => { clearTimeout(timer); reject(new HttpError(422, 'Install Poppler (pdftotext) to extract PDFs.')); });
    child.once('close', code => {
      clearTimeout(timer);
      if ((code === 0 || clipped) && data.trim()) accept(data.trim());
      else reject(new HttpError(422, 'No selectable text was found in the first 20 pages.'));
    });
    child.stdin.end(file);
  });
  return { size: file.length, text, partial: true };
}
function compareSecret(provided: string, secret: string) {
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function createApp(options: { dbFile?: string; seed?: boolean; dev?: boolean; access?: string } = {}) {
  const db = new Store(options.dbFile ?? process.env.AGORA_DB ?? '.agora/agora.sqlite', options.seed ?? process.env.AGORA_NO_DEMO !== '1');
  const providers = new Providers(db);
  const clients = new Set<Response>();
  const engine = new Engine(db, providers, (type, payload) => {
    const chunk = 'event: ' + type + '\ndata: ' + JSON.stringify(payload) + '\n\n';
    for (const client of clients) {
      if (client.writableLength > 4_000_000) client.end();
      else client.write(chunk);
    }
  });
  const app = express();
  app.disable('x-powered-by');
  const access = options.access ?? process.env.AGORA_ACCESS_TOKEN;
  const port = process.env.PORT ?? '3000';
  const codespaceOrigin = process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
    ? `https://${process.env.CODESPACE_NAME}-${port}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}` : '';
  const extraOrigins = (process.env.AGORA_ALLOWED_ORIGINS ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const allowedHostnames = ['localhost', '127.0.0.1', '[::1]', ...[codespaceOrigin, ...extraOrigins].filter(Boolean).map(url => new URL(url).hostname)];
  app.use((req, res, next) => {
    let host: string;
    try { host = new URL('http://' + req.get('host')).hostname; }
    catch { return res.status(403).send('Invalid host.'); }
    if (!allowedHostnames.includes(host) && !access) return res.status(403).send('Unknown host. Configure AGORA_ALLOWED_ORIGINS for this private URL.');
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
    if (!options.dev) res.set('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
    if (access) {
      const auth = req.get('authorization') ?? '';
      const creds = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString() : '';
      if (!creds.startsWith('agora:') || !compareSecret(creds.slice(6), access)) {
        res.set('WWW-Authenticate', 'Basic realm="Agora"');
        return res.status(401).send('Sign in to Agora.');
      }
    }
    if (req.path.startsWith('/api') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('origin');
      const sameSite = req.get('sec-fetch-site');
      const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(host);
      if (sameSite && sameSite !== 'same-origin' ||
        origin && ![codespaceOrigin, ...extraOrigins, (localHost ? 'http://' : 'https://') + req.get('host')].includes(origin)) {
        return res.status(403).json({ error: 'Cross-origin changes are not allowed.' });
      }
      if (!req.is('application/json')) return res.status(415).json({ error: 'Use an application/json request.' });
    }
    next();
  });
  app.use('/api', express.json({ limit: '24mb' }));
  const roomFrom = (req: Request) => {
    const room = db.room(String(req.params.room));
    if (!room) throw new HttpError(404, 'Room not found.');
    return room;
  };
  const messageFrom = (req: Request, room: Room) => {
    const message = db.message(room.id, String(req.params.message));
    if (!message) throw new HttpError(404, 'Message not found.');
    return message;
  };
  const providerFrom = (req: Request) => z.enum(PROVIDERS).parse(req.params.provider);
  function record(room: Room, input: SendInput) {
    if (input.replyTo && !db.message(room.id, input.replyTo)) throw new HttpError(400, 'The reply target is no longer available.');
    if (input.targets?.some(id => !room.participants.some(person => person.id === id))) {
      throw new HttpError(400, 'One of the selected participants is no longer in this room.');
    }
    const message: Message = { id: uuid(), roomId: room.id, authorId: 'you', name: 'You', tone: 'sand', text: input.text,
      createdAt: now(), replyTo: input.replyTo, attachments: input.attachments, status: 'complete' };
    db.transaction(() => {
      db.saveRoom({ ...room, updatedAt: message.createdAt });
      db.saveMessage(message);
      db.set('activeRoom', room.id);
    });
    return message;
  }
  app.get('/api/health', (_req, res) => res.json({ status: 'ready' }));
  app.get('/api/events', (_req, res) => {
    if (clients.size >= 20) throw new HttpError(429, 'Too many live Agora tabs.');
    res.set({ 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write('event: active\ndata: ' + JSON.stringify(engine.active()) + '\n\n');
    clients.add(res);
    const keepalive = setInterval(() => res.write(': keepalive\n\n'), 12000);
    res.on('close', () => { clearInterval(keepalive); clients.delete(res); });
  });
  app.get('/api/state', (_req, res) => res.json({
    rooms: db.rooms(), preferences: db.preferences(), presets: db.presets(),
    activeRoom: db.get<string>('activeRoom', ''), active: engine.active(),
  }));
  app.put('/api/preferences', (req, res) => res.json(db.set('preferences', PrefsSchema.parse(req.body))));
  app.get('/api/search', (req, res) => {
    const query = String(req.query.q ?? '').trim().slice(0, 160).toLowerCase();
    if (!query) return res.json([]);
    const results = db.rooms().flatMap(room => [
      ...(room.name.toLowerCase().includes(query) ? [{ roomId: room.id, name: room.name, excerpt: room.purpose }] : []),
      ...db.messages(room.id).filter(message => message.text.toLowerCase().includes(query)).slice(0, 12)
        .map(message => ({ roomId: room.id, messageId: message.id, name: room.name, excerpt: message.text.slice(0, 180) })),
    ]).slice(0, 60);
    res.json(results);
  });
  app.post('/api/rooms', (req, res) => {
    const { name, purpose } = RoomFields.pick({ name: true, purpose: true }).partial({ purpose: true }).parse(req.body);
    const room = db.saveRoom({ ...newRoom(name), purpose: purpose ?? '' });
    db.set('activeRoom', room.id);
    res.status(201).json(room);
  });
  app.get('/api/rooms/:room', (req, res) => {
    const room = roomFrom(req);
    res.json({ room, messages: db.messages(room.id) });
  });
  app.post('/api/rooms/:room/visit', (req, res) => {
    db.set('activeRoom', roomFrom(req).id);
    res.json({ ok: true });
  });
  app.put('/api/rooms/:room', (req, res) => {
    const original = roomFrom(req);
    const fields = RoomFields.parse(req.body);
    if (fields.paused !== original.paused) engine.setPaused(original.id, fields.paused);
    res.json(db.saveRoom({ ...original, ...fields, updatedAt: now() }));
  });
  app.delete('/api/rooms/:room', (req, res) => {
    const room = roomFrom(req);
    engine.stop(room.id);
    db.deleteRoom(room.id);
    res.json({ ok: true });
  });
  app.post('/api/rooms/:room/duplicate', (req, res) => {
    const room = roomFrom(req);
    const at = z.string().max(80).optional().parse(req.body?.message);
    if (at && !db.message(room.id, at)) throw new HttpError(404, 'Branch message not found.');
    res.status(201).json(db.duplicate(room.id, at));
  });
  app.post('/api/rooms/:room/estimate', (req, res) => {
    const room = roomFrom(req);
    const input = SendSchema.parse(req.body);
    res.json(engine.estimate(room, input));
  });
  app.post('/api/rooms/:room/messages', (req, res) => {
    const room = roomFrom(req);
    const input = SendSchema.parse(req.body);
    const user = record(room, input);
    res.status(202).json(user);
    engine.send(room, input, user);
  });
  app.put('/api/rooms/:room/messages/:message', (req, res) => {
    const room = roomFrom(req);
    const message = messageFrom(req, room);
    if (message.authorId !== 'you') throw new HttpError(403, 'Only your own messages can be edited.');
    const text = z.string().trim().max(16000).parse(req.body?.text);
    if (!text && !message.attachments.length) throw new HttpError(400, 'Enter a message.');
    engine.stop(room.id);
    res.json(db.saveMessage({ ...message, text, edited: true }));
  });
  app.delete('/api/rooms/:room/messages/:message', (req, res) => {
    const room = roomFrom(req);
    const item = messageFrom(req, room);
    if (item.status === 'streaming') throw new HttpError(409, 'Stop this answer before deleting it.');
    if (item.authorId === 'you') engine.stop(room.id);
    db.deleteMessage(room.id, item.id);
    res.json({ ok: true });
  });
  app.post('/api/rooms/:room/messages/:message/regenerate', (req, res) => {
    const room = roomFrom(req);
    const item = messageFrom(req, room);
    const person = room.participants.find(person => person.id === item.authorId);
    const source = item.sourceId ?? item.replyTo;
    const user = source ? db.message(room.id, source) : db.messages(room.id).findLast(message => message.authorId === 'you' && message.createdAt <= item.createdAt);
    if (!person || !user || user.authorId !== 'you' || !person.limit || room.paused) throw new HttpError(409, 'The original prompt or an available participant is required.');
    engine.send(room, { text: user.text, replyTo: user.replyTo, attachments: user.attachments, targets: [person.id] },
      user, { person, phase: item.phase ?? 'Respond', independent: room.mode === 'Independent' });
    res.status(202).json({ ok: true });
  });
  app.post('/api/rooms/:room/stop', (req, res) => { engine.stop(roomFrom(req).id); res.json({ ok: true }); });
  app.post('/api/rooms/:room/skip', (req, res) => {
    const id = z.string().max(80).optional().parse(req.body?.message);
    if (!engine.skip(roomFrom(req).id, id)) throw new HttpError(409, 'No active answer to skip.');
    res.json({ ok: true });
  });
  app.post('/api/stop', (_req, res) => { engine.stop(); res.json({ ok: true }); });
  app.get('/api/providers', async (_req, res) => res.json(await Promise.all(PROVIDERS.map(id => providers.status(id)))));
  app.get('/api/providers/:provider', async (req, res) => res.json(await providers.status(providerFrom(req))));
  app.put('/api/providers/:provider', async (req, res) => {
    const id = providerFrom(req);
    const settings = ProviderSchema.parse(req.body);
    if (id !== 'mock' && settings.enabled && !settings.consent) throw new HttpError(400, 'Confirm eligible use before enabling this provider.');
    db.set('provider:' + id, settings);
    providers.invalidate(id);
    res.json(await providers.status(id));
  });
  app.post('/api/providers/:provider/check', async (req, res) => res.json(await providers.status(providerFrom(req), true)));
  app.get('/api/usage', (req, res) => res.json(db.usage(typeof req.query.room === 'string' ? req.query.room : undefined).slice(0, 1500)));
  app.post('/api/presets', (req, res) => {
    const participant = ParticipantSchema.parse(req.body);
    const presets = db.presets();
    if (presets.length >= 160) throw new HttpError(409, 'Remove an existing preset before adding more.');
    res.json(db.set('presets', [...presets, { ...participant, id: uuid() } satisfies Participant]));
  });
  app.delete('/api/presets/:preset', (req, res) => res.json(db.set('presets', db.presets().filter(person => person.id !== req.params.preset))));
  app.post('/api/attachments/pdf', async (req, res) => {
    const { name, base64 } = pdfSchema.parse(req.body);
    res.json(AttachmentSchema.parse({ name, mime: 'application/pdf', ...await extractPdf(base64) }));
  });
  app.get('/api/backup', (_req, res) => res.json(db.export()));
  app.get('/api/rooms/:room/export', (req, res) => {
    const room = roomFrom(req);
    if (req.query.format !== 'md') return res.json(db.export(room.id));
    const messages = db.messages(room.id).map(item =>
      '### ' + item.name + (item.provider === 'mock' ? ' · demo' : '') + '\n\n' + item.text +
      (item.attachments.length ? '\n\nAttachments: ' + item.attachments.map(a => a.name).join(', ') : ''));
    res.type('text/markdown').send(['# ' + room.name, room.purpose, ...messages].join('\n\n'));
  });
  app.post('/api/import', async (req, res) => {
    const replace = req.query.replace === 'true';
    const backup = BackupSchema.parse(req.body);
    if (replace) { engine.stop(); await engine.settle(); providers.invalidate(); }
    try { res.status(201).json(db.import(backup, replace)); }
    catch (error) { throw new HttpError(400, (error as Error).message); }
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));

  let devClose: (() => Promise<void>) | undefined;
  if (options.dev) {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true, hmr: false, allowedHosts: allowedHostnames }, appType: 'spa' });
    app.use(vite.middlewares);
    devClose = () => vite.close();
  } else {
    const assets = resolve('dist/client');
    app.use(express.static(assets));
    app.get('/{*path}', (_req, res) => res.sendFile(resolve(assets, 'index.html')));
  }
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message ?? 'Invalid input.' });
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if ((error as { type?: string })?.type === 'entity.too.large') return res.status(413).json({ error: 'This request is too large.' });
    if (error instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON.' });
    console.error('Agora request failed:', error instanceof Error ? error.name : 'unknown error');
    res.status(500).json({ error: 'Agora could not complete this request.' });
  });
  return { app, db, engine, async close() {
    engine.stop();
    for (const client of clients) client.end();
    await engine.settle();
    await devClose?.();
    db.close();
  } };
}
if (import.meta.main) {
  const port = Number(process.env.PORT ?? '3000');
  const host = process.env.AGORA_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) && !process.env.AGORA_ACCESS_TOKEN && process.env.CODESPACES !== 'true') {
    throw new Error('Set AGORA_ACCESS_TOKEN before listening outside loopback.');
  }
  process.umask(0o077);
  const instance = await createApp({ dev: process.argv.includes('--dev') });
  const server = instance.app.listen(port, host, () => console.log(`Agora is listening on http://${host}:${port}`));
  const shutdown = () => {
    server.close();
    void instance.close().catch(() => { process.exitCode = 1; });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
