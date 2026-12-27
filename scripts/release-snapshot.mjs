/**
 * Prepares a checkout for a `dev` snapshot, and prints how many changesets are
 * pending. The release workflow runs it before
 * `changeset version --snapshot dev`, in a checkout it then throws away.
 *
 *   node scripts/release-snapshot.mjs [<dir>]
 *
 * Changesets can't cut a snapshot while it is in prerelease mode, so this
 * leaves that mode by removing `.changeset/pre.json`. In that mode a changeset
 * keeps its file after a prerelease has it, and `pre.json` lists it. Those
 * files go too. Without that, the push that releases an alpha would also cut a
 * snapshot, of nothing new.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Leaves prerelease mode in a directory.
 *
 * @param {string} dir - The repository's root.
 * @returns {number} How many changesets no release has yet.
 */
export function prepareSnapshot(dir) {
  const folder = path.join(dir, '.changeset')
  const names = fs
    .readdirSync(folder)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')

  const pre = path.join(folder, 'pre.json')
  if (!fs.existsSync(pre)) return names.length

  const { changesets } = JSON.parse(fs.readFileSync(pre, 'utf8'))
  const released = names.filter((name) =>
    changesets.includes(path.basename(name, '.md'))
  )
  for (const name of released) fs.unlinkSync(path.join(folder, name))
  fs.unlinkSync(pre)
  return names.length - released.length
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(prepareSnapshot(path.resolve(process.argv[2] ?? ROOT)))
}
