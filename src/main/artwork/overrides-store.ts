import { and, eq, inArray } from 'drizzle-orm'

import type { NexusDatabase } from '../database/client'
import {
  artworkOverrides,
  type ArtworkOverrideKind,
  type ArtworkOverrideRecord,
  type NewArtworkOverrideRecord
} from '../database/schema'

export type ArtworkOverrideStore = {
  listByGameIds: (gameIds: string[]) => ArtworkOverrideRecord[]
  get: (gameId: string, kind: ArtworkOverrideKind) => ArtworkOverrideRecord | undefined
  upsert: (override: NewArtworkOverrideRecord) => ArtworkOverrideRecord
}

export function createArtworkOverrideStore(database: NexusDatabase): ArtworkOverrideStore {
  const { db } = database

  function get(gameId: string, kind: ArtworkOverrideKind): ArtworkOverrideRecord | undefined {
    return db
      .select()
      .from(artworkOverrides)
      .where(and(eq(artworkOverrides.gameId, gameId), eq(artworkOverrides.kind, kind)))
      .get()
  }

  return {
    listByGameIds(gameIds) {
      const uniqueGameIds = Array.from(new Set(gameIds.filter(Boolean)))
      if (uniqueGameIds.length === 0) return []

      return db
        .select()
        .from(artworkOverrides)
        .where(inArray(artworkOverrides.gameId, uniqueGameIds))
        .all()
    },

    get,

    upsert(override) {
      db.insert(artworkOverrides)
        .values(override)
        .onConflictDoUpdate({
          target: [artworkOverrides.gameId, artworkOverrides.kind],
          set: {
            storagePath: override.storagePath,
            source: override.source,
            sourceUrl: override.sourceUrl,
            sourceId: override.sourceId,
            originalFileName: override.originalFileName,
            mimeType: override.mimeType,
            fileSizeBytes: override.fileSizeBytes,
            contentHash: override.contentHash,
            updatedAt: override.updatedAt
          }
        })
        .run()

      const savedOverride = get(override.gameId, override.kind)
      if (!savedOverride) {
        throw new Error('Artwork override was not saved.')
      }

      return savedOverride
    }
  }
}
