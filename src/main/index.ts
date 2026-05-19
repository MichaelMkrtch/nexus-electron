import { app, shell, BrowserWindow, ipcMain, net, protocol, dialog } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { createArtworkOverrideService } from './artwork/overrides'
import { createArtworkOverrideStore } from './artwork/overrides-store'
import { createSteamGridDbApiKeyLoader, createSteamGridDbClient } from './artwork/steamgriddb'
import { createNexusDatabase } from './database/client'
import { ARTWORK_PROTOCOL, artworkUrlToPath, isAllowedArtworkPath } from './library/artwork-url'
import { createLibraryGameStore } from './library/game-store'
import { createLibraryService, type LibraryService } from './library/service'

const interfaceUrl = process.env.INTERFACE_DEV_URL

protocol.registerSchemesAsPrivileged([
  {
    scheme: ARTWORK_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

function createWindow(libraryService: LibraryService): void {
  const mainWindow = new BrowserWindow({
    show: false,
    frame: false,
    fullscreen: true,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  const unsubscribeFromLibraryProgress = libraryService.subscribeToProgress((progress) => {
    if (mainWindow.isDestroyed()) return
    mainWindow.webContents.send('library:scan-progress', progress)
  })
  const unsubscribeFromLibraryUpdates = libraryService.subscribeToGamesUpdated((games) => {
    if (mainWindow.isDestroyed()) return
    mainWindow.webContents.send('library:games-updated', games)
  })

  mainWindow.on('closed', () => {
    unsubscribeFromLibraryProgress()
    unsubscribeFromLibraryUpdates()
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (interfaceUrl) {
    mainWindow.loadURL(interfaceUrl)
  } else {
    // mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
    mainWindow.loadFile(join(process.resourcesPath, 'interface/index.html'))
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron')
  const userDataPath = app.getPath('userData')
  const database = createNexusDatabase(userDataPath)
  const artworkOverrideStore = createArtworkOverrideStore(database)
  const gameStore = createLibraryGameStore(database)
  const artworkOverrideService = createArtworkOverrideService({
    userDataPath,
    store: artworkOverrideStore,
    dialog
  })
  const libraryService = createLibraryService({
    artworkOverrides: artworkOverrideService,
    gameStore
  })
  const steamGridDbClient = createSteamGridDbClient({
    getApiKey: createSteamGridDbApiKeyLoader(() => userDataPath)
  })

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  protocol.handle(ARTWORK_PROTOCOL, (request) => {
    const artworkPath = artworkUrlToPath(request.url)
    if (
      !artworkPath ||
      !isAllowedArtworkPath(artworkPath, {
        allowedDirectories: [artworkOverrideService.storageRoot]
      })
    ) {
      return new Response('Artwork not found.', { status: 404 })
    }

    return net.fetch(pathToFileURL(artworkPath).toString())
  })

  ipcMain.removeHandler('library:list-games')
  ipcMain.removeHandler('library:refresh-games')
  ipcMain.removeHandler('library:launch-game')
  ipcMain.removeHandler('library:get-scan-progress')
  ipcMain.removeHandler('artwork:list-square-grid-options')
  ipcMain.removeHandler('artwork:pick-local-image-override')
  ipcMain.removeHandler('artwork:set-steamgriddb-image-override')

  ipcMain.handle('library:list-games', () => libraryService.listGames())
  ipcMain.handle('library:refresh-games', () => libraryService.refreshGames())
  ipcMain.handle('library:launch-game', (_event, gameId: string) =>
    libraryService.launchGame(gameId)
  )
  ipcMain.handle('library:get-scan-progress', () => libraryService.getProgress())
  ipcMain.handle('artwork:list-square-grid-options', (_event, gameId: string) =>
    steamGridDbClient.listSquareGridOptions(gameId)
  )
  ipcMain.handle(
    'artwork:pick-local-image-override',
    (_event, gameId: string, kind: 'cover' | 'background') =>
      artworkOverrideService.pickLocalImageOverride(gameId, kind)
  )
  ipcMain.handle(
    'artwork:set-steamgriddb-image-override',
    (
      _event,
      options: {
        gameId: string
        kind: 'cover' | 'background'
        imageUrl: string
        imageId?: number | string
        originalFileName?: string
      }
    ) => artworkOverrideService.setSteamGridDbImageOverride(options)
  )

  createWindow(libraryService)

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow(libraryService)
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
