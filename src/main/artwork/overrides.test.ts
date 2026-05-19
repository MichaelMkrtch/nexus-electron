import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'bun:test'

import {
  ARTWORK_OVERRIDE_KINDS,
  type ArtworkOverrideKind,
  type ArtworkOverrideRecord,
  type NewArtworkOverrideRecord
} from '../database/schema'
import { artworkUrlToPath } from '../library/artwork-url'
import { createArtworkOverrideService } from './overrides'
import type { ArtworkOverrideStore } from './overrides-store'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((tempRoot) => rm(tempRoot, { force: true, recursive: true }))
  )
})

describe('artwork override service', () => {
  it('copies a selected local image into app-owned storage and records a portable path', async () => {
    const tempRoot = await createTempRoot()
    const selectedImagePath = join(tempRoot, 'selected-cover.png')
    await writeFile(selectedImagePath, Buffer.from([1, 2, 3, 4]))
    const store = createInMemoryArtworkOverrideStore()
    const service = createArtworkOverrideService({
      userDataPath: tempRoot,
      store,
      dialog: {
        async showOpenDialog() {
          return {
            canceled: false,
            filePaths: [selectedImagePath],
            bookmarks: []
          }
        }
      }
    })

    const result = await service.pickLocalImageOverride(
      'steam:1091500',
      ARTWORK_OVERRIDE_KINDS.cover
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.override).toMatchObject({
      gameId: 'steam:1091500',
      kind: ARTWORK_OVERRIDE_KINDS.cover,
      source: 'local-file',
      originalFileName: 'selected-cover.png'
    })
    expect(result.override.storagePath).toMatch(/^artwork[\\/]/)
    expect(artworkUrlToPath(result.override.imageUrl)).toContain('artwork')
    expect(service.listByGameIds(['steam:1091500'])).toHaveLength(1)
  })

  it('downloads SteamGridDB artwork into managed storage before saving the override', async () => {
    const tempRoot = await createTempRoot()
    const store = createInMemoryArtworkOverrideStore()
    const service = createArtworkOverrideService({
      userDataPath: tempRoot,
      store,
      dialog: {
        async showOpenDialog() {
          throw new Error('dialog should not open')
        }
      },
      fetchImpl: async () =>
        new Response(Buffer.from([5, 6, 7]), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
    })

    const result = await service.setSteamGridDbImageOverride({
      gameId: 'steam:1091500',
      kind: ARTWORK_OVERRIDE_KINDS.cover,
      imageUrl: 'https://images.example.test/cover.png',
      imageId: 123
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.override).toMatchObject({
      gameId: 'steam:1091500',
      kind: ARTWORK_OVERRIDE_KINDS.cover,
      source: 'steamgriddb',
      sourceUrl: 'https://images.example.test/cover.png',
      sourceId: '123'
    })
    expect(artworkUrlToPath(result.override.imageUrl)).toContain('artwork')
  })
})

async function createTempRoot(): Promise<string> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'nexus-artwork-overrides-'))
  tempRoots.push(tempRoot)
  return tempRoot
}

function createInMemoryArtworkOverrideStore(): ArtworkOverrideStore {
  const records = new Map<string, ArtworkOverrideRecord>()

  return {
    listByGameIds(gameIds) {
      return Array.from(records.values()).filter((record) => gameIds.includes(record.gameId))
    },
    get(gameId, kind) {
      return records.get(getRecordKey(gameId, kind))
    },
    upsert(override) {
      const existingRecord = records.get(getRecordKey(override.gameId, override.kind))
      const savedRecord = toArtworkOverrideRecord(override, existingRecord?.createdAt)
      records.set(getRecordKey(savedRecord.gameId, savedRecord.kind), savedRecord)
      return savedRecord
    }
  }
}

function getRecordKey(gameId: string, kind: ArtworkOverrideKind): string {
  return `${gameId}:${kind}`
}

function toArtworkOverrideRecord(
  override: NewArtworkOverrideRecord,
  existingCreatedAt: string | undefined
): ArtworkOverrideRecord {
  return {
    gameId: override.gameId,
    kind: override.kind,
    storagePath: override.storagePath,
    source: override.source,
    sourceUrl: override.sourceUrl ?? null,
    sourceId: override.sourceId ?? null,
    originalFileName: override.originalFileName ?? null,
    mimeType: override.mimeType ?? null,
    fileSizeBytes: override.fileSizeBytes ?? null,
    contentHash: override.contentHash,
    createdAt: existingCreatedAt ?? override.createdAt,
    updatedAt: override.updatedAt
  }
}
