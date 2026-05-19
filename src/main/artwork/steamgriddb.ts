import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const STEAMGRIDDB_API_BASE_URL = 'https://www.steamgriddb.com/api/v2'
const SQUARE_GRID_DIMENSIONS = '1024x1024'

export type SteamGridDbArtworkOption = {
  id: number
  url: string
  thumbnailUrl?: string
  width: 1024
  height: 1024
  style: string[]
  score: number
  nsfw: boolean
  humor: boolean
}

export type SteamGridDbArtworkErrorReason =
  | 'missing-api-key'
  | 'invalid-game-id'
  | 'network-error'
  | 'bad-response'

export type ListSquareGridOptionsResult =
  | { ok: true; options: SteamGridDbArtworkOption[] }
  | { ok: false; reason: SteamGridDbArtworkErrorReason; error: string }

export type SteamGridDbClient = {
  listSquareGridOptions: (gameId: string) => Promise<ListSquareGridOptionsResult>
}

type SteamGridDbClientOptions = {
  getApiKey: () => Promise<string | undefined> | string | undefined
  fetchImpl?: typeof fetch
  baseUrl?: string
}

type SteamGridDbResponse = {
  success?: unknown
  data?: unknown
  errors?: unknown
}

type SteamGridDbImageRecord = {
  id?: unknown
  url?: unknown
  thumb?: unknown
  width?: unknown
  height?: unknown
  style?: unknown
  score?: unknown
  nsfw?: unknown
  humor?: unknown
}

export function createSteamGridDbClient({
  getApiKey,
  fetchImpl = fetch,
  baseUrl = STEAMGRIDDB_API_BASE_URL
}: SteamGridDbClientOptions): SteamGridDbClient {
  return {
    async listSquareGridOptions(gameId) {
      const appId = parseSteamAppId(gameId)
      if (!appId) {
        return {
          ok: false,
          reason: 'invalid-game-id',
          error: 'SteamGridDB artwork lookup currently requires a Steam game id.'
        }
      }

      const apiKey = normalizeApiKey(await getApiKey())
      if (!apiKey) {
        return {
          ok: false,
          reason: 'missing-api-key',
          error: 'SteamGridDB API key is not configured.'
        }
      }

      try {
        const response = await requestSteamGridDb(
          fetchImpl,
          baseUrl,
          apiKey,
          `/grids/steam/${appId}`,
          {
            dimensions: SQUARE_GRID_DIMENSIONS,
            types: 'static'
          }
        )

        if (!response.success || !Array.isArray(response.data)) {
          return {
            ok: false,
            reason: 'bad-response',
            error: readSteamGridDbError(response) ?? 'SteamGridDB returned an unexpected response.'
          }
        }

        return {
          ok: true,
          options: toSquareGridOptions(response.data)
        }
      } catch (error) {
        return {
          ok: false,
          reason: 'network-error',
          error: error instanceof Error ? error.message : 'SteamGridDB request failed.'
        }
      }
    }
  }
}

export function createSteamGridDbApiKeyLoader(
  getUserDataPath: () => string
): () => Promise<string | undefined> {
  return async () => {
    const environmentKey = normalizeApiKey(process.env.STEAMGRIDDB_API_KEY)
    if (environmentKey) return environmentKey

    try {
      const keyFile = join(getUserDataPath(), 'secrets', 'steamgriddb-api-key.txt')
      return normalizeApiKey(await readFile(keyFile, 'utf8'))
    } catch {
      return undefined
    }
  }
}

export function parseSteamAppId(gameId: string): string | undefined {
  const match = /^steam:(\d+)$/.exec(gameId)
  return match?.[1]
}

function normalizeApiKey(apiKey: string | undefined): string | undefined {
  const normalizedKey = apiKey?.trim()
  return normalizedKey || undefined
}

async function requestSteamGridDb(
  fetchImpl: typeof fetch,
  baseUrl: string,
  apiKey: string,
  pathname: string,
  query: Record<string, string>
): Promise<SteamGridDbResponse> {
  const url = new URL(`${baseUrl.replace(/\/$/, '')}${pathname}`)
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value)
  }

  const response = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json'
    }
  })

  const body = (await response.json()) as SteamGridDbResponse
  if (!response.ok) {
    throw new Error(
      readSteamGridDbError(body) ?? `SteamGridDB request failed with ${response.status}.`
    )
  }

  return body
}

function toSquareGridOptions(records: unknown[]): SteamGridDbArtworkOption[] {
  const options: SteamGridDbArtworkOption[] = []
  const seenUrls = new Set<string>()

  for (const record of records) {
    const option = toSquareGridOption(record)
    if (!option || seenUrls.has(option.url)) continue

    seenUrls.add(option.url)
    options.push(option)
  }

  return options
}

function toSquareGridOption(record: unknown): SteamGridDbArtworkOption | undefined {
  if (!isRecord(record)) return undefined

  const imageRecord = record as SteamGridDbImageRecord
  if (
    typeof imageRecord.id !== 'number' ||
    typeof imageRecord.url !== 'string' ||
    imageRecord.width !== 1024 ||
    imageRecord.height !== 1024
  ) {
    return undefined
  }

  return {
    id: imageRecord.id,
    url: imageRecord.url,
    thumbnailUrl: typeof imageRecord.thumb === 'string' ? imageRecord.thumb : undefined,
    width: 1024,
    height: 1024,
    style: Array.isArray(imageRecord.style)
      ? imageRecord.style.filter((style): style is string => typeof style === 'string')
      : [],
    score: typeof imageRecord.score === 'number' ? imageRecord.score : 0,
    nsfw: imageRecord.nsfw === true,
    humor: imageRecord.humor === true
  }
}

function readSteamGridDbError(response: SteamGridDbResponse): string | undefined {
  if (Array.isArray(response.errors)) {
    const messages = response.errors.filter((error): error is string => typeof error === 'string')
    return messages.length > 0 ? messages.join(', ') : undefined
  }

  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
