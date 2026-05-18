import { EventEmitter } from 'node:events'

import { describe, expect, it } from 'bun:test'

import { createLibraryService } from './service'
import {
  EXECUTABLE_CONFIDENCE,
  INSTALL_STATES,
  LIBRARY_SCAN_PHASES,
  LAUNCH_STRATEGIES,
  LIBRARY_SOURCES,
  type LibraryScanProgress,
  type DiscoveredGameRecord,
  type LibrarySource
} from './types'

class FakeChildProcess extends EventEmitter {
  unrefCallCount = 0

  unref(): this {
    this.unrefCallCount += 1
    return this
  }
}

function createSource(
  games: DiscoveredGameRecord[],
  options: {
    onListGames?: (onProgress?: (progress: LibraryScanProgress) => void) => void
  } = {}
): LibrarySource {
  return {
    id: LIBRARY_SOURCES.steam,
    async listGames(listGamesOptions = {}) {
      options.onListGames?.(listGamesOptions.onProgress)
      return games
    }
  }
}

function createSteamGame(overrides: Partial<DiscoveredGameRecord> = {}): DiscoveredGameRecord {
  return {
    id: 'steam:1091500',
    title: 'Cyberpunk 2077',
    source: LIBRARY_SOURCES.steam,
    installState: INSTALL_STATES.installed,
    installDirectory: 'C:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077',
    executableConfidence: EXECUTABLE_CONFIDENCE.high,
    executablePath: 'C:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077\\Cyberpunk2077.exe',
    launchStrategy: {
      type: LAUNCH_STRATEGIES.steamAppLaunch,
      appId: '1091500',
      steamExecutablePath: 'C:\\Program Files (x86)\\Steam\\steam.exe'
    },
    ...overrides
  }
}

describe('createLibraryService', () => {
  it('returns launch failure when the child process emits an error event', async () => {
    const game = createSteamGame()
    const service = createLibraryService({
      sources: [createSource([game])],
      spawnProcess() {
        const child = new FakeChildProcess()
        queueMicrotask(() => {
          child.emit('error', new Error('spawn ENOENT'))
        })
        return child as never
      }
    })

    const result = await service.launchGame(game.id)

    expect(result).toEqual({
      ok: false,
      error: 'Failed to launch "Cyberpunk 2077": spawn ENOENT'
    })
  })

  it('waits for the process to report spawn before reporting launch success', async () => {
    const game = createSteamGame()
    let child: FakeChildProcess | undefined
    const service = createLibraryService({
      sources: [createSource([game])],
      spawnProcess() {
        child = new FakeChildProcess()
        queueMicrotask(() => {
          child?.emit('spawn')
        })
        return child as never
      }
    })

    const result = await service.launchGame(game.id)

    expect(result).toEqual({
      ok: true,
      strategy: LAUNCH_STRATEGIES.steamAppLaunch
    })
    expect(child?.unrefCallCount).toBe(1)
  })

  it('returns a helpful error when a discovered title is not launchable', async () => {
    const service = createLibraryService({
      sources: [
        createSource([
          createSteamGame({
            launchStrategy: null
          })
        ])
      ]
    })

    const result = await service.launchGame('steam:1091500')

    expect(result).toEqual({
      ok: false,
      error: 'No launch strategy is available for "Cyberpunk 2077".'
    })
  })

  it('publishes scan progress while refreshing the library', async () => {
    const progressEvents: LibraryScanProgress[] = []
    const service = createLibraryService({
      sources: [
        createSource([createSteamGame()], {
          onListGames(onProgress) {
            onProgress?.({
              phase: LIBRARY_SCAN_PHASES.readingManifests,
              source: LIBRARY_SOURCES.steam,
              current: 1,
              total: 2,
              message: 'Reading Steam manifests (1/2).'
            })
          }
        })
      ]
    })

    const unsubscribe = service.subscribeToProgress((progress) => {
      progressEvents.push(progress)
    })

    await service.refreshGames()
    unsubscribe()

    expect(progressEvents[0]).toEqual({
      phase: LIBRARY_SCAN_PHASES.discoveringSources,
      message: 'Checking local game sources.'
    })
    expect(progressEvents).toContainEqual({
      phase: LIBRARY_SCAN_PHASES.readingManifests,
      source: LIBRARY_SOURCES.steam,
      current: 1,
      total: 2,
      message: 'Reading Steam manifests (1/2).'
    })
    expect(progressEvents.at(-1)).toEqual({
      phase: LIBRARY_SCAN_PHASES.complete,
      message: 'Loaded 1 local games.',
      current: 1,
      total: 1
    })
  })
})
