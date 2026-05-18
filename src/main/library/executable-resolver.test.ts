import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, it } from 'bun:test'

import { resolveExecutableForInstall } from './executable-resolver'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((tempRoot) => rm(tempRoot, { force: true, recursive: true }))
  )
})

describe('resolveExecutableForInstall', () => {
  it('prefers the main game executable over helper tools', async () => {
    const installDirectory = await createInstallDirectory('Cyberpunk 2077')
    const redistDirectory = join(installDirectory, 'Redist')

    await mkdir(redistDirectory, { recursive: true })
    await writeSizedExecutable(join(installDirectory, 'Cyberpunk2077.exe'), 30)
    await writeSizedExecutable(join(installDirectory, 'Launcher.exe'), 2)
    await writeSizedExecutable(join(redistDirectory, 'VC_redist.x64.exe'), 5)

    const resolution = await resolveExecutableForInstall({
      installDirectory,
      title: 'Cyberpunk 2077'
    })

    expect(resolution.executablePath).toBe(join(installDirectory, 'Cyberpunk2077.exe'))
    expect(resolution.confidence).toBe('high')
  })

  it('finds a strong nested executable when only helper files exist at the root', async () => {
    const installDirectory = await createInstallDirectory('Mass Effect Legendary Edition')
    const binariesDirectory = join(installDirectory, 'Game', 'Binaries', 'Win64')

    await mkdir(binariesDirectory, { recursive: true })
    await writeSizedExecutable(join(installDirectory, 'Launcher.exe'), 2)
    await writeSizedExecutable(join(binariesDirectory, 'MassEffectLegendaryEdition.exe'), 45)

    const resolution = await resolveExecutableForInstall({
      installDirectory,
      title: 'Mass Effect Legendary Edition'
    })

    expect(resolution.executablePath).toBe(
      join(binariesDirectory, 'MassEffectLegendaryEdition.exe')
    )
    expect(resolution.confidence).toBe('high')
  })

  it('returns unresolved when only installer-style executables are present', async () => {
    const installDirectory = await createInstallDirectory('Mystery Game')

    await writeSizedExecutable(join(installDirectory, 'Setup.exe'), 10)
    await writeSizedExecutable(join(installDirectory, 'VC_redist.x64.exe'), 5)

    const resolution = await resolveExecutableForInstall({
      installDirectory,
      title: 'Mystery Game'
    })

    expect(resolution).toEqual({
      confidence: 'unresolved'
    })
  })
})

async function createInstallDirectory(name: string): Promise<string> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'nexus-exe-resolver-'))
  tempRoots.push(tempRoot)

  const installDirectory = join(tempRoot, name)
  await mkdir(installDirectory, { recursive: true })
  return installDirectory
}

async function writeSizedExecutable(path: string, sizeInMegabytes: number): Promise<void> {
  await writeFile(path, Buffer.alloc(sizeInMegabytes * 1024 * 1024))
}
