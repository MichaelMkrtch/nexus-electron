import { asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm'

import type { NexusDatabase } from '../database/client'
import {
  games as gamesTable,
  LIBRARY_GAME_INSTALL_STATES,
  type GameRecord,
  type NewGameRecord
} from '../database/schema'
import {
  LAUNCH_STRATEGIES,
  type DiscoveredGameRecord,
  type LaunchStrategy,
  type LibraryGameStore,
  type PersistedGameRecord
} from './types'

export function createLibraryGameStore(database: NexusDatabase): LibraryGameStore {
  const { db } = database

  return {
    list,

    replaceScannedGames(scannedGames) {
      const now = new Date().toISOString()
      const scannedGameIds = scannedGames.map((game) => game.id)
      const existingRecordsById = new Map(
        (scannedGameIds.length > 0
          ? db.select().from(gamesTable).where(inArray(gamesTable.id, scannedGameIds)).all()
          : []
        ).map((record) => [record.id, record])
      )

      const nextRecords = scannedGames.map((game) =>
        toNewGameRecord(game, existingRecordsById.get(game.id), now)
      )

      const transaction = database.sqlite.transaction((records: NewGameRecord[]) => {
        for (const record of records) {
          db.insert(gamesTable)
            .values(record)
            .onConflictDoUpdate({
              target: gamesTable.id,
              set: {
                title: record.title,
                source: record.source,
                installState: record.installState,
                installDirectory: record.installDirectory,
                coverUrl: record.coverUrl,
                heroUrl: record.heroUrl,
                executablePath: record.executablePath,
                executableConfidence: record.executableConfidence,
                launchStrategyType: record.launchStrategyType,
                launchStrategyJson: record.launchStrategyJson,
                missingSince: null,
                lastSeenInstalledAt: record.lastSeenInstalledAt,
                lastScannedAt: record.lastScannedAt,
                updatedAt: record.updatedAt
              }
            })
            .run()
        }

        const missingUpdate = db.update(gamesTable).set({
          installState: LIBRARY_GAME_INSTALL_STATES.missing,
          missingSince: sql`coalesce(${gamesTable.missingSince}, ${now})`,
          lastScannedAt: now,
          updatedAt: now
        })

        if (scannedGameIds.length > 0) {
          missingUpdate.where(notInArray(gamesTable.id, scannedGameIds)).run()
        } else {
          missingUpdate.run()
        }
      })
      transaction(nextRecords)

      return list()
    },

    markPlayed(gameId, playedAt) {
      db.update(gamesTable)
        .set({
          lastPlayedAt: playedAt,
          updatedAt: playedAt
        })
        .where(eq(gamesTable.id, gameId))
        .run()
    }
  }

  function list(): PersistedGameRecord[] {
    return db
      .select()
      .from(gamesTable)
      .orderBy(
        sql`${gamesTable.lastPlayedAt} IS NULL`,
        desc(gamesTable.lastPlayedAt),
        asc(gamesTable.title)
      )
      .all()
      .map(toPersistedGameRecord)
  }
}

export function toNewGameRecord(
  game: DiscoveredGameRecord,
  existingRecord: GameRecord | undefined,
  now: string
): NewGameRecord {
  const launchStrategy = serializeLaunchStrategy(game.launchStrategy)

  return {
    id: game.id,
    title: game.title,
    source: game.source,
    installState: game.installState,
    installDirectory: game.installDirectory,
    coverUrl: game.artwork?.coverUrl,
    heroUrl: game.artwork?.heroUrl,
    executablePath: game.executablePath,
    executableConfidence: game.executableConfidence,
    launchStrategyType: launchStrategy.type,
    launchStrategyJson: launchStrategy.json,
    hidden: existingRecord?.hidden ?? false,
    lastPlayedAt: existingRecord?.lastPlayedAt,
    firstDiscoveredAt: existingRecord?.firstDiscoveredAt ?? now,
    lastScannedAt: now,
    lastSeenInstalledAt: now,
    missingSince: null,
    updatedAt: now
  }
}

export function toPersistedGameRecord(record: GameRecord): PersistedGameRecord {
  const launchStrategy = deserializeLaunchStrategy(record.launchStrategyJson)

  return {
    id: record.id,
    title: record.title,
    source: record.source,
    installState: record.installState,
    installDirectory: record.installDirectory,
    artwork:
      record.coverUrl || record.heroUrl
        ? {
            coverUrl: record.coverUrl ?? undefined,
            heroUrl: record.heroUrl ?? undefined
          }
        : undefined,
    executablePath: record.executablePath ?? undefined,
    executableConfidence: record.executableConfidence,
    launchStrategy,
    hidden: record.hidden,
    lastPlayedAt: record.lastPlayedAt ?? undefined,
    firstDiscoveredAt: record.firstDiscoveredAt,
    lastScannedAt: record.lastScannedAt,
    lastSeenInstalledAt: record.lastSeenInstalledAt ?? undefined,
    missingSince: record.missingSince ?? undefined,
    updatedAt: record.updatedAt
  }
}

function serializeLaunchStrategy(strategy: LaunchStrategy | null): {
  type: LaunchStrategy['type'] | null
  json: string | null
} {
  if (!strategy) {
    return {
      type: null,
      json: null
    }
  }

  return {
    type: strategy.type,
    json: JSON.stringify(strategy)
  }
}

function deserializeLaunchStrategy(json: string | null): LaunchStrategy | null {
  if (!json) return null

  try {
    const strategy = JSON.parse(json) as unknown
    if (isLaunchStrategy(strategy)) return strategy
  } catch {
    return null
  }

  return null
}

function isLaunchStrategy(strategy: unknown): strategy is LaunchStrategy {
  if (!strategy || typeof strategy !== 'object') return false

  const launchStrategy = strategy as Record<string, unknown>
  if (launchStrategy.type === LAUNCH_STRATEGIES.steamAppLaunch) {
    return (
      typeof launchStrategy.appId === 'string' &&
      typeof launchStrategy.steamExecutablePath === 'string'
    )
  }

  if (launchStrategy.type === LAUNCH_STRATEGIES.direct) {
    return (
      typeof launchStrategy.executablePath === 'string' &&
      typeof launchStrategy.workingDirectory === 'string'
    )
  }

  return false
}
