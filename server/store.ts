import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Message, Participant, Preferences, ProviderId, ProviderSettings, Room, StoredAttachment, Usage } from '../src/domain.ts';
import { DEFAULT_LIMITS, DEFAULT_PREFS, makeParticipant, MOCK_MODELS, PROVIDERS } from '../src/domain.ts';
import { migrations } from './migrations.ts';

export const uuid = () => randomUUID();
export const now = () => new Date().toISOString();
export function newRoom(name: string): Room {
  return { id: uuid(), name, purpose: '', participants: [], mode: 'Group Chat', parallel: false, favorite: false,
    paused: false, createdAt: now(), updatedAt: now(), limits: { ...DEFAULT_LIMITS } };
}
export const defaultProvider = (id: ProviderId): ProviderSettings => ({
  enabled: id === 'mock', consent: false, endpoint: '', models: id === 'mock' ? MOCK_MODELS : [], scenario: 'none',
});
type RoomBundle = { room: Room; messages: Message[]; usage: Usage[] };
export type Backup = {
  version: 1; rooms: RoomBundle[]; activeRoom?: string; preferences?: Preferences; presets?: Participant[]; providers?: Partial<Record<ProviderId, ProviderSettings>>;
};

export interface AttachmentChunk { ordinal: number; page: number | null; text: string }

export class Store {
  private db: DatabaseSync;
  constructor(file: string, seed: boolean) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
    if (version > migrations.length) throw new Error('This database was created by a newer version of Agora');
    for (const [i, sql] of migrations.entries()) {
      if (i < version) continue;
      this.transaction(() => this.db.exec(sql + 'PRAGMA user_version = ' + (i + 1)));
    }
    this.transaction(() => {
      for (const room of this.rooms()) {
        for (const message of this.messages(room.id).filter(item => item.status === 'streaming')) {
          this.saveMessage({ ...message, status: 'stopped', error: 'Server restarted during generation.' });
        }
      }
      for (const entry of this.usage().filter(item => item.outcome === 'running')) {
        this.saveUsage({ ...entry, outcome: 'stopped', error: 'Server restarted during generation.' });
      }
      if (!this.get('initialized', false)) {
        if (seed) this.seed();
        this.set('initialized', true);
      }
    });
  }
  close() { this.db.close(); }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private all<T>(sql: string, ...args: string[]): T[] {
    return this.db.prepare(sql).all(...args).map(item => JSON.parse(String(item.payload)) as T);
  }
  rooms() { return this.all<Room>('SELECT payload FROM rooms ORDER BY updated DESC, rowid DESC'); }
  room(id: string) { return this.all<Room>('SELECT payload FROM rooms WHERE id = ?', id)[0]; }
  saveRoom(room: Room) {
    this.db.prepare('INSERT INTO rooms VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated = excluded.updated, payload = excluded.payload')
      .run(room.id, room.updatedAt, JSON.stringify(room));
    return room;
  }
  deleteRoom(id: string) { this.db.prepare('DELETE FROM rooms WHERE id = ?').run(id); }
  messages(id: string) { return this.all<Message>('SELECT payload FROM messages WHERE room_id = ? ORDER BY rowid', id); }
  message(roomId: string, id: string) {
    return this.all<Message>('SELECT payload FROM messages WHERE room_id = ? AND id = ?', roomId, id)[0];
  }
  saveMessage(message: Message) {
    this.db.prepare('INSERT INTO messages VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
      .run(message.id, message.roomId, JSON.stringify(message));
    for (const file of message.attachments) {
      if (file.id) this.db.prepare('INSERT OR IGNORE INTO message_files VALUES (?, ?)').run(message.id, file.id);
    }
    return message;
  }
  attachment(id: string, pendingRoom?: string) {
    return pendingRoom === undefined
      ? this.all<StoredAttachment>('SELECT payload FROM attachments WHERE id = ? AND pending_room IS NULL', id)[0]
      : this.all<StoredAttachment>('SELECT payload FROM attachments WHERE id = ? AND pending_room = ?', id, pendingRoom)[0];
  }
  hasAttachment(id: string) {
    return !!this.db.prepare('SELECT 1 FROM attachments WHERE id = ?').get(id);
  }
  addAttachment(file: StoredAttachment, pendingRoom: string | null) {
    this.db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?)').run(file.id, pendingRoom, Date.now(), JSON.stringify(file));
  }
  pendingCount(roomId: string) {
    return Number(this.db.prepare('SELECT count(*) AS n FROM attachments WHERE pending_room = ?').get(roomId)?.n);
  }
  claimAttachment(id: string, roomId: string) {
    return this.db.prepare('UPDATE attachments SET pending_room = NULL WHERE id = ? AND pending_room = ?').run(id, roomId).changes === 1;
  }
  attachedFile(roomId: string, id: string) {
    return this.all<StoredAttachment>(`
      SELECT a.payload FROM attachments a WHERE a.id = ? AND EXISTS (
        SELECT 1 FROM message_files f JOIN messages m ON m.id = f.message_id WHERE f.file_id = a.id AND m.room_id = ?
      )
    `, id, roomId)[0];
  }
  collectableAttachments(before: number) {
    return this.db.prepare(`
      SELECT a.id FROM attachments a WHERE NOT EXISTS (SELECT 1 FROM message_files f WHERE f.file_id = a.id)
        AND (a.pending_room IS NULL OR a.created_at < ? OR NOT EXISTS (SELECT 1 FROM rooms r WHERE r.id = a.pending_room))
    `).all(before).map(row => String(row.id));
  }
  dropAttachment(id: string) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM attachment_chunks WHERE attachment_chunks MATCH ?').run('file_id:"' + id + '"');
    });
  }
  indexAttachment(id: string, chunks: AttachmentChunk[]) {
    const insert = this.db.prepare('INSERT INTO attachment_chunks VALUES (?, ?, ?, ?)');
    this.transaction(() => {
      for (const chunk of chunks) insert.run(id, chunk.ordinal, chunk.page, chunk.text);
    });
  }
  findAttachmentChunks(id: string, terms: string[], limit: number) {
    const file = 'file_id:"' + id + '"';
    if (terms.length) {
      const query = file + ' AND text:(' + terms.map(term => '"' + term + '"').join(' OR ') + ')';
      const rows = this.db.prepare(`
        SELECT ordinal, page, text FROM attachment_chunks WHERE attachment_chunks MATCH ?
        ORDER BY bm25(attachment_chunks, 0, 0, 0, 1), rowid LIMIT ?
      `).all(query, limit) as unknown as AttachmentChunk[];
      if (rows.length) return rows;
    }
    return this.db.prepare('SELECT ordinal, page, text FROM attachment_chunks WHERE attachment_chunks MATCH ? ORDER BY rowid LIMIT ?')
      .all(file, limit) as unknown as AttachmentChunk[];
  }
  deleteMessage(roomId: string, id: string) {
    this.db.prepare('DELETE FROM messages WHERE room_id = ? AND id = ?').run(roomId, id);
  }
  usage(roomId?: string) {
    return roomId ? this.all<Usage>('SELECT payload FROM usage WHERE room_id = ? ORDER BY rowid DESC', roomId)
      : this.all<Usage>('SELECT payload FROM usage ORDER BY rowid DESC');
  }
  saveUsage(entry: Usage) {
    this.db.prepare('INSERT INTO usage VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
      .run(entry.id, entry.roomId, JSON.stringify(entry));
  }
  get<T>(key: string, fallback: T): T { return this.all<T>('SELECT payload FROM settings WHERE key = ?', key)[0] ?? fallback; }
  set<T>(key: string, payload: T): T {
    this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET payload = excluded.payload').run(key, JSON.stringify(payload));
    return payload;
  }
  preferences() { return this.get('preferences', DEFAULT_PREFS); }
  presets() { return this.get<Participant[]>('presets', []); }
  provider(id: ProviderId) { return this.get('provider:' + id, defaultProvider(id)); }
  export(id?: string): Backup {
    const rooms = (id ? this.rooms().filter(room => room.id === id) : this.rooms()).map(room => ({
      room, messages: this.messages(room.id), usage: this.usage(room.id).reverse(),
    }));
    return id ? { version: 1, rooms } : {
      version: 1, rooms, activeRoom: this.get('activeRoom', '') || undefined, preferences: this.preferences(), presets: this.presets(),
      providers: Object.fromEntries(PROVIDERS.map(provider => [provider, this.provider(provider)])),
    };
  }
  import(backup: Backup, replace: boolean) {
    return this.transaction(() => {
      if (replace) {
        this.db.exec('DELETE FROM rooms; DELETE FROM settings');
        this.set('initialized', true);
        if (backup.preferences) this.set('preferences', backup.preferences);
        if (backup.presets) this.set('presets', backup.presets);
        // A backup may come from another machine. New connections require fresh consent.
        for (const [key, provider] of Object.entries(backup.providers ?? {})) {
          this.set('provider:' + key, { ...provider, enabled: key === 'mock', consent: false });
        }
      }
      const ids = new Map(backup.rooms.map(({ room }) => [room.id, replace ? room.id : uuid()]));
      if (ids.size !== backup.rooms.length) throw new Error('Backup contains duplicate room IDs.');
      if (replace && backup.activeRoom && ids.has(backup.activeRoom)) this.set('activeRoom', backup.activeRoom);
      return backup.rooms.map(bundle => {
        const parent = bundle.room.branchedFrom;
        return this.copyBundle(bundle, ids.get(bundle.room.id)!, replace, parent ? ids.get(parent) : undefined);
      });
    });
  }
  duplicate(id: string, at?: string) {
    const original = this.room(id)!;
    const messages = this.messages(id);
    const end = at ? messages.findIndex(message => message.id === at) + 1 : messages.length;
    if (at && !end) throw new Error('Branch message no longer exists.');
    const suffix = at ? ' · branch' : ' · copy';
    const room = { ...original, name: original.name.slice(0, 80 - suffix.length) + suffix, favorite: false };
    return this.transaction(() => this.copyBundle({ room, messages: messages.slice(0, end), usage: [] }, uuid(), false, at ? id : undefined));
  }
  private copyBundle(bundle: RoomBundle, id: string, preserve: boolean, parent?: string) {
    const stamp = now();
    const room = this.saveRoom({
      ...bundle.room, id, branchedFrom: parent, paused: false,
      createdAt: preserve ? bundle.room.createdAt : stamp, updatedAt: preserve ? bundle.room.updatedAt : stamp,
    });
    const messages = new Map(bundle.messages.map(item => [item.id, preserve ? item.id : uuid()]));
    if (messages.size !== bundle.messages.length) throw new Error('Backup contains duplicate message IDs.');
    for (const item of bundle.messages) {
      if (this.db.prepare('SELECT 1 FROM messages WHERE id = ?').get(messages.get(item.id)!)) throw new Error('Backup contains duplicate message IDs.');
      this.saveMessage({ ...item, id: messages.get(item.id)!, roomId: id, replyTo: item.replyTo ? messages.get(item.replyTo) : undefined,
        attachments: item.attachments.map(file => {
          if (!file.id) return file;
          const stored = this.attachment(file.id);
          if (!stored) throw new Error('An attachment is unavailable. Import a full Agora archive to restore its files.');
          return stored;
        }),
        sourceId: item.sourceId ? messages.get(item.sourceId) : undefined, status: item.status === 'streaming' ? 'stopped' : item.status, runId: undefined });
    }
    for (const item of bundle.usage) {
      if (preserve && this.db.prepare('SELECT 1 FROM usage WHERE id = ?').get(item.id)) throw new Error('Backup contains duplicate call IDs.');
      this.saveUsage({ ...item, id: preserve ? item.id : uuid(), roomId: id, messageId: item.messageId ? messages.get(item.messageId) : undefined,
        outcome: item.outcome === 'running' ? 'stopped' : item.outcome });
    }
    return room;
  }
  private seed() {
    const atlas = { ...makeParticipant(uuid(), 'Atlas', 'mint'), role: 'Systems thinker', model: 'mock-balanced' };
    const sage = { ...makeParticipant(uuid(), 'Sage', 'violet'), role: 'Critical reviewer', model: 'mock-deep' };
    const nova = { ...makeParticipant(uuid(), 'Nova', 'blue'), role: 'Creative explorer', model: 'mock-swift', reasoning: 'low' };
    const room = this.saveRoom({ ...newRoom('Local-first wiki'), favorite: true,
      purpose: 'Explore the architecture for an offline wiki search engine.', participants: [atlas, sage, nova] });
    const day = new Date(Date.now() - 12 * 60000);
    const write = (person: Participant | null, text: string, minute: number, replyTo?: string) => this.saveMessage({
      id: uuid(), roomId: room.id, authorId: person?.id ?? 'you', name: person?.name ?? 'You',
      tone: person?.tone ?? 'sand', text, createdAt: new Date(day.getTime() + minute * 60000).toISOString(),
      status: 'complete', model: person?.model, reasoning: person?.reasoning, provider: person?.provider, replyTo, attachments: [],
    });
    write(null, 'What would be a good architecture for an offline wiki search engine?', 0);
    const first = write(atlas, 'I’d start with **SQLite and FTS5**. You can keep the articles and the full-text index on disk, query them together, and ship the whole thing as one file.\n\nFor a desktop app, that’s enough to get a useful first version running.', 0);
    write(sage, 'That works well on desktop. For a browser-only wiki, I’d try **SQLite compiled to WebAssembly** with OPFS. Check the storage quota before committing to that approach.', 1, first.id);
    write(nova, 'We could ship the index in topic-sized chunks. A physics reader could skip the history index entirely. We should measure the download savings and the cost of searching across topics.', 1);
    const question = write(null, '**@Atlas** Could that still work if the wiki is 100 GB?', 2);
    write(atlas, 'Yes, if the index stays on disk and queries only read the pages they need. I’d benchmark cold-start searches first, since those will show whether disk reads are the bottleneck.', 2, question.id);
    this.saveRoom({ ...newRoom('Reading group'), participants: [makeParticipant(uuid(), 'Sage', 'violet')] });
    this.saveRoom({ ...newRoom('Ideas & experiments'), participants: [makeParticipant(uuid(), 'Nova', 'blue')] });
    this.set('activeRoom', room.id);
  }
}
