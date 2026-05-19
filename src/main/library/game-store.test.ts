import { describe, expect, it } from 'bun:test'

import { LIBRARY_GAME_EXECUTABLE_CONFIDENCE } from '../database/schema'
import { toNewGameRecord, toPersistedGameRecord } from './game-store'
import {
  EXECUTABLE_CONFIDENCE,
  INSTALL_STATES,
  LAUNCH_STRATEGIES,
  LIBRARY_SOURCES,
  type DiscoveredGameRecord
} from './types'

const now = '2026-05-19T12:00:00.000Z'

describe('library game persistence mapping', () => {
  it('serializes scanned game data into a sync-friendly game row', () => {
    const game = createSteamGame()

    const record = toNewGameRecord(game, undefined, now)

    expect(record).toMatchObject({
      id: 'steam:1091500',
      title: 'Cyberpunk 2077',
      source: LIBRARY_SOURCES.steam,
      installState: INSTALL_STATES.installed,
      installDirectory: 'C:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077',
      coverUrl: 'nexus-artwork://local/scanned-cover',
      heroUrl: 'nexus-artwork://local/scanned-hero',
      executablePath: 'C:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077\\Cyberpunk2077.exe',
      executableConfidence: LIBRARY_GAME_EXECUTABLE_CONFIDENCE.high,
      launchStrategyType: LAUNCH_STRATEGIES.steamAppLaunch,
      hidden: false,
      firstDiscoveredAt: now,
      lastScannedAt: now,
      lastSeenInstalledAt: now,
      missingSince: null,
      updatedAt: now
    })
    expect(record.launchStrategyJson).toBe(
      JSON.stringify({
        type: LAUNCH_STRATEGIES.steamAppLaunch,
        appId: '1091500',
        steamExecutablePath: 'C:\\Program Files (x86)\\Steam\\steam.exe'
      })
    )
  })

  it('preserves user-owned metadata when a game is rediscovered', () => {
    const record = toNewGameRecord(
      createSteamGame({
        title: 'Cyberpunk 2077: Ultimate Edition'
      }),
      {
        ...toNewGameRecord(createSteamGame(), undefined, '2026-05-18T12:00:00.000Z'),
        hidden: true,
        lastPlayedAt: '2026-05-18T18:00:00.000Z'
      },
      now
    )

    expect(record).toMatchObject({
      title: 'Cyberpunk 2077: Ultimate Edition',
      hidden: true,
      lastPlayedAt: '2026-05-18T18:00:00.000Z',
      firstDiscoveredAt: '2026-05-18T12:00:00.000Z',
      lastScannedAt: now,
      lastSeenInstalledAt: now,
      missingSince: null
    })
  })

  it('drops invalid launch strategy JSON when hydrating persisted games', () => {
    const record = toPersistedGameRecord({
      ...toNewGameRecord(createSteamGame(), undefined, now),
      launchStrategyJson: '{"type":"steam-applaunch","appId":1091500}'
    })

    expect(record.launchStrategy).toBeNull()
  })
})

function createSteamGame(overrides: Partial<DiscoveredGameRecord> = {}): DiscoveredGameRecord {
  return {
    id: 'steam:1091500',
    title: 'Cyberpunk 2077',
    source: LIBRARY_SOURCES.steam,
    installState: INSTALL_STATES.installed,
    installDirectory: 'C:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077',
    artwork: {
      coverUrl: 'nexus-artwork://local/scanned-cover',
      heroUrl: 'nexus-artwork://local/scanned-hero'
    },
    executablePath: 'C:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077\\Cyberpunk2077.exe',
    executableConfidence: EXECUTABLE_CONFIDENCE.high,
    launchStrategy: {
      type: LAUNCH_STRATEGIES.steamAppLaunch,
      appId: '1091500',
      steamExecutablePath: 'C:\\Program Files (x86)\\Steam\\steam.exe'
    },
    ...overrides
  }
}
