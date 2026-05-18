import { execFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { resolveExecutableForInstall, type ExecutableResolution } from '../executable-resolver'
import {
  INSTALL_STATES,
  LIBRARY_SCAN_PHASES,
  LAUNCH_STRATEGIES,
  LIBRARY_SOURCES,
  type DiscoveredGameRecord,
  type LibraryScanProgress,
  type LibrarySourceListGamesOptions,
  type LibrarySource
} from '../types'

const execFileAsync = promisify(execFile)
const STEAM_REGISTRY_KEYS = [
  ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
  ['HKCU\\Software\\Valve\\Steam', 'SteamExe'],
  ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'],
  ['HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath']
] as const
const MANIFEST_SCAN_CONCURRENCY = 6
const EXCLUDED_STEAM_TITLE_PATTERNS = [
  /\bdedicated server\b/,
  /\bsoundtrack\b/,
  /\bsteamworks common redistributables\b/,
  /\bcommon redistributables\b/,
  /\bredistributables?\b/,
  /\bmod tools?\b/,
  /\bworkshop tools?\b/,
  /\bsdk\b/,
  /\beditor\b/,
  /\bproton\b/,
  /\bruntime\b/
]
const EXCLUDED_STEAM_DIRECTORY_PATTERNS = [
  /\bcommon redist\b/,
  /\bredist\b/,
  /\bredistributables?\b/,
  /\bdedicated server\b/,
  /\bsoundtrack\b/,
  /\bsdk\b/,
  /\btools?\b/,
  /\beditor\b/,
  /\bproton\b/,
  /\bruntime\b/
]

type ResolveExecutable = typeof resolveExecutableForInstall

type CachedExecutableResolution = {
  signature: string
  resolution: ExecutableResolution
}

export type SteamInstallContext = {
  steamRoot: string
  steamExecutablePath: string
  libraryPaths: string[]
}

type SteamLocalSourceOptions = {
  platform?: NodeJS.Platform
  discoverInstallContext?: () => Promise<SteamInstallContext | null>
  resolveExecutable?: ResolveExecutable
}

export function createSteamLocalSource(options: SteamLocalSourceOptions = {}): LibrarySource {
  const platform = options.platform ?? process.platform
  const discoverInstallContext = options.discoverInstallContext ?? discoverSteamInstallContext
  const resolveExecutable = options.resolveExecutable ?? resolveExecutableForInstall
  const resolutionCache = new Map<string, CachedExecutableResolution>()

  return {
    id: LIBRARY_SOURCES.steam,
    async listGames(listGamesOptions: LibrarySourceListGamesOptions = {}) {
      const emitProgress = createProgressEmitter(listGamesOptions.onProgress)
      if (platform !== 'win32') return []

      emitProgress({
        phase: LIBRARY_SCAN_PHASES.discoveringLaunchers,
        source: LIBRARY_SOURCES.steam,
        message: 'Looking for your local Steam installation.'
      })

      const installContext = await discoverInstallContext()
      if (!installContext) return []

      emitProgress({
        phase: LIBRARY_SCAN_PHASES.readingLibraries,
        source: LIBRARY_SOURCES.steam,
        message: `Found ${installContext.libraryPaths.length} Steam library location${installContext.libraryPaths.length === 1 ? '' : 's'}.`,
        current: installContext.libraryPaths.length,
        total: installContext.libraryPaths.length
      })

      const activeCacheKeys = new Set<string>()
      const games = await Promise.all(
        installContext.libraryPaths.map((libraryPath) =>
          listLibraryGames({
            libraryPath,
            steamExecutablePath: installContext.steamExecutablePath,
            resolveExecutable,
            resolutionCache,
            activeCacheKeys,
            emitProgress
          })
        )
      )

      pruneResolutionCache(resolutionCache, activeCacheKeys)

      return games.flat().sort((left, right) => left.title.localeCompare(right.title))
    }
  }
}

async function discoverSteamInstallContext(): Promise<SteamInstallContext | null> {
  const discoveredRoot = await discoverSteamRoot()
  if (!discoveredRoot) return null

  const steamRoot = normalizeWindowsPath(discoveredRoot)
  const steamExecutablePath = await resolveSteamExecutablePath(steamRoot)
  const libraryPaths = await resolveSteamLibraryPaths(steamRoot)

  return {
    steamRoot,
    steamExecutablePath,
    libraryPaths
  }
}

async function listLibraryGames(options: {
  libraryPath: string
  steamExecutablePath: string
  resolveExecutable: ResolveExecutable
  resolutionCache: Map<string, CachedExecutableResolution>
  activeCacheKeys: Set<string>
  emitProgress: (progress: LibraryScanProgress) => void
}): Promise<DiscoveredGameRecord[]> {
  const {
    libraryPath,
    steamExecutablePath,
    resolveExecutable,
    resolutionCache,
    activeCacheKeys,
    emitProgress
  } = options
  const steamAppsDirectory = join(libraryPath, 'steamapps')

  let entries: string[]
  try {
    entries = await readdir(steamAppsDirectory)
  } catch {
    return []
  }

  const manifestNames = entries.filter((entry) => /^appmanifest_\d+\.acf$/i.test(entry))
  const manifestProgress = createStepTracker({
    emitProgress,
    phase: LIBRARY_SCAN_PHASES.readingManifests,
    source: LIBRARY_SOURCES.steam,
    total: manifestNames.length,
    getMessage(current, total) {
      return total === 0
        ? 'No Steam manifests were found in this library.'
        : `Reading Steam manifests (${current}/${total}).`
    }
  })
  const resolutionProgress = createStepTracker({
    emitProgress,
    phase: LIBRARY_SCAN_PHASES.resolvingExecutables,
    source: LIBRARY_SOURCES.steam,
    total: manifestNames.length,
    getMessage(current, total) {
      return total === 0
        ? 'No Steam executables need resolution.'
        : `Resolving executable paths (${current}/${total}).`
    }
  })

  const games = await mapConcurrently(
    manifestNames,
    MANIFEST_SCAN_CONCURRENCY,
    async (manifestName) => {
      manifestProgress.advance()

      const game = await buildGameRecordFromManifest({
        manifestPath: join(steamAppsDirectory, manifestName),
        steamExecutablePath,
        resolveExecutable,
        resolutionCache,
        activeCacheKeys
      })
      resolutionProgress.advance()
      return game
    }
  )

  return games.filter((game): game is DiscoveredGameRecord => game !== null)
}

async function buildGameRecordFromManifest(options: {
  manifestPath: string
  steamExecutablePath: string
  resolveExecutable: ResolveExecutable
  resolutionCache: Map<string, CachedExecutableResolution>
  activeCacheKeys: Set<string>
}): Promise<DiscoveredGameRecord | null> {
  const { manifestPath, steamExecutablePath, resolveExecutable, resolutionCache, activeCacheKeys } =
    options

  const manifestContent = await readTextFile(manifestPath)
  if (!manifestContent) return null

  const appId = extractVdfValue(manifestContent, 'appid')
  const title = extractVdfValue(manifestContent, 'name')
  const installDirectoryName = extractVdfValue(manifestContent, 'installdir')
  if (!appId || !title || !installDirectoryName) return null

  if (!shouldIncludeSteamApp({ title, installDirectoryName })) {
    return null
  }

  const steamAppsDirectory = dirname(manifestPath)
  const installDirectory = join(steamAppsDirectory, 'common', installDirectoryName)
  if (!(await pathExists(installDirectory))) return null

  const executableResolution = await resolveExecutableWithCache({
    appId,
    title,
    manifestPath,
    installDirectory,
    resolveExecutable,
    resolutionCache,
    activeCacheKeys
  })

  return {
    id: `${LIBRARY_SOURCES.steam}:${appId}`,
    title,
    source: LIBRARY_SOURCES.steam,
    installState: INSTALL_STATES.installed,
    installDirectory,
    executablePath: executableResolution.executablePath,
    executableConfidence: executableResolution.confidence,
    launchStrategy: {
      type: LAUNCH_STRATEGIES.steamAppLaunch,
      appId,
      steamExecutablePath
    }
  }
}

async function resolveExecutableWithCache(options: {
  appId: string
  title: string
  manifestPath: string
  installDirectory: string
  resolveExecutable: ResolveExecutable
  resolutionCache: Map<string, CachedExecutableResolution>
  activeCacheKeys: Set<string>
}): Promise<ExecutableResolution> {
  const { appId, title, manifestPath, installDirectory, resolveExecutable, resolutionCache } =
    options
  const cacheKey = `${appId}:${installDirectory.toLowerCase()}`
  options.activeCacheKeys.add(cacheKey)

  const signature = await createExecutableResolutionSignature({
    manifestPath,
    installDirectory,
    title
  })
  const cached = resolutionCache.get(cacheKey)
  if (cached && cached.signature === signature && (await isCacheEntryUsable(cached.resolution))) {
    return cached.resolution
  }

  const resolution = await resolveExecutable({
    installDirectory,
    title
  })

  resolutionCache.set(cacheKey, { signature, resolution })
  return resolution
}

async function createExecutableResolutionSignature(options: {
  manifestPath: string
  installDirectory: string
  title: string
}): Promise<string> {
  const { manifestPath, installDirectory, title } = options
  const [manifestStats, installDirectoryStats] = await Promise.all([
    readPathSignature(manifestPath),
    readPathSignature(installDirectory)
  ])

  return [
    manifestPath.toLowerCase(),
    manifestStats,
    installDirectory.toLowerCase(),
    installDirectoryStats,
    title
  ].join('|')
}

async function readPathSignature(path: string): Promise<string> {
  try {
    const pathStats = await stat(path)
    return `${pathStats.mtimeMs}:${pathStats.size}`
  } catch {
    return 'missing'
  }
}

async function isCacheEntryUsable(resolution: ExecutableResolution): Promise<boolean> {
  if (!resolution.executablePath) {
    return true
  }

  return pathExists(resolution.executablePath)
}

function pruneResolutionCache(
  resolutionCache: Map<string, CachedExecutableResolution>,
  activeCacheKeys: Set<string>
): void {
  for (const key of resolutionCache.keys()) {
    if (activeCacheKeys.has(key)) continue
    resolutionCache.delete(key)
  }
}

async function discoverSteamRoot(): Promise<string | null> {
  const registryMatches = await Promise.all(
    STEAM_REGISTRY_KEYS.map(async ([key, valueName]) => {
      const value = await queryRegistryValue(key, valueName)
      if (!value) return undefined

      if (value.toLowerCase().endsWith('.exe')) {
        return dirname(value)
      }

      return value
    })
  )

  const envDefaults = [process.env['PROGRAMFILES(X86)'], process.env['PROGRAMFILES']]
    .filter(Boolean)
    .map((basePath) => join(basePath as string, 'Steam'))

  const candidates = [...registryMatches, ...envDefaults]
    .filter(Boolean)
    .map((value) => normalizeWindowsPath(value as string))

  for (const candidate of dedupeStrings(candidates)) {
    const steamAppsDirectory = join(candidate, 'steamapps')
    if (await pathExists(steamAppsDirectory)) {
      return candidate
    }
  }

  return null
}

async function resolveSteamExecutablePath(steamRoot: string): Promise<string> {
  const registrySteamExe = await queryRegistryValue('HKCU\\Software\\Valve\\Steam', 'SteamExe')
  if (registrySteamExe && (await pathExists(registrySteamExe))) {
    return normalizeWindowsPath(registrySteamExe)
  }

  return join(steamRoot, 'steam.exe')
}

async function resolveSteamLibraryPaths(steamRoot: string): Promise<string[]> {
  const libraryFile = join(steamRoot, 'steamapps', 'libraryfolders.vdf')
  const libraryFileContent = await readTextFile(libraryFile)
  if (!libraryFileContent) {
    return [steamRoot]
  }

  return parseSteamLibraryPaths(libraryFileContent, steamRoot)
}

async function queryRegistryValue(key: string, valueName: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('reg', ['query', key, '/v', valueName], {
      windowsHide: true
    })

    const match = stdout.match(new RegExp(`${valueName}\\s+REG_\\w+\\s+(.+)$`, 'm'))
    return match?.[1]?.trim()
  } catch {
    return undefined
  }
}

function extractVdfValue(content: string, key: string): string | undefined {
  const match = content.match(new RegExp(`"${key}"\\s+"([^"]+)"`, 'i'))
  return match?.[1]
}

export function parseSteamLibraryPaths(content: string, steamRoot: string): string[] {
  const matches = content.matchAll(/"path"\s+"([^"]+)"/g)
  const libraryPaths = Array.from(matches, (match) => normalizeWindowsPath((match[1] ?? '').trim()))
  libraryPaths.unshift(steamRoot)

  return dedupeStrings(libraryPaths).filter(Boolean)
}

export function shouldIncludeSteamApp(options: {
  title: string
  installDirectoryName: string
}): boolean {
  const titleKey = normalizeForComparison(options.title)
  const installDirectoryKey = normalizeForComparison(options.installDirectoryName)

  return !(
    matchesExcludedSteamPattern(titleKey, EXCLUDED_STEAM_TITLE_PATTERNS) ||
    matchesExcludedSteamPattern(installDirectoryKey, EXCLUDED_STEAM_DIRECTORY_PATTERNS)
  )
}

function matchesExcludedSteamPattern(value: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value))
}

async function readTextFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

function normalizeWindowsPath(path: string): string {
  const normalizedPath = path.replace(/\\\\/g, '\\')
  if (/^[a-zA-Z]:\\/.test(normalizedPath)) {
    return normalizedPath
  }

  return resolve(normalizedPath)
}

function dedupeStrings(values: string[]): string[] {
  return Array.from(new Set(values))
}

function normalizeForComparison(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

async function mapConcurrently<T, TResult>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<TResult>
): Promise<TResult[]> {
  const results = new Array<TResult>(values.length)
  let cursor = 0

  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const currentIndex = cursor
      cursor += 1
      results[currentIndex] = await mapper(values[currentIndex] as T, currentIndex)
    }
  })

  await Promise.all(workers)
  return results
}

function createProgressEmitter(
  onProgress?: (progress: LibraryScanProgress) => void
): (progress: LibraryScanProgress) => void {
  if (!onProgress) {
    return () => {}
  }

  let lastFingerprint = ''

  return (progress) => {
    const fingerprint = [
      progress.phase,
      progress.source ?? '',
      progress.current ?? '',
      progress.total ?? '',
      progress.message
    ].join('|')

    if (fingerprint === lastFingerprint) return
    lastFingerprint = fingerprint
    onProgress(progress)
  }
}

function createStepTracker(options: {
  emitProgress: (progress: LibraryScanProgress) => void
  phase: LibraryScanProgress['phase']
  source: LibraryScanProgress['source']
  total: number
  getMessage: (current: number, total: number) => string
}): {
  advance: () => void
} {
  let current = 0
  let lastEmittedCurrent = -1

  if (options.total === 0) {
    options.emitProgress({
      phase: options.phase,
      source: options.source,
      current: 0,
      total: 0,
      message: options.getMessage(0, 0)
    })
  }

  return {
    advance() {
      current += 1
      const shouldEmit =
        current === 1 ||
        current === options.total ||
        current - lastEmittedCurrent >= 5 ||
        current / options.total >= 0.9

      if (!shouldEmit) return

      lastEmittedCurrent = current
      options.emitProgress({
        phase: options.phase,
        source: options.source,
        current,
        total: options.total,
        message: options.getMessage(current, options.total)
      })
    }
  }
}
