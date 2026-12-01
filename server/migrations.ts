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
];
