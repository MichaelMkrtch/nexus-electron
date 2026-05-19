import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { SetArtworkOverrideResult } from '../main/artwork/overrides'
import type { ListSquareGridOptionsResult } from '../main/artwork/steamgriddb'
import type { LaunchGameResult, LibraryGame, LibraryScanProgress } from '../main/library/types'

// Custom APIs for renderer
const api = {
  library: {
    listGames: () => ipcRenderer.invoke('library:list-games') as Promise<LibraryGame[]>,
    refreshGames: () => ipcRenderer.invoke('library:refresh-games') as Promise<LibraryGame[]>,
    getScanProgress: () =>
      ipcRenderer.invoke('library:get-scan-progress') as Promise<LibraryScanProgress>,
    onScanProgress: (listener: (progress: LibraryScanProgress) => void): (() => void) => {
      const handleProgress = (
        _event: Electron.IpcRendererEvent,
        progress: LibraryScanProgress
      ): void => {
        listener(progress)
      }

      ipcRenderer.on('library:scan-progress', handleProgress)

      return () => {
        ipcRenderer.off('library:scan-progress', handleProgress)
      }
    },
    onGamesUpdated: (listener: (games: LibraryGame[]) => void): (() => void) => {
      const handleGamesUpdated = (
        _event: Electron.IpcRendererEvent,
        games: LibraryGame[]
      ): void => {
        listener(games)
      }

      ipcRenderer.on('library:games-updated', handleGamesUpdated)

      return () => {
        ipcRenderer.off('library:games-updated', handleGamesUpdated)
      }
    },
    launchGame: (gameId: string) =>
      ipcRenderer.invoke('library:launch-game', gameId) as Promise<LaunchGameResult>
  },
  artwork: {
    listSquareGridOptions: (gameId: string) =>
      ipcRenderer.invoke(
        'artwork:list-square-grid-options',
        gameId
      ) as Promise<ListSquareGridOptionsResult>,
    pickLocalImageOverride: (gameId: string, kind: 'cover' | 'background') =>
      ipcRenderer.invoke(
        'artwork:pick-local-image-override',
        gameId,
        kind
      ) as Promise<SetArtworkOverrideResult>,
    setSteamGridDbImageOverride: (options: {
      gameId: string
      kind: 'cover' | 'background'
      imageUrl: string
      imageId?: number | string
      originalFileName?: string
    }) =>
      ipcRenderer.invoke(
        'artwork:set-steamgriddb-image-override',
        options
      ) as Promise<SetArtworkOverrideResult>
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
