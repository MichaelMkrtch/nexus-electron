import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const LIBRARY_GAME_SOURCES = {
  steam: 'steam'
} as const

export const LIBRARY_GAME_INSTALL_STATES = {
  installed: 'installed',
  missing: 'missing'
} as const

export const LIBRARY_GAME_EXECUTABLE_CONFIDENCE = {
  high: 'high',
  medium: 'medium',
  low: 'low',
  unresolved: 'unresolved'
} as const

export const ARTWORK_OVERRIDE_KINDS = {
  cover: 'cover',
  background: 'background'
} as const

export const ARTWORK_OVERRIDE_SOURCES = {
  localFile: 'local-file',
  steamGridDb: 'steamgriddb'
} as const

export type ArtworkOverrideKind =
  (typeof ARTWORK_OVERRIDE_KINDS)[keyof typeof ARTWORK_OVERRIDE_KINDS]
export type ArtworkOverrideSource =
  (typeof ARTWORK_OVERRIDE_SOURCES)[keyof typeof ARTWORK_OVERRIDE_SOURCES]

export const games = sqliteTable('games', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  source: text('source', {
    enum: [LIBRARY_GAME_SOURCES.steam]
  }).notNull(),
  installState: text('install_state', {
    enum: [LIBRARY_GAME_INSTALL_STATES.installed, LIBRARY_GAME_INSTALL_STATES.missing]
  }).notNull(),
  installDirectory: text('install_directory').notNull(),
  coverUrl: text('cover_url'),
  heroUrl: text('hero_url'),
  executablePath: text('executable_path'),
  executableConfidence: text('executable_confidence', {
    enum: [
      LIBRARY_GAME_EXECUTABLE_CONFIDENCE.high,
      LIBRARY_GAME_EXECUTABLE_CONFIDENCE.medium,
      LIBRARY_GAME_EXECUTABLE_CONFIDENCE.low,
      LIBRARY_GAME_EXECUTABLE_CONFIDENCE.unresolved
    ]
  }).notNull(),
  launchStrategyType: text('launch_strategy_type'),
  launchStrategyJson: text('launch_strategy_json'),
  hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
  lastPlayedAt: text('last_played_at'),
  firstDiscoveredAt: text('first_discovered_at').notNull(),
  lastScannedAt: text('last_scanned_at').notNull(),
  lastSeenInstalledAt: text('last_seen_installed_at'),
  missingSince: text('missing_since'),
  updatedAt: text('updated_at').notNull()
})

export const artworkOverrides = sqliteTable(
  'artwork_overrides',
  {
    gameId: text('game_id').notNull(),
    kind: text('kind', {
      enum: [ARTWORK_OVERRIDE_KINDS.cover, ARTWORK_OVERRIDE_KINDS.background]
    }).notNull(),
    storagePath: text('storage_path').notNull(),
    source: text('source', {
      enum: [ARTWORK_OVERRIDE_SOURCES.localFile, ARTWORK_OVERRIDE_SOURCES.steamGridDb]
    }).notNull(),
    sourceUrl: text('source_url'),
    sourceId: text('source_id'),
    originalFileName: text('original_file_name'),
    mimeType: text('mime_type'),
    fileSizeBytes: integer('file_size_bytes'),
    contentHash: text('content_hash').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => ({
    pk: primaryKey({ columns: [table.gameId, table.kind] })
  })
)

export type GameRecord = typeof games.$inferSelect
export type NewGameRecord = typeof games.$inferInsert
export type ArtworkOverrideRecord = typeof artworkOverrides.$inferSelect
export type NewArtworkOverrideRecord = typeof artworkOverrides.$inferInsert
