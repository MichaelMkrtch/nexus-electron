import { normalize, relative, resolve, sep } from 'node:path'

export const ARTWORK_PROTOCOL = 'nexus-artwork'

const STEAM_LIBRARY_CACHE_SEGMENT = `${sep}appcache${sep}librarycache${sep}`
const SUPPORTED_ARTWORK_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp'])

export function pathToArtworkUrl(path: string): string {
  const encodedPath = Buffer.from(path, 'utf8').toString('base64url')
  return `${ARTWORK_PROTOCOL}://local/${encodedPath}`
}

export function artworkUrlToPath(url: string): string | undefined {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    return undefined
  }

  if (parsedUrl.protocol !== `${ARTWORK_PROTOCOL}:` || parsedUrl.hostname !== 'local') {
    return undefined
  }

  const encodedPath = parsedUrl.pathname.replace(/^\//, '')
  if (!encodedPath) return undefined

  try {
    return Buffer.from(encodedPath, 'base64url').toString('utf8')
  } catch {
    return undefined
  }
}

export function isAllowedArtworkPath(
  path: string,
  options: {
    allowedDirectories?: string[]
  } = {}
): boolean {
  const normalizedPath = normalize(path)
  const lowercasePath = normalizedPath.toLowerCase()

  if (!hasSupportedArtworkExtension(lowercasePath)) {
    return false
  }

  if (lowercasePath.includes(STEAM_LIBRARY_CACHE_SEGMENT)) {
    return true
  }

  return (options.allowedDirectories ?? []).some((directory) =>
    isPathInsideDirectory(normalizedPath, directory)
  )
}

function hasSupportedArtworkExtension(path: string): boolean {
  return Array.from(SUPPORTED_ARTWORK_EXTENSIONS).some((extension) => path.endsWith(extension))
}

function isPathInsideDirectory(path: string, directory: string): boolean {
  const relativePath = relative(resolve(directory), resolve(path))
  return relativePath === '' || (!relativePath.startsWith('..') && !relativePath.includes(':'))
}
