import { spawn } from 'node:child_process'

import { createSteamLocalSource } from './sources/steam-local'
import {
  LIBRARY_SCAN_PHASES,
  LAUNCH_STRATEGIES,
  type DiscoveredGameRecord,
  type LaunchGameResult,
  type LibraryArtworkOverride,
  type LibraryArtworkOverrideStore,
  type LibraryGame,
  type LibraryScanProgress,
  type LibrarySource
} from './types'

type SpawnProcess = typeof spawn

type CreateLibraryServiceOptions = {
  sources?: LibrarySource[]
  spawnProcess?: SpawnProcess
  artworkOverrides?: LibraryArtworkOverrideStore
}

export type LibraryService = {
  listGames: () => Promise<LibraryGame[]>
  refreshGames: () => Promise<LibraryGame[]>
  launchGame: (gameId: string) => Promise<LaunchGameResult>
  getProgress: () => LibraryScanProgress
  subscribeToProgress: (listener: (progress: LibraryScanProgress) => void) => () => void
}

export function createLibraryService(options: CreateLibraryServiceOptions = {}): LibraryService {
  const sources = options.sources ?? [createSteamLocalSource()]
  const spawnProcess = options.spawnProcess ?? spawn
  const artworkOverrides = options.artworkOverrides
  let cachedGames: DiscoveredGameRecord[] = []
  let currentProgress: LibraryScanProgress = {
    phase: LIBRARY_SCAN_PHASES.idle,
    message: 'Waiting to scan your local library.'
  }
  const progressListeners = new Set<(progress: LibraryScanProgress) => void>()

  function emitProgress(progress: LibraryScanProgress): void {
    currentProgress = progress

    for (const listener of progressListeners) {
      listener(progress)
    }
  }

  async function refreshGames(): Promise<LibraryGame[]> {
    emitProgress({
      phase: LIBRARY_SCAN_PHASES.discoveringSources,
      message: 'Checking local game sources.'
    })

    const allGames = await Promise.all(
      sources.map((source) =>
        source.listGames({
          onProgress(progress) {
            emitProgress(progress)
          }
        })
      )
    )

    emitProgress({
      phase: LIBRARY_SCAN_PHASES.finalizing,
      message: 'Finalizing your local game library.'
    })

    const scannedGames = allGames.flat()
    cachedGames = dedupeGameRecords(scannedGames).sort((left, right) =>
      left.title.localeCompare(right.title)
    )
    const libraryGames = buildLibraryGames()

    emitProgress({
      phase: LIBRARY_SCAN_PHASES.complete,
      message:
        libraryGames.length > 0
          ? `Loaded ${libraryGames.length} local games.`
          : 'Finished scanning. No local games were found.',
      current: libraryGames.length,
      total: libraryGames.length
    })

    return libraryGames
  }

  async function listGames(): Promise<LibraryGame[]> {
    if (cachedGames.length > 0) {
      emitProgress({
        phase: LIBRARY_SCAN_PHASES.complete,
        message: `Loaded ${cachedGames.length} local games from cache.`,
        current: cachedGames.length,
        total: cachedGames.length
      })
      return buildLibraryGames()
    }

    return refreshGames()
  }

  async function launchGame(gameId: string): Promise<LaunchGameResult> {
    if (!gameId) {
      return { ok: false, error: 'A game id is required to launch a game.' }
    }

    const game = await getGameById(gameId)
    if (!game) {
      return { ok: false, error: `No installed game found for id "${gameId}".` }
    }

    if (!game.launchStrategy) {
      return { ok: false, error: `No launch strategy is available for "${game.title}".` }
    }

    try {
      if (game.launchStrategy.type === LAUNCH_STRATEGIES.steamAppLaunch) {
        await spawnDetachedProcess({
          command: game.launchStrategy.steamExecutablePath,
          args: ['-applaunch', game.launchStrategy.appId],
          spawnProcess
        })
      } else {
        await spawnDetachedProcess({
          command: game.launchStrategy.executablePath,
          args: [],
          cwd: game.launchStrategy.workingDirectory,
          spawnProcess
        })
      }

      return { ok: true, strategy: game.launchStrategy.type }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown launch error.'
      return {
        ok: false,
        error: `Failed to launch "${game.title}": ${message}`
      }
    }
  }

  return {
    listGames,
    refreshGames,
    launchGame,
    getProgress() {
      return currentProgress
    },
    subscribeToProgress(listener) {
      progressListeners.add(listener)
      return () => {
        progressListeners.delete(listener)
      }
    }
  }

  function buildLibraryGames(): LibraryGame[] {
    const overridesByGameId = getArtworkOverridesByGameId(cachedGames, artworkOverrides)
    return cachedGames.map((game) => toLibraryGame(game, overridesByGameId.get(game.id)))
  }

  async function getGameById(gameId: string): Promise<DiscoveredGameRecord | undefined> {
    if (cachedGames.length === 0) {
      await refreshGames()
    }

    return cachedGames.find((game) => game.id === gameId)
  }
}

async function spawnDetachedProcess(options: {
  command: string
  args: string[]
  cwd?: string
  spawnProcess: SpawnProcess
}): Promise<void> {
  const { command, args, cwd, spawnProcess } = options

  await new Promise<void>((resolve, reject) => {
    let settled = false

    try {
      const child = spawnProcess(command, args, {
        cwd,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })

      child.once('error', (error) => {
        if (settled) return
        settled = true
        reject(error)
      })

      child.once('spawn', () => {
        if (settled) return
        settled = true
        child.unref()
        resolve()
      })
    } catch (error) {
      reject(error)
    }
  })
}

function toLibraryGame(
  game: DiscoveredGameRecord,
  artworkOverrides: LibraryArtworkOverride[] = []
): LibraryGame {
  const artwork = { ...game.artwork }

  for (const override of artworkOverrides) {
    if (override.kind === 'cover') {
      artwork.coverUrl = override.imageUrl
    } else if (override.kind === 'background') {
      artwork.heroUrl = override.imageUrl
    }
  }

  return {
    id: game.id,
    title: game.title,
    source: game.source,
    installState: game.installState,
    artwork: Object.keys(artwork).length > 0 ? artwork : undefined,
    executablePath: game.executablePath,
    executableConfidence: game.executableConfidence,
    launchable: game.launchStrategy !== null
  }
}

function getArtworkOverridesByGameId(
  games: DiscoveredGameRecord[],
  store: LibraryArtworkOverrideStore | undefined
): Map<string, LibraryArtworkOverride[]> {
  const overridesByGameId = new Map<string, LibraryArtworkOverride[]>()
  if (!store) return overridesByGameId

  const overrides = store.listByGameIds(games.map((game) => game.id))
  for (const override of overrides) {
    const gameOverrides = overridesByGameId.get(override.gameId) ?? []
    gameOverrides.push(override)
    overridesByGameId.set(override.gameId, gameOverrides)
  }

  return overridesByGameId
}

function dedupeGameRecords(games: DiscoveredGameRecord[]): DiscoveredGameRecord[] {
  const recordsById = new Map<string, DiscoveredGameRecord>()

  for (const game of games) {
    const existingGame = recordsById.get(game.id)
    if (!existingGame || shouldReplaceGameRecord(existingGame, game)) {
      recordsById.set(game.id, game)
    }
  }

  return Array.from(recordsById.values())
}

function shouldReplaceGameRecord(
  existingGame: DiscoveredGameRecord,
  nextGame: DiscoveredGameRecord
): boolean {
  return getGameRecordQualityScore(nextGame) > getGameRecordQualityScore(existingGame)
}

function getGameRecordQualityScore(game: DiscoveredGameRecord): number {
  const confidenceScore = {
    high: 4,
    medium: 3,
    low: 2,
    unresolved: 1
  }[game.executableConfidence]

  return (game.launchStrategy ? 100 : 0) + (game.executablePath ? 10 : 0) + confidenceScore
}
