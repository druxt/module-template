/**
 * @jest-environment node
 */
const { spawn } = require('node:child_process')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { cleanEnv } = require('./repository.cjs')

const SCRIPTS = join(__dirname, '..', '.gitlab', 'scripts')
const VISUAL = '<!-- visual-failure:visual -->'
const PREVIEW = '<!-- preview-live -->'

// A merge request's notes, as GitLab's API serves them.
describe('merge request notes', () => {
  let api
  let dir
  let notes
  let refuse
  let writes

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'notes-'))
    notes = []
    refuse = false
    writes = []
    api = createServer((request, response) => {
      const { pathname, searchParams } = new URL(
        request.url,
        'http://127.0.0.1'
      )
      const { method } = request
      let body = ''
      request.on('data', (part) => (body += part))
      request.on('end', () => {
        if (method === 'GET') {
          const from = (searchParams.get('page') - 1) * 100
          return response.end(JSON.stringify(notes.slice(from, from + 100)))
        }
        response.statusCode = refuse ? 500 : 200
        writes.push({ method, id: Number(pathname.split('/').pop()), body })
        response.end('{}')
      })
    })
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
  })

  afterEach(async () => {
    rmSync(dir, { recursive: true })
    await new Promise((resolve) => api.close(resolve))
  })

  const run = (script, args = [], env = {}) =>
    new Promise((resolve) => {
      const child = spawn('bash', [join(SCRIPTS, script), ...args], {
        cwd: dir,
        env: {
          ...cleanEnv(),
          CI_API_V4_URL: `http://127.0.0.1:${api.address().port}`,
          CI_JOB_ID: '7',
          CI_JOB_NAME: 'visual',
          CI_MERGE_REQUEST_IID: '1',
          CI_PROJECT_ID: '1',
          GITLAB_API_TOKEN: 'a-token',
          MR_NOTE_INTERPRETER: 'node',
          ...env,
        },
      })
      child.on('close', resolve)
    })

  // The marker's note, after as many others.
  const after = (count, body) => [
    ...Array.from({ length: count }, (_, id) => ({ id: id + 1, body: '' })),
    { id: count + 1, body },
  ]

  test('finds a note past the first twenty pages', async () => {
    notes = after(2000, VISUAL)
    expect(await run('delete-mr-note.sh', [VISUAL])).toBe(0)
    expect(writes).toMatchObject([{ method: 'DELETE', id: 2001 }])
  }, 30000)

  describe('with an earlier visual failure', () => {
    beforeEach(() => {
      notes = after(0, VISUAL)
      mkdirSync(join(dir, 'test-results'))
    })

    test('removes it once the comparison passes', async () => {
      const env = { CI_JOB_STATUS: 'success' }
      expect(await run('post-visual-failure-comment.sh', [], env)).toBe(0)
      expect(writes).toMatchObject([{ method: 'DELETE', id: 1 }])
    })

    test('keeps it when the job failed before a screenshot', async () => {
      const env = { CI_JOB_STATUS: 'failed' }
      expect(await run('post-visual-failure-comment.sh', [], env)).toBe(0)
      expect(writes).toEqual([])
    })

    test('fails when the note could not be written', async () => {
      refuse = true
      writeFileSync(join(dir, 'test-results', 'home-actual.png'), '')
      const env = { CI_JOB_STATUS: 'failed' }
      expect(await run('post-visual-failure-comment.sh', [], env)).not.toBe(0)
    })
  })

  test('edits the preview note of an earlier job, and marks it as its own', async () => {
    notes = after(0, `${PREVIEW}\n<!-- preview-live:6 -->`)
    const args = ['https://example.com']
    expect(await run('post-live-preview-comment.sh', args)).toBe(0)
    expect(writes).toMatchObject([{ method: 'PUT', id: 1 }])
    expect(writes[0].body).toContain('<!-- preview-live:7 -->')
  })

  test('leaves the preview of another job alone', async () => {
    notes = after(0, `${PREVIEW}\n<!-- preview-live:8 -->`)
    // No such directory, so the job ends before it posts anything.
    const env = { PREVIEW_DIR: 'none' }
    expect(await run('run-live-preview-tunnel.sh', [], env)).toBe(1)
    const own = ['<!-- preview-live:7 -->']
    expect(await run('delete-mr-note.sh', own)).toBe(0)
    expect(writes).toEqual([])
  })
})
