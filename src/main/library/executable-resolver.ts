import { readdir, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

import { EXECUTABLE_CONFIDENCE, type ExecutableConfidence } from './types'

const EXECUTABLE_EXTENSION = '.exe'
const SEARCH_DEPTH_STAGES = [0, 1, 2, 4]
const IGNORED_NAME_PARTS = [
  'unins',
  'uninstall',
  'setup',
  'installer',
  'install',
  'redist',
  'redistributable',
  'support',
  'crashreport',
  'crashhandler',
  'easyanticheat',
  'eac',
  'benchmark',
  'vc_redist',
  'dxsetup'
]
const LIGHTLY_PENALIZED_NAME_PARTS = ['launcher', 'bootstrap', 'updater']

type ExecutableCandidate = {
  path: string
  depth: number
}

type ScoredExecutableCandidate = ExecutableCandidate & {
  fileSizeBytes: number
  score: number
}

export type ExecutableResolution = {
  executablePath?: string
  confidence: ExecutableConfidence
}

export async function resolveExecutableForInstall(options: {
  installDirectory: string
  title: string
}): Promise<ExecutableResolution> {
  const { installDirectory, title } = options
  const installDirectoryName = basename(installDirectory)
  const titleKey = normalizeForComparison(title)
  const installDirectoryKey = normalizeForComparison(installDirectoryName)
  const titleCompactKey = compactForComparison(titleKey)
  const installDirectoryCompactKey = compactForComparison(installDirectoryKey)

  let bestCandidate: ScoredExecutableCandidate | undefined

  for (const maxDepth of SEARCH_DEPTH_STAGES) {
    const candidates = await findExecutableCandidates(installDirectory, maxDepth)
    if (!candidates.length) continue

    const scoredCandidates = await Promise.all(
      candidates.map((candidate) =>
        scoreExecutableCandidate({
          candidate,
          titleKey,
          installDirectoryKey,
          titleCompactKey,
          installDirectoryCompactKey
        })
      )
    )

    const strongestStageCandidate = scoredCandidates.sort(
      (left, right) => right.score - left.score
    )[0]
    if (!strongestStageCandidate) continue

    if (!bestCandidate || strongestStageCandidate.score > bestCandidate.score) {
      bestCandidate = strongestStageCandidate
    }

    if (bestCandidate.score >= 120) {
      break
    }
  }

  if (!bestCandidate || bestCandidate.score < 35) {
    return {
      confidence: EXECUTABLE_CONFIDENCE.unresolved
    }
  }

  return {
    executablePath: bestCandidate.path,
    confidence: getConfidenceForScore(bestCandidate.score)
  }
}

async function findExecutableCandidates(
  rootDirectory: string,
  maxDepth: number
): Promise<ExecutableCandidate[]> {
  const queue: Array<{ directory: string; depth: number }> = [
    { directory: rootDirectory, depth: 0 }
  ]
  const candidates: ExecutableCandidate[] = []

  while (queue.length > 0) {
    const current = queue.shift()
    if (!current) break

    let entries
    try {
      entries = await readdir(current.directory, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      const nextPath = join(current.directory, entry.name)

      if (entry.isDirectory()) {
        if (current.depth < maxDepth) {
          queue.push({
            directory: nextPath,
            depth: current.depth + 1
          })
        }
        continue
      }

      if (!entry.isFile() || extname(entry.name).toLowerCase() !== EXECUTABLE_EXTENSION) continue

      candidates.push({
        path: nextPath,
        depth: current.depth
      })
    }
  }

  return candidates
}

async function scoreExecutableCandidate(options: {
  candidate: ExecutableCandidate
  titleKey: string
  installDirectoryKey: string
  titleCompactKey: string
  installDirectoryCompactKey: string
}): Promise<ScoredExecutableCandidate> {
  const { candidate, titleKey, installDirectoryKey, titleCompactKey, installDirectoryCompactKey } =
    options
  const fileName = basename(candidate.path, EXECUTABLE_EXTENSION)
  const fileNameKey = normalizeForComparison(fileName)
  const fileNameCompactKey = compactForComparison(fileNameKey)
  const titleTokens = tokenize(titleKey)
  const installDirectoryTokens = tokenize(installDirectoryKey)
  const fileTokens = tokenize(fileNameKey)

  let fileSizeBytes = 0
  try {
    fileSizeBytes = (await stat(candidate.path)).size
  } catch {
    fileSizeBytes = 0
  }

  let score = 0

  if (candidate.depth === 0) {
    score += 35
  } else if (candidate.depth === 1) {
    score += 25
  } else if (candidate.depth === 2) {
    score += 15
  }

  if (
    fileNameKey === titleKey ||
    fileNameKey === installDirectoryKey ||
    fileNameCompactKey === titleCompactKey ||
    fileNameCompactKey === installDirectoryCompactKey
  ) {
    score += 100
  }

  if (
    fileNameKey.includes(titleKey) ||
    fileNameKey.includes(installDirectoryKey) ||
    fileNameCompactKey.includes(titleCompactKey) ||
    fileNameCompactKey.includes(installDirectoryCompactKey)
  ) {
    score += 35
  }

  score += scoreTokenOverlap(fileTokens, titleTokens) * 12
  score += scoreTokenOverlap(fileTokens, installDirectoryTokens) * 8

  if (candidate.path.toLowerCase().includes('binaries')) {
    score += 8
  }

  if (fileSizeBytes > 25 * 1024 * 1024) {
    score += 18
  } else if (fileSizeBytes > 5 * 1024 * 1024) {
    score += 10
  }

  if (IGNORED_NAME_PARTS.some((part) => fileNameKey.includes(part))) {
    score -= 120
  }

  if (LIGHTLY_PENALIZED_NAME_PARTS.some((part) => fileNameKey.includes(part))) {
    score -= 15
  }

  return {
    ...candidate,
    fileSizeBytes,
    score
  }
}

function scoreTokenOverlap(left: string[], right: string[]): number {
  let overlapCount = 0

  for (const token of left) {
    if (!token || !right.includes(token)) continue
    overlapCount += 1
  }

  return overlapCount
}

function getConfidenceForScore(score: number): ExecutableConfidence {
  if (score >= 120) return EXECUTABLE_CONFIDENCE.high
  if (score >= 80) return EXECUTABLE_CONFIDENCE.medium
  return EXECUTABLE_CONFIDENCE.low
}

function normalizeForComparison(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function tokenize(value: string): string[] {
  return value.split(' ').filter(Boolean)
}

function compactForComparison(value: string): string {
  return value.replace(/\s+/g, '')
}
