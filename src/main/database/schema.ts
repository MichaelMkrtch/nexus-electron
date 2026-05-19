import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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

export type ArtworkOverrideRecord = typeof artworkOverrides.$inferSelect
export type NewArtworkOverrideRecord = typeof artworkOverrides.$inferInsert
