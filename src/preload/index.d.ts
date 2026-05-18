import { ElectronAPI } from '@electron-toolkit/preload'
import type { LaunchGameResult, LibraryGame, LibraryScanProgress } from '../main/library/types'

type NexusApi = {
  library: {
    listGames: () => Promise<LibraryGame[]>
    refreshGames: () => Promise<LibraryGame[]>
    getScanProgress: () => Promise<LibraryScanProgress>
    onScanProgress: (listener: (progress: LibraryScanProgress) => void) => () => void
    launchGame: (gameId: string) => Promise<LaunchGameResult>
  }
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: NexusApi
  }
}
