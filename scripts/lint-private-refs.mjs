/**
 * Fail if a tracked file points at somewhere only the author can reach.
 *
 * Two shapes: a host no resolver outside a LAN can answer, and a lockfile
 * entry resolving to a path outside the repository. The second is the one
 * AGENTS.md singles out, because a lockfile is long, generated and never read,
 * and `npm install` writes a sibling directory into it the moment one is
 * linked for local work. It installs for the author and gives everyone else a
 * dangling link, with no error at install time to say so.
 *
 * This repository is public, and its README and example are what people
 * copy to set up authentication, so a private URL here is not a buried
 * comment: it ends up in front of everyone who follows the module's
 * documentation.
 *
 * The rule is the shape of the host, not a list of known hostnames -
 * a private address range, a LAN suffix such as .local, or a name with no
 * dot at all, which nothing outside a local search domain can resolve.
 * localhost, loopback and the DDEV and Lando development domains are how
 * the example runs locally, so they are the exceptions.
 *
 * Known gap: this matches host shape, so it catches `scheme://host/...`
 * and scp-style git remotes. It cannot catch an internal project or
 * repository name written as prose, which has no shape to match. A
 * green run here is not a statement about that class.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Development hosts that are meant to be here. */
const ALLOWED = [
  /^localhost$/i,
  /^127\./,
  /^::1$/,
  /\.ddev\.site$/i,
  /\.lndo\.site$/i,
]

/**
 * A host with no dot in it, which is a name a resolver can only answer from a
 * local search domain or a hosts file. Every public name carries a registry
 * suffix, so `https://buildserver/project` is the shape of an intranet URL
 * however it is spelled. Checked after the allowlist, which is what keeps
 * `localhost` through.
 *
 * Colons exclude a bare IPv6 literal, which the patterns below judge on its
 * own prefix rather than on having no dot.
 */
const SINGLE_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i

/** Hosts nobody outside the author's network can resolve. */
const PRIVATE_HOST = [
  SINGLE_LABEL,
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(local|internal|lan|home|corp|intranet)$/i,
  /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^192\.168\.\d{1,3}\.\d{1,3}$/,
  /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/,
  /^f[cd][0-9a-f]{2}:/i,
  /^fe[89ab][0-9a-f]:/i,
]

/**
 * Scheme, then the authority's host.
 *
 * Userinfo has to be stepped over rather than captured, because a git
 * remote usually carries it - `https://oauth2:TOKEN@host/path` - and
 * capturing `oauth2` instead of the host let the whole URL through.
 */
// A Drupal stream wrapper such as `private://css` names a directory, so it has
// no host. `porcelain` is the example in Drupal's own settings file.
// The bracket class takes dots as well as hex: an IPv4-mapped literal such as
// [::ffff:10.0.0.8] is a bracketed host that carries an RFC1918 address.
const URL_HOST =
  /(?:[a-z][a-z0-9+.-]*(?<!\b(?:porcelain|private|public|temporary)):\/\/(?:[^/@\s]*@)?|\bgit@)(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)/g

/**
 * An SCP-style git remote, `user@host:path`.
 *
 * `git` is the usual account and not the only valid one, so
 * `deploy@10.0.0.8:team/repo.git` is a private host in a form the pattern
 * above never sees. The colon and something after it are required, and that
 * is what separates a remote from a version such as `eslint@10.0.0`, whose
 * host would otherwise read as an RFC1918 address.
 *
 * A package specifier such as `name@npm:other` or `image@sha256:0a1b` has the
 * same shape, so the words that start one are not hosts.
 */
const SCP_HOST =
  /\b[A-Za-z0-9._-]+@(?!(?:file|github|link|npm|patch|portal|sha\d+|workspace):)(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+):(?=[^\s:])/g

/**
 * The IPv4 address inside an IPv4-mapped IPv6 literal, else the host as given.
 *
 * A mapped address has four spellings, compressed or expanded, with the last
 * 32 bits written as dotted decimal or as two hex groups. Matching the dotted
 * spelling alone let `[0:0:0:0:0:ffff:0a00:0008]` name a private endpoint that
 * every pattern below then read as a public one.
 */
export function mappedToIpv4(host) {
  if (!/^[0-9a-f:.]+$/i.test(host) || !host.includes(':')) return host

  // A trailing dotted quad occupies the last two groups. Rewriting it as hex
  // first means the zero-fill below only ever counts groups.
  const text = host.replace(
    /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/,
    (_, a, b, c, d) =>
      [((+a << 8) | +b).toString(16), ((+c << 8) | +d).toString(16)].join(':')
  )

  const [head, tail] = text.split('::')
  const left = head ? head.split(':') : []
  const right = tail === undefined ? [] : tail ? tail.split(':') : []
  // More than eight groups is not an address, and the fill below would throw.
  if (left.length + right.length > 8) return host
  const groups =
    tail === undefined
      ? left
      : left.concat(Array(8 - left.length - right.length).fill('0'), right)

  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) {
    return host
  }
  const value = groups.map((g) => parseInt(g, 16))
  if (!value.slice(0, 5).every((g) => g === 0) || value[5] !== 0xffff) {
    return host
  }
  return [value[6] >> 8, value[6] & 0xff, value[7] >> 8, value[7] & 0xff].join(
    '.'
  )
}

/** Every private host referenced by `text`, with the line it sits on. */
export function findPrivateRefs(text) {
  const found = []
  text.split('\n').forEach((line, index) => {
    // A host written as `https://user@host:8080/` matches both patterns, so
    // the same host on the same line is reported once.
    const seen = new Set()
    for (const pattern of [URL_HOST, SCP_HOST]) {
      for (const match of line.matchAll(pattern)) {
        const host = mappedToIpv4(
          match[1].replace(/^\[|\]$/g, '').replace(/\.+$/, '')
        )
        if (seen.has(host)) {
          continue
        }
        if (ALLOWED.some((candidate) => candidate.test(host))) {
          continue
        }
        if (PRIVATE_HOST.some((candidate) => candidate.test(host))) {
          seen.add(host)
          found.push({ line: index + 1, host })
        }
      }
    }
  })
  return found
}

/**
 * Lockfile entries resolving outside the repository, with the line each sits
 * on. An absolute path does, with `file:` or without, and so does a relative
 * one that climbs past the root. A registry URL and a plain version do not.
 * Neither does a path that stays inside, such as an example application's link
 * to the package at the root.
 *
 * @param {string} text - The lockfile.
 * @param {string} depth - Its directory, from the repository's root.
 */
export function findEscapingPaths(text, depth = '') {
  const found = []
  text.split('\n').forEach((line, index) => {
    const match = line.match(/"(?:resolved|version)":\s*"(?:file:)?([^"]*)"/)
    if (!match) return
    const [, target] = match
    // npm writes a lockfile with forward slashes on every system.
    const [first] = path.posix.join(depth, target).split('/')
    if (path.win32.isAbsolute(target) || first === '..') {
      found.push({ line: index + 1, target })
    }
  })
  return found
}

/** The generated files whose entries name where a dependency came from. */
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json']

/** Tracked files, which is the set that actually gets published. */
export function trackedFiles(root = ROOT) {
  return execFileSync('git', ['-C', root, 'ls-files', '-z'], {
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
}

/**
 * What a commit would publish, where the working copy is something else: the
 * text of each file with changes that are not staged. A submodule or a file in
 * conflict has no staged text.
 */
const stagedTexts = (root) => {
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  const names = git('diff', '--name-only', '--no-renames', '-z').split('\0')
  const text = (file) => {
    try {
      return git('show', `:${file}`)
    } catch {
      return ''
    }
  }
  return new Map(names.filter(Boolean).map((file) => [file, text(file)]))
}

/**
 * The rule's own source and test state private hosts on purpose - the
 * patterns here, the examples there. Nothing else gets an exemption:
 * an opt-out marker anyone could paste would eventually be pasted over
 * a real leak.
 */
const SELF = [
  'scripts/lint-private-refs.mjs',
  'test/private-refs.test.js',
  'test/scripts/private-refs.test.js',
]

export function lintPrivateRefs(root = ROOT) {
  const problems = new Set()
  const staged = stagedTexts(root)
  const read = (file) => {
    const absolute = path.join(root, file)
    try {
      // Git tracks symbolic links, and reading one follows it. A link to a
      // character device such as /dev/zero never reaches end of file, so the
      // read below would exhaust memory before the NUL check could reject it.
      if (!fs.lstatSync(absolute).isFile()) {
        return ''
      }
      return fs.readFileSync(absolute, 'utf8')
    } catch {
      return ''
    }
  }
  const texts = trackedFiles(root)
    .filter((file) => !SELF.includes(file))
    .flatMap((file) => [
      [file, read(file)],
      [file, staged.get(file) || ''],
    ])
  for (const [file, text] of texts) {
    if (text.includes('\0')) {
      continue
    }
    for (const hit of findPrivateRefs(text)) {
      problems.add(`${file}:${hit.line}: ${hit.host}`)
    }
    if (LOCKFILES.includes(path.basename(file))) {
      for (const hit of findEscapingPaths(text, path.dirname(file))) {
        problems.add(
          `${file}:${hit.line}: ${hit.target} (outside the repository)`
        )
      }
    }
  }
  return [...problems]
}

export function main(root = ROOT) {
  const problems = lintPrivateRefs(root)
  if (problems.length > 0) {
    console.error(
      [
        '',
        'These tracked files reference somewhere only this machine can reach:',
        '',
        ...problems.map((problem) => `  ${problem}`),
        '',
        'This repository is public. Replace the reference with a public one,',
        'or describe the thing without a URL.',
        '',
      ].join('\n')
    )
    process.exit(1)
  }
  console.log('No tracked file points anywhere private.')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // An explicit root keeps the tests honest: they run the real command
  // against a throwaway repository rather than this one.
  main(process.argv[2] ? path.resolve(process.argv[2]) : ROOT)
}
