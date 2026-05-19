import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative } from 'node:path'

import type { OpenDialogOptions } from 'electron'

import {
  ARTWORK_OVERRIDE_KINDS,
  ARTWORK_OVERRIDE_SOURCES,
  type ArtworkOverrideKind,
  type ArtworkOverrideSource
} from '../database/schema'
import { pathToArtworkUrl } from '../library/artwork-url'
import type { ArtworkOverrideStore } from './overrides-store'

const ARTWORK_STORAGE_DIRECTORY = 'artwork'
const ARTWORK_OVERRIDE_DIRECTORY = 'overrides'
const SUPPORTED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp'])

export type ArtworkOverrideView = {
  gameId: string
  kind: ArtworkOverrideKind
  imageUrl: string
  storagePath: string
  source: ArtworkOverrideSource
  sourceUrl?: string
  sourceId?: string
  originalFileName?: string
  contentHash: string
  updatedAt: string
}

export type SetArtworkOverrideResult =
  | { ok: true; override: ArtworkOverrideView }
  | {
      ok: false
      reason: 'cancelled' | 'invalid-input' | 'file-error' | 'network-error'
      error: string
    }

type DialogProvider = {
  showOpenDialog: (options: OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>
}

type CreateArtworkOverrideServiceOptions = {
  userDataPath: string
  store: ArtworkOverrideStore
  dialog: DialogProvider
  fetchImpl?: typeof fetch
}

export type ArtworkOverrideService = {
  storageRoot: string
  listByGameIds: (gameIds: string[]) => ArtworkOverrideView[]
  pickLocalImageOverride: (
    gameId: string,
    kind: ArtworkOverrideKind
  ) => Promise<SetArtworkOverrideResult>
  setSteamGridDbImageOverride: (options: {
    gameId: string
    kind: ArtworkOverrideKind
    imageUrl: string
    imageId?: number | string
    originalFileName?: string
  }) => Promise<SetArtworkOverrideResult>
}

export function createArtworkOverrideService({
  userDataPath,
  store,
  dialog,
  fetchImpl = fetch
}: CreateArtworkOverrideServiceOptions): ArtworkOverrideService {
  const storageRoot = join(userDataPath, ARTWORK_STORAGE_DIRECTORY)

  return {
    storageRoot,

    listByGameIds(gameIds) {
      return store.listByGameIds(gameIds).map(toArtworkOverrideView)
    },

    async pickLocalImageOverride(gameId, kind) {
      const validationError = validateOverrideRequest(gameId, kind)
      if (validationError) return validationError

      const result = await dialog.showOpenDialog({
        title: `Select ${kind} image`,
        properties: ['openFile'],
        filters: [
          {
            name: 'Images',
            extensions: ['jpg', 'jpeg', 'png', 'webp']
          }
        ]
      })

      if (result.canceled || result.filePaths.length === 0) {
        return {
          ok: false,
          reason: 'cancelled',
          error: 'No image was selected.'
        }
      }

      return saveImageOverride({
        gameId,
        kind,
        source: ARTWORK_OVERRIDE_SOURCES.localFile,
        sourcePath: result.filePaths[0],
        originalFileName: basename(result.filePaths[0] ?? '')
      })
    },

    async setSteamGridDbImageOverride(options) {
      const validationError = validateOverrideRequest(options.gameId, options.kind)
      if (validationError) return validationError

      if (!isSupportedImageUrl(options.imageUrl)) {
        return {
          ok: false,
          reason: 'invalid-input',
          error: 'SteamGridDB artwork must be a supported image URL.'
        }
      }

      try {
        const response = await fetchImpl(options.imageUrl)
        if (!response.ok) {
          return {
            ok: false,
            reason: 'network-error',
            error: `Failed to download artwork image (${response.status}).`
          }
        }

        const imageBuffer = Buffer.from(await response.arrayBuffer())
        return saveImageOverride({
          gameId: options.gameId,
          kind: options.kind,
          source: ARTWORK_OVERRIDE_SOURCES.steamGridDb,
          sourceUrl: options.imageUrl,
          sourceId: options.imageId === undefined ? undefined : String(options.imageId),
          originalFileName:
            options.originalFileName ?? basename(new URL(options.imageUrl).pathname),
          imageBuffer
        })
      } catch (error) {
        return {
          ok: false,
          reason: 'network-error',
          error: error instanceof Error ? error.message : 'Failed to download artwork image.'
        }
      }
    }
  }

  async function saveImageOverride(options: {
    gameId: string
    kind: ArtworkOverrideKind
    source: ArtworkOverrideSource
    sourcePath?: string
    sourceUrl?: string
    sourceId?: string
    originalFileName?: string
    imageBuffer?: Buffer
  }): Promise<SetArtworkOverrideResult> {
    try {
      const imageBuffer = options.imageBuffer ?? (await readFile(options.sourcePath ?? ''))
      const extension = getImageExtension(options.originalFileName ?? options.sourcePath)
      if (!extension) {
        return {
          ok: false,
          reason: 'invalid-input',
          error: 'Selected artwork must be a JPG, PNG, or WebP image.'
        }
      }

      const contentHash = hashBuffer(imageBuffer)
      const storagePath = await writeManagedArtworkFile({
        gameId: options.gameId,
        kind: options.kind,
        extension,
        contentHash,
        imageBuffer
      })
      const now = new Date().toISOString()
      const existingOverride = store.get(options.gameId, options.kind)
      const savedOverride = store.upsert({
        gameId: options.gameId,
        kind: options.kind,
        storagePath: toStoredRelativePath(storagePath),
        source: options.source,
        sourceUrl: options.sourceUrl,
        sourceId: options.sourceId,
        originalFileName: options.originalFileName,
        mimeType: getMimeType(extension),
        fileSizeBytes: imageBuffer.byteLength,
        contentHash,
        createdAt: existingOverride?.createdAt ?? now,
        updatedAt: now
      })

      return {
        ok: true,
        override: toArtworkOverrideView(savedOverride)
      }
    } catch (error) {
      return {
        ok: false,
        reason: 'file-error',
        error: error instanceof Error ? error.message : 'Failed to save artwork override.'
      }
    }
  }

  async function writeManagedArtworkFile(options: {
    gameId: string
    kind: ArtworkOverrideKind
    extension: string
    contentHash: string
    imageBuffer: Buffer
  }): Promise<string> {
    const directory = join(
      storageRoot,
      ARTWORK_OVERRIDE_DIRECTORY,
      sanitizePathSegment(options.gameId)
    )
    await mkdir(directory, { recursive: true })

    const fileName = `${options.kind}-${options.contentHash.slice(0, 24)}${options.extension}`
    const filePath = join(directory, fileName)
    await writeFile(filePath, options.imageBuffer)
    return filePath
  }

  function toStoredRelativePath(storagePath: string): string {
    return relative(userDataPath, storagePath)
  }

  function toAbsoluteStoragePath(storagePath: string): string {
    return join(userDataPath, storagePath)
  }

  function toArtworkOverrideView(record: {
    gameId: string
    kind: ArtworkOverrideKind
    storagePath: string
    source: ArtworkOverrideSource
    sourceUrl: string | null
    sourceId: string | null
    originalFileName: string | null
    contentHash: string
    updatedAt: string
  }): ArtworkOverrideView {
    const absoluteStoragePath = toAbsoluteStoragePath(record.storagePath)

    return {
      gameId: record.gameId,
      kind: record.kind,
      imageUrl: pathToArtworkUrl(absoluteStoragePath),
      storagePath: record.storagePath,
      source: record.source,
      sourceUrl: record.sourceUrl ?? undefined,
      sourceId: record.sourceId ?? undefined,
      originalFileName: record.originalFileName ?? undefined,
      contentHash: record.contentHash,
      updatedAt: record.updatedAt
    }
  }
}

function validateOverrideRequest(
  gameId: string,
  kind: ArtworkOverrideKind
): SetArtworkOverrideResult | undefined {
  if (!gameId.trim()) {
    return {
      ok: false,
      reason: 'invalid-input',
      error: 'A game id is required to save artwork.'
    }
  }

  if (!Object.values(ARTWORK_OVERRIDE_KINDS).includes(kind)) {
    return {
      ok: false,
      reason: 'invalid-input',
      error: 'Unsupported artwork type.'
    }
  }

  return undefined
}

function isSupportedImageUrl(url: string): boolean {
  try {
    const parsedUrl = new URL(url)
    return parsedUrl.protocol === 'https:' && Boolean(getImageExtension(parsedUrl.pathname))
  } catch {
    return false
  }
}

function getImageExtension(path: string | undefined): string | undefined {
  const extension = extname(path ?? '').toLowerCase()
  if (!SUPPORTED_IMAGE_EXTENSIONS.has(extension)) return undefined
  return extension === '.jpeg' ? '.jpg' : extension
}

function getMimeType(extension: string): string {
  if (extension === '.png') return 'image/png'
  if (extension === '.webp') return 'image/webp'
  return 'image/jpeg'
}

function hashBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function sanitizePathSegment(segment: string): string {
  const sanitizedSegment = segment.replace(/[^a-z0-9._-]+/gi, '_').replace(/^_+|_+$/g, '')
  return sanitizedSegment || 'game'
}
