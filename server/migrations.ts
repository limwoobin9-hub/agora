// Consecutive migrations run in a single transaction and update user_version.
export const migrations = [
  `
  CREATE TABLE rooms (id TEXT PRIMARY KEY, updated TEXT NOT NULL, payload TEXT NOT NULL);
  CREATE TABLE messages (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, payload TEXT NOT NULL);
  CREATE INDEX message_room ON messages(room_id);
  CREATE TABLE usage (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, payload TEXT NOT NULL);
  CREATE INDEX usage_room ON usage(room_id);
  CREATE TABLE settings (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
  `,
  `
  CREATE TABLE attachments (id TEXT PRIMARY KEY, pending_room TEXT, created_at INTEGER NOT NULL, payload TEXT NOT NULL);
  CREATE INDEX attachment_pending_room ON attachments(pending_room);
  CREATE TABLE message_files (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE RESTRICT,
    PRIMARY KEY (message_id, file_id)
  );
  CREATE INDEX message_file_id ON message_files(file_id);
  CREATE VIRTUAL TABLE attachment_chunks USING fts5(file_id, ordinal UNINDEXED, page UNINDEXED, text);
  `,
];
