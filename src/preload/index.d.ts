import { ElectronAPI } from '@electron-toolkit/preload'
import type { SetArtworkOverrideResult } from '../main/artwork/overrides'
import type { ListSquareGridOptionsResult } from '../main/artwork/steamgriddb'
import type { LaunchGameResult, LibraryGame, LibraryScanProgress } from '../main/library/types'

type NexusApi = {
  library: {
    listGames: () => Promise<LibraryGame[]>
    refreshGames: () => Promise<LibraryGame[]>
    getScanProgress: () => Promise<LibraryScanProgress>
    onScanProgress: (listener: (progress: LibraryScanProgress) => void) => () => void
    onGamesUpdated: (listener: (games: LibraryGame[]) => void) => () => void
    launchGame: (gameId: string) => Promise<LaunchGameResult>
  }
  artwork: {
    listSquareGridOptions: (gameId: string) => Promise<ListSquareGridOptionsResult>
    pickLocalImageOverride: (
      gameId: string,
      kind: 'cover' | 'background'
    ) => Promise<SetArtworkOverrideResult>
    setSteamGridDbImageOverride: (options: {
      gameId: string
      kind: 'cover' | 'background'
      imageUrl: string
      imageId?: number | string
      originalFileName?: string
    }) => Promise<SetArtworkOverrideResult>
  }
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: NexusApi
  }
}
