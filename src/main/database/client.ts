import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'

import * as schema from './schema'

export type NexusDatabase = {
  sqlite: Database.Database
  db: BetterSQLite3Database<typeof schema>
}

const DATABASE_FILE_NAME = 'nexus.sqlite'

export function createNexusDatabase(userDataPath: string): NexusDatabase {
  mkdirSync(userDataPath, { recursive: true })

  const sqlite = new Database(join(userDataPath, DATABASE_FILE_NAME))
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('busy_timeout = 5000')
  ensureSchema(sqlite)

  return {
    sqlite,
    db: drizzle(sqlite, { schema })
  }
}

function ensureSchema(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS artwork_overrides (
      game_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('cover', 'background')),
      storage_path TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('local-file', 'steamgriddb')),
      source_url TEXT,
      source_id TEXT,
      original_file_name TEXT,
      mime_type TEXT,
      file_size_bytes INTEGER,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (game_id, kind)
    );

    CREATE INDEX IF NOT EXISTS artwork_overrides_game_id_idx
      ON artwork_overrides (game_id);

    CREATE INDEX IF NOT EXISTS artwork_overrides_updated_at_idx
      ON artwork_overrides (updated_at);
  `)
}
