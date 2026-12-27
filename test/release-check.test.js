const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const { join } = require('node:path')

// The gate is an ES module and the package is CommonJS, so it runs in a real
// node process here, which is also how the release workflow runs it.
const SCRIPT = join(__dirname, '..', 'scripts', 'release-check.mjs')

let dir

const write = (manifest, record) => {
  fs.writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  if (record !== undefined) {
    fs.writeFileSync(join(dir, 'registry.json'), JSON.stringify(record))
  }
}

const run = (...flags) => {
  const registry = fs.existsSync(join(dir, 'registry.json'))
    ? [`--registry-file=${join(dir, 'registry.json')}`]
    : ['--offline']
  const result = spawnSync(
    process.execPath,
    [SCRIPT, dir, ...registry, ...flags],
    { encoding: 'utf8' }
  )
  return { status: result.status, out: result.stdout + result.stderr }
}

beforeEach(() => {
  dir = fs.mkdtempSync(join(os.tmpdir(), 'release-check-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('release-check', () => {
  test('passes a publishable package', () => {
    write({ name: 'x', version: '1.0.0', dependencies: { druxt: '^0.24.0' } })
    expect(run('--skip-files')).toEqual({
      status: 0,
      out: 'release-check: x@1.0.0 can publish.\n',
    })
  })

  test.each([
    'workspace:*',
    'link:../druxt',
    'file:../druxt',
    'git+file:///srv/druxt',
    'github:druxt/druxt.js',
    '../druxt',
    '~/druxt',
    '/srv/druxt',
  ])('refuses the specifier %s', (range) => {
    write({ name: 'x', version: '1.0.0', peerDependencies: { druxt: range } })
    const result = run('--skip-files')
    expect(result.status).toBe(1)
    expect(result.out).toContain('does not resolve from npm')
  })

  test.each(['1.0', 'v1.0.0', '01.0.0', '1.0.0-alpha..1', '1.0.0-alpha.01'])(
    'refuses %s, which is not a version',
    (version) => {
      write({ name: 'x', version })
      const result = run('--skip-files')
      expect(result.status).toBe(1)
      expect(result.out).toContain('is not a valid version')
    }
  )

  test('takes build metadata, which npm leaves out of a version', () => {
    write({ name: 'x', version: '1.0.0+build.1' })
    expect(run('--skip-files').status).toBe(0)
    write(
      { name: 'x', version: '1.0.0-alpha.1+build.1' },
      { latest: '1.0.0-alpha.1', versions: ['1.0.0-alpha.1'] }
    )
    expect(run('--skip-files').out).toContain('is already published')
    expect(run('--unpublished').out).toBe('')
  })

  test('refuses a version below the published one', () => {
    write(
      { name: 'x', version: '1.1.9' },
      { latest: '1.2.0', versions: ['1.2.0'] }
    )
    const result = run('--skip-files')
    expect(result.status).toBe(1)
    expect(result.out).toContain('does not rise above the published 1.2.0')
  })

  test('refuses a snapshot of an already published version', () => {
    write(
      { name: 'x', version: '1.2.0-dev.20260920004838' },
      { latest: '1.2.0', versions: ['1.2.0'] }
    )
    expect(run('--skip-files').status).toBe(1)
  })

  test('passes a snapshot above the published version', () => {
    write(
      { name: 'x', version: '1.2.1-dev.20260920004838' },
      { latest: '1.2.0', versions: ['1.2.0'] }
    )
    expect(run('--skip-files').status).toBe(0)
  })

  test('passes a stable release over its own prerelease', () => {
    write(
      { name: 'x', version: '2.0.0' },
      { latest: '2.0.0-beta.1', versions: ['2.0.0-beta.1'] }
    )
    expect(run('--skip-files').status).toBe(0)
  })

  test('passes a version branch release below a newer major', () => {
    const record = { latest: '2.0.0', versions: ['1.9.0', '2.0.0'] }
    write({ name: 'x', version: '1.9.1' }, record)
    expect(run('--skip-files').status).toBe(0)
    write({ name: 'x', version: '1.9.1-dev.20261031020000' }, record)
    expect(run('--skip-files').status).toBe(0)
  })

  test('passes a dev snapshot cut after an earlier one of the same core', () => {
    // `changeset version --snapshot` runs in CI and is never committed, so the
    // pending changesets stay pending and every push computes the same core
    // until the version pull request merges. Only the timestamp moves.
    write(
      { name: 'x', version: '0.2.0-dev.20261101000000' },
      { latest: '0.1.0', versions: ['0.1.0', '0.2.0-dev.20261031000000'] }
    )
    expect(run('--skip-files').status).toBe(0)
  })

  test('refuses a version below the highest of its own major', () => {
    write(
      { name: 'x', version: '1.8.5' },
      { latest: '2.0.0', versions: ['1.9.0', '2.0.0'] }
    )
    const result = run('--skip-files')
    expect(result.status).toBe(1)
    expect(result.out).toContain('does not rise above the published 1.9.0')
  })

  test('passes the first release of a new major', () => {
    write(
      { name: 'x', version: '3.0.0' },
      { latest: '2.0.0', versions: ['1.9.0', '2.0.0'] }
    )
    expect(run('--skip-files').status).toBe(0)
  })

  test('refuses a version that is already published', () => {
    write(
      { name: 'x', version: '1.2.0' },
      { latest: '1.2.0', versions: ['1.2.0'] }
    )
    const result = run('--skip-files')
    expect(result.status).toBe(1)
    expect(result.out).toContain('1.2.0 is already published')
  })

  test('passes each alpha after the last, and a snapshot beside them', () => {
    const versions = ['1.0.0-alpha.0', '1.0.0-dev.20261227000000']
    const record = { latest: '1.0.0-alpha.0', versions }
    for (const version of ['1.0.0-alpha.1', '1.0.0-dev.20261228000000']) {
      write({ name: 'x', version }, record)
      expect(run('--skip-files').status).toBe(0)
    }
  })

  test('passes a package npm has never seen', () => {
    write({ name: 'x', version: '0.0.1' }, null)
    expect(run('--skip-files').status).toBe(0)
  })

  test('refuses a files entry that was not built, or is empty', () => {
    write({ name: 'x', version: '1.0.0', files: ['dist', 'templates'] })
    fs.mkdirSync(join(dir, 'dist'))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.out).toContain('files entry "dist" is empty')
    expect(result.out).toContain('files entry "templates" does not exist')

    fs.writeFileSync(join(dir, 'dist', 'index.js'), '')
    fs.mkdirSync(join(dir, 'templates'))
    fs.writeFileSync(join(dir, 'templates', 'plugin.js'), '')
    expect(run().status).toBe(0)
  })

  test.each([undefined, []])('refuses a files list of %p', (list) => {
    write({ name: 'x', version: '1.0.0', files: list })
    const result = run()
    expect(result.status).toBe(1)
    expect(result.out).toContain('has no "files" list')
    expect(run('--skip-files').status).toBe(0)
  })

  test('skips a private package', () => {
    write({ name: 'x', version: 'nope', private: true })
    expect(run()).toEqual({
      status: 0,
      out: 'release-check: the package is private, nothing to publish.\n',
    })
  })

  test('--unpublished prints the version only when npm lacks it', () => {
    write(
      { name: 'x', version: '1.2.1' },
      { latest: '1.2.0', versions: ['1.2.0'] }
    )
    expect(run('--unpublished').out).toBe('x@1.2.1\n')

    write(
      { name: 'x', version: '1.2.0' },
      { latest: '1.2.0', versions: ['1.2.0'] }
    )
    expect(run('--unpublished').out).toBe('')
  })

  test.each([
    ['1.2.1', 'latest', { latest: '1.2.0', versions: ['1.2.0'] }],
    ['2.0.0', 'latest', { latest: '2.0.0-beta.1', versions: ['2.0.0-beta.1'] }],
    ['0.1.0', 'latest', null],
    ['1.9.1', 'latest-1', { latest: '2.0.0', versions: ['1.9.0', '2.0.0'] }],
    ['1.0.0-alpha.0', 'next', null],
    ['1.0.0', 'latest', { latest: '1.0.0-alpha.3', versions: [] }],
    ['2.1.0-beta.0', 'next', { latest: '2.0.0', versions: ['2.0.0'] }],
    // A first version packed by hand has `latest`, whatever its numbers.
    ['0.1.0', 'latest', { latest: '1.0.0-dev.1', versions: ['1.0.0-dev.1'] }],
    ['1.0.0-alpha.1', 'next', { next: '1.0.0-alpha.0', versions: [] }],
    ['1.3.0-alpha.0', 'next-1', { next: '2.0.0-alpha.4', versions: [] }],
    ['2.0.0-alpha.0', 'next', { next: '1.3.0-alpha.0', versions: [] }],
  ])('--dist-tag publishes %s as %s', (version, tag, record) => {
    write({ name: 'x', version }, record)
    expect(run('--dist-tag').out).toBe(`${tag}\n`)
  })

  test('refuses an unknown option', () => {
    write({ name: 'x', version: '1.0.0' })
    const result = run('--nope')
    expect(result.status).toBe(1)
    expect(result.out).toContain('Unknown option: --nope')
  })
})
