import { spawn } from 'node:child_process'

import { createSteamLocalSource } from './sources/steam-local'
import {
  LIBRARY_SCAN_PHASES,
  LAUNCH_STRATEGIES,
  type DiscoveredGameRecord,
  type LaunchGameResult,
  type LibraryGame,
  type LibraryScanProgress,
  type LibrarySource
} from './types'

type SpawnProcess = typeof spawn

type CreateLibraryServiceOptions = {
  sources?: LibrarySource[]
  spawnProcess?: SpawnProcess
}

export function createLibraryService(options: CreateLibraryServiceOptions = {}): {
  listGames: () => Promise<LibraryGame[]>
  refreshGames: () => Promise<LibraryGame[]>
  launchGame: (gameId: string) => Promise<LaunchGameResult>
  getProgress: () => LibraryScanProgress
  subscribeToProgress: (listener: (progress: LibraryScanProgress) => void) => () => void
} {
  const sources = options.sources ?? [createSteamLocalSource()]
  const spawnProcess = options.spawnProcess ?? spawn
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
    const libraryGames = cachedGames.map(toLibraryGame)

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
      return cachedGames.map(toLibraryGame)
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

function toLibraryGame(game: DiscoveredGameRecord): LibraryGame {
  return {
    id: game.id,
    title: game.title,
    source: game.source,
    installState: game.installState,
    artwork: game.artwork,
    executablePath: game.executablePath,
    executableConfidence: game.executableConfidence,
    launchable: game.launchStrategy !== null
  }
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
