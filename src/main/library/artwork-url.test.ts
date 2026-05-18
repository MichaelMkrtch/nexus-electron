import { join } from 'node:path'

import { describe, expect, it } from 'bun:test'

import { artworkUrlToPath, isAllowedArtworkPath, pathToArtworkUrl } from './artwork-url'

describe('artwork url helpers', () => {
  it('round trips local artwork paths through the custom artwork protocol', () => {
    const path = join(
      'C:\\Program Files (x86)\\Steam',
      'appcache',
      'librarycache',
      '1091500',
      'hash',
      'library_hero.jpg'
    )

    const url = pathToArtworkUrl(path)

    expect(url.startsWith('nexus-artwork://local/')).toBe(true)
    expect(artworkUrlToPath(url)).toBe(path)
  })

  it('only allows image files from the Steam library cache', () => {
    expect(
      isAllowedArtworkPath(
        join('C:\\Program Files (x86)\\Steam', 'appcache', 'librarycache', '1091500', 'hero.jpg')
      )
    ).toBe(true)
    expect(isAllowedArtworkPath(join('C:\\Program Files (x86)\\Steam', 'steam.exe'))).toBe(false)
    expect(
      isAllowedArtworkPath(
        join('C:\\Program Files (x86)\\Steam', 'appcache', 'librarycache', 'assetcache.vdf')
      )
    ).toBe(false)
  })
})
