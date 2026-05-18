import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, it } from 'bun:test'

import { pathToArtworkUrl } from '../artwork-url'
import {
  createSteamLocalSource,
  parseSteamLibraryPaths,
  shouldIncludeSteamApp
} from './steam-local'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((tempRoot) => rm(tempRoot, { force: true, recursive: true }))
  )
})

describe('parseSteamLibraryPaths', () => {
  it('extracts every configured steam library path and preserves the primary root', () => {
    const primaryRoot = 'C:\\Program Files (x86)\\Steam'
    const libraryFolders = `
"libraryfolders"
{
  "contentstatsid"    "123"
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
  }
  "2"
  {
    "path"    "E:\\\\Games\\\\Steam"
  }
}
`

    expect(parseSteamLibraryPaths(libraryFolders, primaryRoot)).toEqual([
      primaryRoot,
      'D:\\SteamLibrary',
      'E:\\Games\\Steam'
    ])
  })

  it('drops duplicate and blank library path entries', () => {
    const primaryRoot = 'C:\\Program Files (x86)\\Steam'
    const libraryFolders = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
  }
  "2"
  {
    "path"    "D:\\\\SteamLibrary"
  }
  "3"
  {
    "path"    ""
  }
}
`

    expect(parseSteamLibraryPaths(libraryFolders, primaryRoot)).toEqual([
      primaryRoot,
      'D:\\SteamLibrary'
    ])
  })
})

describe('shouldIncludeSteamApp', () => {
  it('filters obvious non-game Steam utilities and soundtrack entries', () => {
    expect(
      shouldIncludeSteamApp({
        title: 'Half-Life Dedicated Server',
        installDirectoryName: 'Half-Life Dedicated Server'
      })
    ).toBe(false)

    expect(
      shouldIncludeSteamApp({
        title: 'Cyberpunk 2077 Soundtrack',
        installDirectoryName: 'Cyberpunk 2077 Soundtrack'
      })
    ).toBe(false)

    expect(
      shouldIncludeSteamApp({
        title: 'Steamworks Common Redistributables',
        installDirectoryName: 'Steamworks Shared'
      })
    ).toBe(false)
  })

  it('keeps normal game entries discoverable', () => {
    expect(
      shouldIncludeSteamApp({
        title: 'Elden Ring',
        installDirectoryName: 'ELDEN RING'
      })
    ).toBe(true)
  })
})

describe('createSteamLocalSource', () => {
  it('filters non-game manifests and reuses cached executable resolution when installs are unchanged', async () => {
    const { libraryPath, installContext } = await createSteamLibraryFixture()
    await writeManifest({
      libraryPath,
      appId: '1091500',
      title: 'Cyberpunk 2077',
      installDirectoryName: 'Cyberpunk 2077'
    })
    await writeManifest({
      libraryPath,
      appId: '1091501',
      title: 'Cyberpunk 2077 Soundtrack',
      installDirectoryName: 'Cyberpunk 2077 Soundtrack'
    })

    let resolveCalls = 0
    const source = createSteamLocalSource({
      platform: 'win32',
      discoverInstallContext: async () => installContext,
      async resolveExecutable() {
        resolveCalls += 1
        return {
          executablePath: join(
            libraryPath,
            'steamapps',
            'common',
            'Cyberpunk 2077',
            'Cyberpunk2077.exe'
          ),
          confidence: 'high'
        }
      }
    })

    const firstRefresh = await source.listGames()
    const secondRefresh = await source.listGames()

    expect(firstRefresh).toHaveLength(1)
    expect(firstRefresh[0]?.title).toBe('Cyberpunk 2077')
    expect(secondRefresh).toHaveLength(1)
    expect(resolveCalls).toBe(1)
  })

  it('invalidates the cached executable resolution when a manifest changes', async () => {
    const { libraryPath, installContext } = await createSteamLibraryFixture()
    await writeManifest({
      libraryPath,
      appId: '1091500',
      title: 'Cyberpunk 2077',
      installDirectoryName: 'Cyberpunk 2077'
    })

    let resolveCalls = 0
    const source = createSteamLocalSource({
      platform: 'win32',
      discoverInstallContext: async () => installContext,
      async resolveExecutable() {
        resolveCalls += 1
        return {
          executablePath: join(
            libraryPath,
            'steamapps',
            'common',
            'Cyberpunk 2077',
            'Cyberpunk2077.exe'
          ),
          confidence: 'high'
        }
      }
    })

    await source.listGames()
    await sleep(20)
    await writeManifest({
      libraryPath,
      appId: '1091500',
      title: 'Cyberpunk 2077 GOTY',
      installDirectoryName: 'Cyberpunk 2077'
    })
    await source.listGames()

    expect(resolveCalls).toBe(2)
  })

  it('invalidates the cached executable resolution when the cached executable disappears', async () => {
    const { libraryPath, installContext } = await createSteamLibraryFixture()
    await writeManifest({
      libraryPath,
      appId: '1091500',
      title: 'Cyberpunk 2077',
      installDirectoryName: 'Cyberpunk 2077'
    })

    const executablePath = join(
      libraryPath,
      'steamapps',
      'common',
      'Cyberpunk 2077',
      'Cyberpunk2077.exe'
    )
    let resolveCalls = 0
    const source = createSteamLocalSource({
      platform: 'win32',
      discoverInstallContext: async () => installContext,
      async resolveExecutable() {
        resolveCalls += 1
        return {
          executablePath,
          confidence: 'high'
        }
      }
    })

    await source.listGames()
    await rm(executablePath)
    await source.listGames()

    expect(resolveCalls).toBe(2)
  })

  it('attaches Steam cached cover and hero artwork by app id from flat cache files', async () => {
    const { libraryPath, installContext } = await createSteamLibraryFixture()
    const coverPath = join(
      installContext.steamRoot,
      'appcache',
      'librarycache',
      '1091500_library_600x900.jpg'
    )
    const heroPath = join(
      installContext.steamRoot,
      'appcache',
      'librarycache',
      '1091500_library_hero.jpg'
    )

    await writeManifest({
      libraryPath,
      appId: '1091500',
      title: 'Cyberpunk 2077',
      installDirectoryName: 'Cyberpunk 2077'
    })
    await mkdir(join(installContext.steamRoot, 'appcache', 'librarycache'), { recursive: true })
    await writeFile(coverPath, Buffer.alloc(10))
    await writeFile(heroPath, Buffer.alloc(10))

    const source = createSteamLocalSource({
      platform: 'win32',
      discoverInstallContext: async () => installContext,
      async resolveExecutable() {
        return {
          executablePath: join(
            libraryPath,
            'steamapps',
            'common',
            'Cyberpunk 2077',
            'Cyberpunk2077.exe'
          ),
          confidence: 'high'
        }
      }
    })

    const games = await source.listGames()

    expect(games[0]?.artwork).toEqual({
      coverUrl: pathToArtworkUrl(coverPath),
      heroUrl: pathToArtworkUrl(heroPath)
    })
  })

  it('attaches Steam cached cover and hero artwork from app-specific hashed cache folders', async () => {
    const { libraryPath, installContext } = await createSteamLibraryFixture()
    const coverPath = join(
      installContext.steamRoot,
      'appcache',
      'librarycache',
      '1091500',
      'cover-hash',
      'library_capsule.jpg'
    )
    const heroPath = join(
      installContext.steamRoot,
      'appcache',
      'librarycache',
      '1091500',
      'hero-hash',
      'library_hero.jpg'
    )

    await writeManifest({
      libraryPath,
      appId: '1091500',
      title: 'Cyberpunk 2077',
      installDirectoryName: 'Cyberpunk 2077'
    })
    await mkdir(dirname(coverPath), { recursive: true })
    await mkdir(dirname(heroPath), { recursive: true })
    await writeFile(coverPath, Buffer.alloc(10))
    await writeFile(heroPath, Buffer.alloc(10))

    const source = createSteamLocalSource({
      platform: 'win32',
      discoverInstallContext: async () => installContext,
      async resolveExecutable() {
        return {
          executablePath: join(
            libraryPath,
            'steamapps',
            'common',
            'Cyberpunk 2077',
            'Cyberpunk2077.exe'
          ),
          confidence: 'high'
        }
      }
    })

    const games = await source.listGames()

    expect(games[0]?.artwork).toEqual({
      coverUrl: pathToArtworkUrl(coverPath),
      heroUrl: pathToArtworkUrl(heroPath)
    })
  })
})

async function createSteamLibraryFixture(): Promise<{
  libraryPath: string
  installContext: {
    steamRoot: string
    steamExecutablePath: string
    libraryPaths: string[]
  }
}> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'nexus-steam-source-'))
  tempRoots.push(tempRoot)

  const steamRoot = join(tempRoot, 'Steam')
  const libraryPath = join(tempRoot, 'SteamLibrary')
  const steamAppsDirectory = join(libraryPath, 'steamapps')
  const gameDirectory = join(steamAppsDirectory, 'common', 'Cyberpunk 2077')

  await mkdir(gameDirectory, { recursive: true })
  await mkdir(join(steamRoot, 'steamapps'), { recursive: true })
  await mkdir(join(steamAppsDirectory, 'common', 'Cyberpunk 2077 Soundtrack'), {
    recursive: true
  })
  await writeFile(join(gameDirectory, 'Cyberpunk2077.exe'), Buffer.alloc(10))

  return {
    libraryPath,
    installContext: {
      steamRoot,
      steamExecutablePath: join(steamRoot, 'steam.exe'),
      libraryPaths: [libraryPath]
    }
  }
}

async function writeManifest(options: {
  libraryPath: string
  appId: string
  title: string
  installDirectoryName: string
}): Promise<void> {
  const manifestPath = join(options.libraryPath, 'steamapps', `appmanifest_${options.appId}.acf`)
  await writeFile(
    manifestPath,
    `"AppState"
{
  "appid" "${options.appId}"
  "name" "${options.title}"
  "installdir" "${options.installDirectoryName}"
}
`
  )
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds))
}
