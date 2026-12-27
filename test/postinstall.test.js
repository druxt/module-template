const { execFileSync } = require('node:child_process')
const { copyFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { cleanEnv, repository } = require('./repository.cjs')

const SCRIPT = join(__dirname, '..', 'scripts', 'postinstall.mjs')

// What the script says in a repository, and the hooks setting it leaves.
const install = ({ root, git }) => {
  mkdirSync(join(root, 'scripts'))
  copyFileSync(SCRIPT, join(root, 'scripts', 'postinstall.mjs'))
  const said = execFileSync(process.execPath, ['scripts/postinstall.mjs'], {
    cwd: root,
    encoding: 'utf8',
    env: cleanEnv(),
  })
  const config = git('config', '--local', '--list')
  return { said, hooks: (config.match(/^core\.hooksPath=(.*)$/im) || [])[1] }
}

describe('postinstall', () => {
  const [fresh, configured, own] = [repository(), repository(), repository()]

  test('enables the hooks of a fresh clone', () => {
    expect(install(fresh)).toEqual({
      said: 'Git hooks enabled from .githooks/\n',
      hooks: '.githooks',
    })
  })

  test('leaves a hooks directory somebody chose alone', () => {
    configured.git('config', 'core.hooksPath', '.husky')
    const { said, hooks } = install(configured)
    expect(hooks).toBe('.husky')
    expect(said).toMatch(/already has hooks in \.husky.*\n.*hooks:install/)
  })

  test("leaves hooks in the repository's own directory alone", () => {
    mkdirSync(join(own.root, '.git/hooks'), { recursive: true })
    own.write('.git/hooks/pre-commit', '#!/bin/sh\n')
    const { said, hooks } = install(own)
    expect(hooks).toBeUndefined()
    expect(said).toMatch(/already has hooks in \.git\/hooks/)
  })
})
