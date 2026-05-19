import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'bun:test'

import { createLibraryService } from './service'
import { createSteamLocalSource } from './sources/steam-local'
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

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((tempRoot) => rm(tempRoot, { force: true, recursive: true }))
  )
})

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

  it('deduplicates discovered games by stable game id before returning them', async () => {
    const weakerDuplicate = createSteamGame({
      id: 'steam:870780',
      title: 'Control Ultimate Edition',
      installDirectory: 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Control',
      executablePath: undefined,
      executableConfidence: EXECUTABLE_CONFIDENCE.unresolved
    })
    const strongerDuplicate = createSteamGame({
      id: 'steam:870780',
      title: 'Control Ultimate Edition',
      installDirectory: 'D:\\Steam\\steamapps\\common\\Control',
      executablePath: 'D:\\Steam\\steamapps\\common\\Control\\Control.exe',
      executableConfidence: EXECUTABLE_CONFIDENCE.high
    })
    const service = createLibraryService({
      sources: [
        createSource([
          weakerDuplicate,
          strongerDuplicate,
          createSteamGame({
            id: 'steam:1091500',
            title: 'Cyberpunk 2077'
          })
        ])
      ]
    })

    const games = await service.refreshGames()

    expect(games.map((game) => game.id)).toEqual(['steam:870780', 'steam:1091500'])
    expect(games.find((game) => game.id === 'steam:870780')).toMatchObject({
      executablePath: 'D:\\Steam\\steamapps\\common\\Control\\Control.exe',
      executableConfidence: EXECUTABLE_CONFIDENCE.high
    })
    expect(service.getProgress()).toMatchObject({
      phase: LIBRARY_SCAN_PHASES.complete,
      current: 2,
      total: 2
    })
  })

  it('applies custom artwork overrides over scanned artwork when returning library games', async () => {
    const service = createLibraryService({
      sources: [
        createSource([
          createSteamGame({
            artwork: {
              coverUrl: 'nexus-artwork://local/scanned-cover',
              heroUrl: 'nexus-artwork://local/scanned-hero'
            }
          })
        ])
      ],
      artworkOverrides: {
        listByGameIds(gameIds) {
          expect(gameIds).toEqual(['steam:1091500'])
          return [
            {
              gameId: 'steam:1091500',
              kind: 'cover',
              imageUrl: 'nexus-artwork://local/custom-cover'
            },
            {
              gameId: 'steam:1091500',
              kind: 'background',
              imageUrl: 'nexus-artwork://local/custom-background'
            }
          ]
        }
      }
    })

    const games = await service.refreshGames()

    expect(games[0]?.artwork).toEqual({
      coverUrl: 'nexus-artwork://local/custom-cover',
      heroUrl: 'nexus-artwork://local/custom-background'
    })
  })

  it('deduplicates duplicate Steam manifests discovered across multiple library folders', async () => {
    const firstLibraryPath = await createSteamLibraryPath('SteamLibraryA')
    const secondLibraryPath = await createSteamLibraryPath('SteamLibraryB')
    const thirdLibraryPath = await createSteamLibraryPath('SteamLibraryC')

    await writeSteamGameFixture({
      libraryPath: firstLibraryPath,
      appId: '870780',
      title: 'Control Ultimate Edition',
      installDirectoryName: 'Control'
    })
    await writeSteamGameFixture({
      libraryPath: secondLibraryPath,
      appId: '870780',
      title: 'Control Ultimate Edition',
      installDirectoryName: 'Control'
    })
    await writeSteamGameFixture({
      libraryPath: thirdLibraryPath,
      appId: '1091500',
      title: 'Cyberpunk 2077',
      installDirectoryName: 'Cyberpunk 2077'
    })

    const service = createLibraryService({
      sources: [
        createSteamLocalSource({
          platform: 'win32',
          discoverInstallContext: async () => ({
            steamRoot: 'C:\\Program Files (x86)\\Steam',
            steamExecutablePath: 'C:\\Program Files (x86)\\Steam\\steam.exe',
            libraryPaths: [firstLibraryPath, secondLibraryPath, thirdLibraryPath]
          }),
          async resolveExecutable({ installDirectory }) {
            return {
              executablePath: join(installDirectory, 'Game.exe'),
              confidence: EXECUTABLE_CONFIDENCE.high
            }
          }
        })
      ]
    })

    const games = await service.refreshGames()

    expect(games.map((game) => game.id)).toEqual(['steam:870780', 'steam:1091500'])
    expect(games.map((game) => game.title)).toEqual(['Control Ultimate Edition', 'Cyberpunk 2077'])
    expect(service.getProgress()).toEqual({
      phase: LIBRARY_SCAN_PHASES.complete,
      message: 'Loaded 2 local games.',
      current: 2,
      total: 2
    })
  })
})

async function createSteamLibraryPath(name: string): Promise<string> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'nexus-library-service-'))
  tempRoots.push(tempRoot)

  const libraryPath = join(tempRoot, name)
  await mkdir(join(libraryPath, 'steamapps', 'common'), { recursive: true })
  return libraryPath
}

async function writeSteamGameFixture(options: {
  libraryPath: string
  appId: string
  title: string
  installDirectoryName: string
}): Promise<void> {
  const steamAppsDirectory = join(options.libraryPath, 'steamapps')
  const installDirectory = join(steamAppsDirectory, 'common', options.installDirectoryName)

  await mkdir(installDirectory, { recursive: true })
  await writeFile(join(installDirectory, 'Game.exe'), Buffer.alloc(10))
  await writeFile(
    join(steamAppsDirectory, `appmanifest_${options.appId}.acf`),
    `"AppState"
{
  "appid" "${options.appId}"
  "name" "${options.title}"
  "installdir" "${options.installDirectoryName}"
}
`
  )
}
