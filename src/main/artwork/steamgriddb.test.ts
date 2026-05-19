import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'bun:test'

import {
  createSteamGridDbApiKeyLoader,
  createSteamGridDbClient,
  parseSteamAppId
} from './steamgriddb'

const tempRoots: string[] = []

afterEach(async () => {
  delete process.env.STEAMGRIDDB_API_KEY
  await Promise.all(
    tempRoots.splice(0).map((tempRoot) => rm(tempRoot, { force: true, recursive: true }))
  )
})

describe('SteamGridDB artwork client', () => {
  it('does not call SteamGridDB when the API key is missing', async () => {
    let requestCount = 0
    const client = createSteamGridDbClient({
      getApiKey: () => undefined,
      fetchImpl: async () => {
        requestCount += 1
        return jsonResponse({ success: true, data: [] })
      }
    })

    const result = await client.listSquareGridOptions('steam:1091500')

    expect(result).toEqual({
      ok: false,
      reason: 'missing-api-key',
      error: 'SteamGridDB API key is not configured.'
    })
    expect(requestCount).toBe(0)
  })

  it('requests static 1024x1024 Steam grids with the API key in the Authorization header', async () => {
    const requestedUrls: string[] = []
    const authorizationHeaders: string[] = []
    const client = createSteamGridDbClient({
      getApiKey: () => 'test-key',
      baseUrl: 'https://example.test/api/v2',
      fetchImpl: async (input, init) => {
        requestedUrls.push(input.toString())
        authorizationHeaders.push(new Headers(init?.headers).get('Authorization') ?? '')

        return jsonResponse({
          success: true,
          data: [
            {
              id: 1,
              url: 'https://images.example.test/square.png',
              thumb: 'https://images.example.test/square-thumb.png',
              width: 1024,
              height: 1024,
              style: ['alternate'],
              score: 94,
              nsfw: false,
              humor: false
            }
          ]
        })
      }
    })

    const result = await client.listSquareGridOptions('steam:1091500')

    expect(requestedUrls).toEqual([
      'https://example.test/api/v2/grids/steam/1091500?dimensions=1024x1024&types=static'
    ])
    expect(authorizationHeaders).toEqual(['Bearer test-key'])
    expect(result).toEqual({
      ok: true,
      options: [
        {
          id: 1,
          url: 'https://images.example.test/square.png',
          thumbnailUrl: 'https://images.example.test/square-thumb.png',
          width: 1024,
          height: 1024,
          style: ['alternate'],
          score: 94,
          nsfw: false,
          humor: false
        }
      ]
    })
  })

  it('filters out non-square and duplicate grid results defensively', async () => {
    const client = createSteamGridDbClient({
      getApiKey: () => 'test-key',
      fetchImpl: async () =>
        jsonResponse({
          success: true,
          data: [
            {
              id: 1,
              url: 'https://images.example.test/square.png',
              width: 1024,
              height: 1024
            },
            {
              id: 2,
              url: 'https://images.example.test/wide.png',
              width: 920,
              height: 430
            },
            {
              id: 3,
              url: 'https://images.example.test/square.png',
              width: 1024,
              height: 1024
            }
          ]
        })
    })

    const result = await client.listSquareGridOptions('steam:1091500')

    expect(result).toEqual({
      ok: true,
      options: [
        {
          id: 1,
          url: 'https://images.example.test/square.png',
          thumbnailUrl: undefined,
          width: 1024,
          height: 1024,
          style: [],
          score: 0,
          nsfw: false,
          humor: false
        }
      ]
    })
  })

  it('returns an invalid game id error for unsupported source ids', async () => {
    const client = createSteamGridDbClient({
      getApiKey: () => 'test-key',
      fetchImpl: async () => jsonResponse({ success: true, data: [] })
    })

    const result = await client.listSquareGridOptions('gog:123')

    expect(result).toEqual({
      ok: false,
      reason: 'invalid-game-id',
      error: 'SteamGridDB artwork lookup currently requires a Steam game id.'
    })
  })

  it('loads the API key from the environment before the user-data secrets file', async () => {
    const tempRoot = await createTempRoot()
    const secretsDirectory = join(tempRoot, 'secrets')
    await mkdir(secretsDirectory, { recursive: true })
    await writeFile(join(secretsDirectory, 'steamgriddb-api-key.txt'), 'file-key\n')
    process.env.STEAMGRIDDB_API_KEY = 'env-key'

    const loadApiKey = createSteamGridDbApiKeyLoader(() => tempRoot)

    expect(await loadApiKey()).toBe('env-key')
  })

  it('loads the API key from the user-data secrets file when no environment key exists', async () => {
    const tempRoot = await createTempRoot()
    const secretsDirectory = join(tempRoot, 'secrets')
    await mkdir(secretsDirectory, { recursive: true })
    await writeFile(join(secretsDirectory, 'steamgriddb-api-key.txt'), 'file-key\n')

    const loadApiKey = createSteamGridDbApiKeyLoader(() => tempRoot)

    expect(await loadApiKey()).toBe('file-key')
  })
})

describe('parseSteamAppId', () => {
  it('extracts the Steam app id from a local library id', () => {
    expect(parseSteamAppId('steam:1091500')).toBe('1091500')
    expect(parseSteamAppId('steam:not-a-number')).toBeUndefined()
  })
})

async function createTempRoot(): Promise<string> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'nexus-steamgriddb-'))
  tempRoots.push(tempRoot)
  return tempRoot
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      'Content-Type': 'application/json'
    },
    ...init
  })
}
