import fs from 'fs-extra'
import path from 'node:path'

const source = path.resolve('../interface/build')
const target = path.resolve('resources/interface')

await fs.remove(target)
await fs.copy(source, target)

console.log(`Copied interface from ${source} to ${target}`)
