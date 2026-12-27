const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const { join } = require('node:path')

// An ES module, run in a real node process, as the release workflow runs it.
const SCRIPT = join(__dirname, '..', 'scripts', 'release-snapshot.mjs')

let dir

const run = (files) => {
  fs.mkdirSync(join(dir, '.changeset'))
  for (const [name, text] of Object.entries({ 'README.md': '', ...files })) {
    fs.writeFileSync(join(dir, '.changeset', name), text)
  }
  const out = execFileSync(process.execPath, [SCRIPT, dir], {
    encoding: 'utf8',
  })
  return { out, left: fs.readdirSync(join(dir, '.changeset')).sort() }
}

const pre = (...changesets) =>
  JSON.stringify({ mode: 'pre', tag: 'alpha', changesets })

beforeEach(() => {
  dir = fs.mkdtempSync(join(os.tmpdir(), 'release-snapshot-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('release-snapshot', () => {
  test('counts the changesets, and leaves them alone', () => {
    expect(run({ 'one.md': '', 'two.md': '', 'config.json': '{}' })).toEqual({
      out: '2\n',
      left: ['README.md', 'config.json', 'one.md', 'two.md'],
    })
  })

  test('leaves prerelease mode, with the changesets no alpha has', () => {
    expect(run({ 'one.md': '', 'two.md': '', 'pre.json': pre('one') })).toEqual(
      { out: '1\n', left: ['README.md', 'two.md'] }
    )
  })

  test('counts none after the push that releases an alpha', () => {
    expect(run({ 'one.md': '', 'pre.json': pre('one') }).out).toBe('0\n')
  })
})
