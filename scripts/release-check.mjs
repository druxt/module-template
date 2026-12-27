/**
 * Pre-publish gate: refuse a release that would publish a broken package.
 * The release workflow runs it after versioning and building, before any
 * publish.
 *
 *   node scripts/release-check.mjs [--offline] [--skip-files] [--unpublished]
 *                                  [--dist-tag]
 *
 * --offline      skip the npm registry comparison.
 * --skip-files   skip the built-files check, for when no build has run.
 * --unpublished  print `name@version` when npm does not have this version
 *                yet, and check nothing.
 * --dist-tag     print the npm dist-tag a stable publish of this version takes,
 *                and check nothing.
 *
 * It checks three things. A dependency specifier such as `link:`,
 * `workspace:` or `../helper` resolves on the author's machine and nowhere
 * else. A version npm already holds cannot be published again, and one at or
 * below the published release either fails to publish or, as a snapshot,
 * sorts below the release it was cut after. And a build that emits nothing
 * still exits zero, so a `files` entry has to exist and hold something.
 */

import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies']
// Schemes that name somewhere other than the registry. `git` carries any
// transport after a plus, `git+file:` among them, so the transport is matched
// rather than listed: listing them let `git+file:///home/me/helper` through.
const UNPUBLISHABLE =
  /^(?:workspace|link|file|portal|github|https?):|^git(?:\+[a-z]+)?:/
// A specifier that is a path rather than a range. npm accepts `../helper`,
// `~/helper`, `/srv/helper` and `C:\helper` and resolves each against the
// author's disk, with no scheme to match on. A semver range never begins this
// way: `~1.2.3` has no slash after the tilde.
const LOCAL_PATH = /^(?:\.{1,2}\/|~\/|\/|[A-Za-z]:[\\/])/
const REGISTRY_TIMEOUT = 15000
// The pattern semver.org gives for a version, build metadata included.
const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/

/**
 * Splits a version into its numeric core and whether it is a prerelease.
 *
 * @param {string} version - The version to parse.
 * @returns {object|null} `{ core, prerelease }`, or `null` when it is invalid.
 */
export function parseVersion(version) {
  const match = VERSION.exec(version)
  if (!match) return null
  return {
    core: match.slice(1, 4).map(Number),
    prerelease: Boolean(match[4]),
  }
}

// The version as npm holds it, which is without its build metadata.
const onNpm = (version) => version.split('+')[0]

// Compares two numeric cores: negative, zero or positive, as a sort would.
const compareCores = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

// The highest published stable release with the given major, or `null` when the
// major has none. Prereleases are left out on purpose. A dev snapshot has the
// core of the release it is cut towards, so it shares that core with every
// snapshot before it, and a prerelease bar would refuse all but the first.
const highestStableOfMajor = (versions, major) =>
  versions
    .map((version) => ({ version, ...parseVersion(version) }))
    .filter(({ core, prerelease }) => core && !prerelease && core[0] === major)
    .reduce(
      (top, next) =>
        !top || compareCores(next.core, top.core) > 0 ? next : top,
      null
    )

/**
 * Picks the npm dist-tag for a publish. npm moves `latest` to whatever it
 * publishes without a tag, and refuses to when the version is a prerelease or
 * lower than `latest`, so those take a tag of their own. A prerelease that has
 * `latest`, as a package's first version does, gives way to any stable one.
 *
 * @param {string} version - The version to publish.
 * @param {object|null} record - `{ latest, next, versions }` from npm, or `null` when unpublished.
 * @returns {string} `next` for a prerelease, or `next-<major>` when a newer major has it. `latest-<major>` below `latest`, else `latest`.
 */
export function distTag(version, record) {
  const parsed = parseVersion(version)
  const [major] = parsed.core
  if (parsed.prerelease) {
    const next = record && record.next && parseVersion(record.next)
    return next && major < next.core[0] ? `next-${major}` : 'next'
  }
  const latest = record && parseVersion(record.latest)
  if (
    latest &&
    !latest.prerelease &&
    compareCores(parsed.core, latest.core) < 0
  ) {
    return `latest-${major}`
  }
  return 'latest'
}

/**
 * Checks a manifest against the rules.
 *
 * @param {object} options - The check input.
 * @param {object} options.manifest - The parsed package.json.
 * @param {string} options.dir - The package directory.
 * @param {object|null} [options.record] - `{ latest, versions }` from npm, or `null` when unpublished. Omit to skip the registry rule.
 * @param {boolean} [options.files] - Whether to check the `files` entries.
 * @returns {string[]} One message per problem.
 */
export function checkManifest({ manifest, dir, record, files = true }) {
  const problems = []
  const parsed = parseVersion(manifest.version)

  if (!parsed) {
    return [`"${manifest.version}" is not a valid version.`]
  }

  for (const field of FIELDS) {
    for (const [dep, range] of Object.entries(manifest[field] || {})) {
      if (UNPUBLISHABLE.test(range) || LOCAL_PATH.test(range)) {
        problems.push(
          `${field}.${dep} is "${range}", which does not resolve from npm.`
        )
      }
    }
  }

  if (record) {
    // A version npm already holds is immutable there: the publish fails. The
    // comparison below cannot stand in for this, because a republish of the
    // highest release does rise above every other one.
    if (record.versions.includes(onNpm(manifest.version))) {
      problems.push(`${manifest.version} is already published.`)
    } else {
      const top = highestStableOfMajor(record.versions, parsed.core[0])
      if (top && compareCores(parsed.core, top.core) <= 0) {
        problems.push(
          `${manifest.version} does not rise above the published ${top.version}.`
        )
      }
    }
  }

  if (files) {
    // Without a list npm packs the whole directory, and nothing here could
    // say whether the build output is in it.
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
      problems.push('package.json has no "files" list to check the build by.')
    }
    for (const entry of manifest.files || []) {
      const target = path.join(dir, entry)
      if (!fs.existsSync(target)) {
        problems.push(`files entry "${entry}" does not exist. Build first.`)
      } else if (
        fs.statSync(target).isDirectory() &&
        fs.readdirSync(target).length === 0
      ) {
        problems.push(`files entry "${entry}" is empty.`)
      }
    }
  }

  return problems
}

/**
 * Fetches the published versions of a package.
 *
 * @param {string} name - The package name.
 * @returns {Promise<object|null>} `{ latest, next, versions }`, or `null` when npm has no such package.
 */
export function fetchRecord(name) {
  const url = `https://registry.npmjs.org/${name.replace(/\//g, '%2f')}`
  const headers = { accept: 'application/vnd.npm.install-v1+json' }

  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      { headers, timeout: REGISTRY_TIMEOUT },
      (response) => {
        if (response.statusCode === 404) {
          response.resume()
          return resolve(null)
        }
        if (response.statusCode !== 200) {
          response.resume()
          return reject(
            new Error(`npm answered ${response.statusCode} for ${name}.`)
          )
        }

        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => {
          const data = JSON.parse(body)
          resolve({
            latest: data['dist-tags'].latest,
            next: data['dist-tags'].next,
            versions: Object.keys(data.versions),
          })
        })
      }
    )

    // Without this a stalled connection holds the job until its own timeout.
    request.on('timeout', () =>
      request.destroy(
        new Error(`npm did not answer for ${name} within 15 seconds.`)
      )
    )
    request.on('error', reject)
  })
}

export async function main(argv = process.argv.slice(2)) {
  const flags = ['--offline', '--skip-files', '--unpublished', '--dist-tag']
  const options = argv.filter((arg) => arg.startsWith('--'))
  const unknown = options.filter(
    (arg) => !flags.includes(arg) && !arg.startsWith('--registry-file=')
  )
  if (unknown.length) throw new Error(`Unknown option: ${unknown.join(', ')}`)

  const dir = path.resolve(argv.find((arg) => !arg.startsWith('--')) ?? ROOT)
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'package.json'), 'utf8')
  )
  if (manifest.private) {
    console.log('release-check: the package is private, nothing to publish.')
    return
  }

  // A recorded registry answer, so the tests never depend on the network.
  const recorded = options.find((arg) => arg.startsWith('--registry-file='))
  let record
  if (recorded) {
    record = JSON.parse(fs.readFileSync(recorded.split('=')[1], 'utf8'))
  } else if (!options.includes('--offline')) {
    record = await fetchRecord(manifest.name)
  }

  if (options.includes('--unpublished')) {
    if (record === undefined) {
      throw new Error('--unpublished needs the registry, so not --offline.')
    }
    if (!record || !record.versions.includes(onNpm(manifest.version))) {
      console.log(`${manifest.name}@${manifest.version}`)
    }
    return
  }

  if (options.includes('--dist-tag')) {
    if (record === undefined) {
      throw new Error('--dist-tag needs the registry, so not --offline.')
    }
    console.log(distTag(manifest.version, record))
    return
  }

  const problems = checkManifest({
    manifest,
    dir,
    record,
    files: !options.includes('--skip-files'),
  })
  for (const problem of problems) console.error(`release-check: ${problem}`)
  if (problems.length) process.exit(1)
  console.log(
    `release-check: ${manifest.name}@${manifest.version} can publish.`
  )
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`release-check: ${error.message}`)
    process.exit(1)
  })
}
