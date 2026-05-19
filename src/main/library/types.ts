export const LIBRARY_SOURCES = {
  steam: 'steam'
} as const

export const EXECUTABLE_CONFIDENCE = {
  high: 'high',
  medium: 'medium',
  low: 'low',
  unresolved: 'unresolved'
} as const

export const INSTALL_STATES = {
  installed: 'installed',
  missing: 'missing'
} as const

export const LAUNCH_STRATEGIES = {
  steamAppLaunch: 'steam-applaunch',
  direct: 'direct'
} as const

export const LIBRARY_SCAN_PHASES = {
  idle: 'idle',
  discoveringSources: 'discovering-sources',
  discoveringLaunchers: 'discovering-launchers',
  readingLibraries: 'reading-libraries',
  readingManifests: 'reading-manifests',
  resolvingExecutables: 'resolving-executables',
  finalizing: 'finalizing',
  complete: 'complete'
} as const

export type LibrarySourceId = (typeof LIBRARY_SOURCES)[keyof typeof LIBRARY_SOURCES]
export type ExecutableConfidence =
  (typeof EXECUTABLE_CONFIDENCE)[keyof typeof EXECUTABLE_CONFIDENCE]
export type InstallState = (typeof INSTALL_STATES)[keyof typeof INSTALL_STATES]
export type LibraryScanPhase = (typeof LIBRARY_SCAN_PHASES)[keyof typeof LIBRARY_SCAN_PHASES]

export type SteamAppLaunchStrategy = {
  type: typeof LAUNCH_STRATEGIES.steamAppLaunch
  appId: string
  steamExecutablePath: string
}

export type DirectLaunchStrategy = {
  type: typeof LAUNCH_STRATEGIES.direct
  executablePath: string
  workingDirectory: string
}

export type LaunchStrategy = SteamAppLaunchStrategy | DirectLaunchStrategy

export type DiscoveredGameRecord = {
  id: string
  title: string
  source: LibrarySourceId
  installState: InstallState
  installDirectory: string
  artwork?: LibraryGameArtwork
  executablePath?: string
  executableConfidence: ExecutableConfidence
  launchStrategy: LaunchStrategy | null
}

export type LibraryGameArtwork = {
  coverUrl?: string
  heroUrl?: string
}

export type LibraryArtworkOverrideKind = 'cover' | 'background'

export type LibraryArtworkOverride = {
  gameId: string
  kind: LibraryArtworkOverrideKind
  imageUrl: string
}

export type LibraryArtworkOverrideStore = {
  listByGameIds: (gameIds: string[]) => LibraryArtworkOverride[]
}

export type PersistedGameRecord = DiscoveredGameRecord & {
  hidden: boolean
  lastPlayedAt?: string
  firstDiscoveredAt: string
  lastScannedAt: string
  lastSeenInstalledAt?: string
  missingSince?: string
  updatedAt: string
}

export type LibraryGameStore = {
  list: () => PersistedGameRecord[]
  replaceScannedGames: (games: DiscoveredGameRecord[]) => PersistedGameRecord[]
  markPlayed: (gameId: string, playedAt: string) => void
}

export type LibraryGame = {
  id: string
  title: string
  source: LibrarySourceId
  installState: InstallState
  installDirectory: string
  artwork?: LibraryGameArtwork
  executablePath?: string
  executableConfidence: ExecutableConfidence
  launchable: boolean
  hidden: boolean
  lastPlayedAt?: string
  lastSeenInstalledAt?: string
  missingSince?: string
}

export type LaunchGameResult =
  | { ok: true; strategy: LaunchStrategy['type'] }
  | { ok: false; error: string }

export type LibraryScanProgress = {
  phase: LibraryScanPhase
  message: string
  source?: LibrarySourceId
  current?: number
  total?: number
}

export type LibrarySourceListGamesOptions = {
  onProgress?: (progress: LibraryScanProgress) => void
}

export interface LibrarySource {
  id: LibrarySourceId
  listGames: (options?: LibrarySourceListGamesOptions) => Promise<DiscoveredGameRecord[]>
}
