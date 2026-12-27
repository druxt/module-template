const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

// Git sets variables of its own for a hook, and the tests run in one. With
// them, a command for a temporary repository would work on this one. The
// settings of the person running the tests, such as a hooks directory for
// every repository, are left out too.
const cleanEnv = () => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  ),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
})

/**
 * An empty repository in a temporary directory, removed after the test file.
 * Call it outside a test, where jest accepts an `afterAll`.
 */
const repository = () => {
  const root = mkdtempSync(join(tmpdir(), 'repository-'))
  global.afterAll(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: cleanEnv(),
    }).trim()
  git('init', '-q')
  return {
    root,
    git,
    write: (file, text) => writeFileSync(join(root, file), text),
  }
}

module.exports = { cleanEnv, repository }
