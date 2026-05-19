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
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('steam')),
      install_state TEXT NOT NULL CHECK (install_state IN ('installed', 'missing')),
      install_directory TEXT NOT NULL,
      cover_url TEXT,
      hero_url TEXT,
      executable_path TEXT,
      executable_confidence TEXT NOT NULL CHECK (
        executable_confidence IN ('high', 'medium', 'low', 'unresolved')
      ),
      launch_strategy_type TEXT,
      launch_strategy_json TEXT,
      hidden INTEGER NOT NULL DEFAULT 0,
      last_played_at TEXT,
      first_discovered_at TEXT NOT NULL,
      last_scanned_at TEXT NOT NULL,
      last_seen_installed_at TEXT,
      missing_since TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS games_source_idx
      ON games (source);

    CREATE INDEX IF NOT EXISTS games_title_idx
      ON games (title);

    CREATE INDEX IF NOT EXISTS games_hidden_idx
      ON games (hidden);

    CREATE INDEX IF NOT EXISTS games_last_played_at_idx
      ON games (last_played_at);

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

  migrateGamesInstallStateConstraint(sqlite)
  addColumnIfMissing(sqlite, 'games', 'last_seen_installed_at', 'TEXT')
  addColumnIfMissing(sqlite, 'games', 'missing_since', 'TEXT')
}

function migrateGamesInstallStateConstraint(sqlite: Database.Database): void {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'games'")
    .get() as { sql?: string } | undefined
  const createSql = row?.sql ?? ''
  if (!createSql.includes("install_state IN ('installed')")) return

  sqlite.exec(`
    ALTER TABLE games RENAME TO games_legacy_install_state;

    CREATE TABLE games (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('steam')),
      install_state TEXT NOT NULL CHECK (install_state IN ('installed', 'missing')),
      install_directory TEXT NOT NULL,
      cover_url TEXT,
      hero_url TEXT,
      executable_path TEXT,
      executable_confidence TEXT NOT NULL CHECK (
        executable_confidence IN ('high', 'medium', 'low', 'unresolved')
      ),
      launch_strategy_type TEXT,
      launch_strategy_json TEXT,
      hidden INTEGER NOT NULL DEFAULT 0,
      last_played_at TEXT,
      first_discovered_at TEXT NOT NULL,
      last_scanned_at TEXT NOT NULL,
      last_seen_installed_at TEXT,
      missing_since TEXT,
      updated_at TEXT NOT NULL
    );

    INSERT INTO games (
      id,
      title,
      source,
      install_state,
      install_directory,
      cover_url,
      hero_url,
      executable_path,
      executable_confidence,
      launch_strategy_type,
      launch_strategy_json,
      hidden,
      last_played_at,
      first_discovered_at,
      last_scanned_at,
      last_seen_installed_at,
      missing_since,
      updated_at
    )
    SELECT
      id,
      title,
      source,
      install_state,
      install_directory,
      cover_url,
      hero_url,
      executable_path,
      executable_confidence,
      launch_strategy_type,
      launch_strategy_json,
      hidden,
      last_played_at,
      first_discovered_at,
      last_scanned_at,
      last_scanned_at,
      NULL,
      updated_at
    FROM games_legacy_install_state;

    DROP TABLE games_legacy_install_state;
  `)
}

function addColumnIfMissing(
  sqlite: Database.Database,
  tableName: string,
  columnName: string,
  definition: string
): void {
  const columns = sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string
  }>
  if (columns.some((column) => column.name === columnName)) return

  sqlite.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`)
}
