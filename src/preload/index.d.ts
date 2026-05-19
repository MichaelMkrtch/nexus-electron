import { ElectronAPI } from '@electron-toolkit/preload'
import type { ListSquareGridOptionsResult } from '../main/artwork/steamgriddb'
import type { LaunchGameResult, LibraryGame, LibraryScanProgress } from '../main/library/types'

type NexusApi = {
  library: {
    listGames: () => Promise<LibraryGame[]>
    refreshGames: () => Promise<LibraryGame[]>
    getScanProgress: () => Promise<LibraryScanProgress>
    onScanProgress: (listener: (progress: LibraryScanProgress) => void) => () => void
    launchGame: (gameId: string) => Promise<LaunchGameResult>
  }
  artwork: {
    listSquareGridOptions: (gameId: string) => Promise<ListSquareGridOptionsResult>
  }
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: NexusApi
  }
}
