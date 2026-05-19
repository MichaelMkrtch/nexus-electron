import { spawn } from 'node:child_process'

import { createSteamLocalSource } from './sources/steam-local'
import {
  LIBRARY_SCAN_PHASES,
  LAUNCH_STRATEGIES,
  type DiscoveredGameRecord,
  type LaunchGameResult,
  type LibraryArtworkOverride,
  type LibraryArtworkOverrideStore,
  type LibraryGameStore,
  type LibraryGame,
  type LibraryScanProgress,
  type LibrarySource,
  type PersistedGameRecord
} from './types'

type SpawnProcess = typeof spawn
type CachedGameRecord = DiscoveredGameRecord | PersistedGameRecord

type CreateLibraryServiceOptions = {
  sources?: LibrarySource[]
  spawnProcess?: SpawnProcess
  artworkOverrides?: LibraryArtworkOverrideStore
  gameStore?: LibraryGameStore
}

export type LibraryService = {
  listGames: () => Promise<LibraryGame[]>
  refreshGames: () => Promise<LibraryGame[]>
  launchGame: (gameId: string) => Promise<LaunchGameResult>
  getProgress: () => LibraryScanProgress
  subscribeToProgress: (listener: (progress: LibraryScanProgress) => void) => () => void
  subscribeToGamesUpdated: (listener: (games: LibraryGame[]) => void) => () => void
}

export function createLibraryService(options: CreateLibraryServiceOptions = {}): LibraryService {
  const sources = options.sources ?? [createSteamLocalSource()]
  const spawnProcess = options.spawnProcess ?? spawn
  const artworkOverrides = options.artworkOverrides
  const gameStore = options.gameStore
  let cachedGames: CachedGameRecord[] = []
  let currentProgress: LibraryScanProgress = {
    phase: LIBRARY_SCAN_PHASES.idle,
    message: 'Waiting to scan your local library.'
  }
  let activeRefreshPromise: Promise<LibraryGame[]> | undefined
  const progressListeners = new Set<(progress: LibraryScanProgress) => void>()
  const gamesUpdatedListeners = new Set<(games: LibraryGame[]) => void>()

  function emitProgress(progress: LibraryScanProgress): void {
    currentProgress = progress

    for (const listener of progressListeners) {
      listener(progress)
    }
  }

  function emitGamesUpdated(games: LibraryGame[]): void {
    for (const listener of gamesUpdatedListeners) {
      listener(games)
    }
  }

  function refreshGames(): Promise<LibraryGame[]> {
    activeRefreshPromise ??= performRefreshGames().finally(() => {
      activeRefreshPromise = undefined
    })

    return activeRefreshPromise
  }

  async function performRefreshGames(): Promise<LibraryGame[]> {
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
    const refreshedGames = dedupeGameRecords(scannedGames).sort((left, right) =>
      left.title.localeCompare(right.title)
    )
    cachedGames = gameStore?.replaceScannedGames(refreshedGames) ?? refreshedGames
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

    emitGamesUpdated(libraryGames)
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

    const persistedGames = gameStore?.list() ?? []
    if (persistedGames.length > 0) {
      cachedGames = persistedGames
      emitProgress({
        phase: LIBRARY_SCAN_PHASES.complete,
        message: `Loaded ${persistedGames.length} local games from saved library.`,
        current: persistedGames.length,
        total: persistedGames.length
      })
      const libraryGames = buildLibraryGames()
      scheduleBackgroundRefresh()
      return libraryGames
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

    if (game.installState !== 'installed') {
      return { ok: false, error: `"${game.title}" is not currently installed.` }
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

      const playedAt = new Date().toISOString()
      gameStore?.markPlayed(game.id, playedAt)
      cachedGames = cachedGames.map((cachedGame) =>
        cachedGame.id === game.id ? { ...cachedGame, lastPlayedAt: playedAt } : cachedGame
      )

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
    },
    subscribeToGamesUpdated(listener) {
      gamesUpdatedListeners.add(listener)
      return () => {
        gamesUpdatedListeners.delete(listener)
      }
    }
  }

  function scheduleBackgroundRefresh(): void {
    if (!gameStore || activeRefreshPromise) return

    setTimeout(() => {
      void refreshGames().catch(() => undefined)
    }, 0)
  }

  function buildLibraryGames(): LibraryGame[] {
    const overridesByGameId = getArtworkOverridesByGameId(cachedGames, artworkOverrides)
    return cachedGames.map((game) => toLibraryGame(game, overridesByGameId.get(game.id)))
  }

  async function getGameById(gameId: string): Promise<CachedGameRecord | undefined> {
    if (cachedGames.length === 0) {
      await listGames()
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
  game: CachedGameRecord,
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
    installDirectory: game.installDirectory,
    artwork: Object.keys(artwork).length > 0 ? artwork : undefined,
    executablePath: game.executablePath,
    executableConfidence: game.executableConfidence,
    launchable: game.installState === 'installed' && game.launchStrategy !== null,
    hidden: 'hidden' in game ? game.hidden : false,
    lastPlayedAt: 'lastPlayedAt' in game ? game.lastPlayedAt : undefined,
    lastSeenInstalledAt: 'lastSeenInstalledAt' in game ? game.lastSeenInstalledAt : undefined,
    missingSince: 'missingSince' in game ? game.missingSince : undefined
  }
}

function getArtworkOverridesByGameId(
  games: CachedGameRecord[],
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
