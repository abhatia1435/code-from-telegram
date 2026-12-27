import { spawn, execFile } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { randomBytes, createHash } from 'node:crypto'
import { imageDelivery } from '../telegram/attachments.js'
import { join, isAbsolute, basename } from 'node:path'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { verify, verificationOptions } from './verification.js'
import { bounded } from '../app/permissions.js'
import { btn, back } from '../telegram/ui.js'
import { InputError } from '../app/errors.js'

const allowed = ['test', 'lint', 'typecheck', 'check']
const windows = process.platform === 'win32'

function commands(config) {
  const list = Array.isArray(config) ? config : [config]
  if (!list.length || list.length > 6) return
  const steps = []
  for (const item of list) {
    if (allowed.includes(item))
      steps.push({ name: item, command: [process.execPath, '--run', item], node: true })
    else if (
      item &&
      typeof item.name === 'string' &&
      /^[a-z][\w-]{0,24}$/.test(item.name) &&
      Array.isArray(item.command) &&
      item.command.every((a) => typeof a === 'string' && !a.includes('\0')) &&
      item.command.length &&
      isAbsolute(item.command[0])
    )
      steps.push({ name: item.name, command: item.command })
    else return
  }
  return steps
}

async function inspect(session, steps) {
  const cwd = session.workspace
  const git = async (...args) =>
    (
      await promisify(execFile)('git', args, { cwd, windowsHide: true, timeout: 10000 })
    ).stdout.trim()
  if (
    (await realpath(await git('rev-parse', '--show-toplevel'))) !== (await realpath(cwd)) ||
    (await git('branch', '--show-current')) !== session.branch
  )
    throw new InputError('The worktree branch changed. Check /changes.')
  const hash = createHash('sha256').update(JSON.stringify(steps))
  if (steps.some((step) => step.node)) {
    const file = join(cwd, 'package.json')
    if (!(await lstat(file)).isFile()) throw new Error()
    const contents = await readFile(file)
    const scripts = JSON.parse(contents).scripts
    if (steps.some((step) => step.node && typeof scripts?.[step.name] !== 'string'))
      throw new Error()
    hash.update(contents)
  }
  return {
    head: await git('rev-parse', 'HEAD'),
    hash: hash.digest('hex'),
    fingerprint: await fingerprint(cwd),
  }
}

// Never stage project changes. Bind confirmations and saved steps to the actual files.
async function fingerprint(cwd) {
  const git = async (...args) =>
    (
      await promisify(execFile)('git', args, {
        cwd,
        windowsHide: true,
        timeout: 15000,
        encoding: 'buffer',
        maxBuffer: 8 * 1024 * 1024,
      })
    ).stdout
  const hash = createHash('sha256')
  hash.update(await git('diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--'))
  const names = (await git('ls-files', '--others', '--exclude-standard', '-z'))
    .toString()
    .split('\0')
    .filter(Boolean)
  if (names.length > 500)
    throw new InputError('Too many untracked files for checks. Ignore build output first.')
  let remaining = 16 * 1024 * 1024
  for (const name of names) {
    const path = join(cwd, name)
    const stat = await lstat(path)
    remaining -= stat.size
    if (!stat.isFile() || remaining < 0)
      throw new InputError('Check untracked links or large files first.')
    hash.update(JSON.stringify([name, stat.size])).update(await readFile(path))
  }
  return hash.digest('hex')
}

function same(a, b) {
  return a?.head === b.head && a.hash === b.hash && a.fingerprint === b.fingerprint
}

async function suite(current, steps, start, signal, svc, save, progress, initial) {
  const images =
    svc.checkImages &&
    imageDelivery(svc.checkImages.outbox, svc.checkImages.outbox, svc.checkImages.send)
  const passed = []
  let result
  for (let i = start; i < steps.length; i++) {
    signal.throwIfAborted()
    const step = steps[i]
    if (i > start && !same(initial, await inspect(current, steps)))
      throw new InputError('A check changed the worktree. Inspect /changes before continuing.')
    progress?.('commentary', 'Checking ' + (i + 1) + '/' + steps.length + ' · ' + step.name)
    save({ index: i, active: true })
    result = await run(current.workspace, step, signal, images?.folder)
    if (result.outcome !== 'Passed') {
      save({ index: i, active: false })
      break
    }
    passed.push(step.name + ' passed')
    save(i + 1 < steps.length ? { index: i + 1, active: false } : undefined)
  }
  if (steps.length > 1) result.answer = [...passed, result.answer].join('\n')
  if (images) {
    const notice = await images.deliver(signal).catch(() => 'Could not deliver screenshots.')
    if (notice) result.answer += '\n' + notice
  }
  signal.throwIfAborted()
  if (result.outcome === 'Passed' && same(initial, await inspect(current, steps)))
    result.checked = initial
  return result
}

export async function checkedHead(session, config) {
  const steps = commands(config)
  const run = session.runs?.[0]
  return Boolean(
    steps &&
      run?.outcome === 'Passed' &&
      run.checked &&
      same(run.checked, await inspect(session, steps)),
  )
}

export async function sourcePatch(cwd, baseCommit) {
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(baseCommit || ''))
    throw new InputError('Missing worktree base.')
  const run = async (...args) =>
    (await promisify(execFile)('git', args, { cwd, windowsHide: true, timeout: 15000 })).stdout
  const source = [
    'js',
    'cjs',
    'mjs',
    'ts',
    'tsx',
    'jsx',
    'css',
    'html',
    'py',
    'go',
    'rs',
    'java',
    'cs',
    'rb',
    'php',
    'sh',
    'sql',
    'kt',
    'swift',
    'vue',
    'svelte',
  ]
  return run(
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--ignore-submodules',
    '--unified=1',
    baseCommit,
    '--',
    ...source.map((ext) => '*.' + ext),
    ...['*.env*', '*secret*', '*credential*', '*private_key*'].map(
      (path) => ':(exclude,icase)' + path,
    ),
  )
}

export function projectChecks(mode) {
  let pending
  return {
    cancel() {
      pending = undefined
    },
    async open({
      session,
      direct,
      arg,
      reply,
      room,
      view,
      queue,
      svc,
      message,
      profile,
      n,
      busy,
      store,
      team,
    }) {
      if (!direct) return reply('Open /checks in a private worktree chat.')
      const prior = pending
      pending = undefined
      if (!session?.baseCommit || !session.branch)
        return reply('Start with /worktree in private chat.', [back])
      if (view !== 'advanced')
        return reply('Choose Advanced mode to run checks.', [
          [btn('Advanced mode', '/mode advanced')],
          back,
        ])
      if (bounded(mode, session.permission) !== 'danger-full-access')
        return reply('Project scripts require full access on the host and in this session.', [back])
      const steps = commands(svc?.checks?.[session.project])
      if (!steps) return reply('Set PROJECT_CHECKS for this project on the host.', [back])
      if (queue.paused || queue.jobs.length >= 20 || queue.workspaceBusy(session.workspace) || session.plan || busy)
        return reply('Finish pending work before running checks.', [back])
      const script = steps.map((s) => s.name).join(' + ')
      const identity = JSON.stringify([
        room,
        session.uid,
        session.workspace,
        session.branch,
        script,
        team.revision,
        session.account,
        session.model,
        session.handoff?.request,
      ])
      const request = arg.match(/^(review|fix)(?:\s+([\s\S]+))?$/)
      if (arg && arg !== 'resume' && !request) {
        if (
          !message.callback ||
          prior?.token !== arg ||
          prior.identity !== identity ||
          Date.now() >= prior.expires
        )
          return reply('Confirmation expired. Open /checks again.', [back])
        queue.enqueue({
          check: script,
          flow: prior.options?.kind || script,
          checkAgent:
            prior.options?.kind === 'fix' ? 'codex' : prior.options ? 'review' : undefined,
          request: 'Run ' + script,
          direct,
          uid: session.uid,
          room,
          n,
          profile,
          message: {
            chat: message.chat,
            message_id: message.message_id,
            sessionTag: () => session.uid.slice(0, 12),
          },
          async execute(current, signal, progress, usage, exhausted) {
            const actual = await inspect(current, steps)
            if (!same(prior, actual))
              throw new InputError(
                'The commit, files or package script changed. Open /checks again.',
              )
            const save = (state, snapshot = actual) => {
              if (signal.aborted) return
              const latest = store.read(room).list[n - 1]
              if (state) latest.checkpoint = { ...snapshot, ...state }
              else delete latest.checkpoint
              store.saveSession(room, n, latest)
            }
            if (!prior.options)
              return suite(current, steps, prior.start, signal, svc, save, progress, actual)
            return verify({
              options: prior.options,
              signal,
              svc,
              progress,
              usage,
              exhausted,
              session: current,
              baseline: actual,
              inspect: () => inspect(current, steps),
              patch: async () => preview(await sourcePatch(current.workspace, current.baseCommit)),
              run: async (snapshot) => {
                return suite(
                  current,
                  steps,
                  0,
                  signal,
                  svc,
                  (state) => save(state, snapshot),
                  progress,
                  snapshot,
                )
              },
            })
          },
        })
        const execution = queue.pump()
        if (queue.status(room, n) !== 'Running') {
          void execution
          return reply('Checks queued for this account.', [[btn('View queue', '/queue')]])
        }
        return execution
      }
      const ticket = {
        identity,
        token: randomBytes(10).toString('hex'),
        expires: Date.now() + 120000,
      }
      pending = ticket
      try {
        if (request)
          ticket.options = verificationOptions(
            request[1],
            request[2] || session.handoff?.request,
            session,
            team,
            svc,
          )
        Object.assign(ticket, await inspect(session, steps))
      } catch (e) {
        if (e instanceof InputError) return reply(e.message, [back])
        return reply('Check the worktree branch and its package.json script.', [back])
      }
      if (pending !== ticket) return
      const checkpoint = session.checkpoint
      if (arg === 'resume' && (!same(checkpoint, ticket) || !steps[checkpoint.index]))
        return reply('No saved step or files changed. Start over with /checks.', [back])
      ticket.start = arg === 'resume' ? checkpoint.index : 0
      const resume =
        arg === 'resume'
          ? 'Retry ' +
            steps[ticket.start].name +
            '. ' +
            (checkpoint.active
              ? 'Its previous result is unknown. Inspect partial effects first.'
              : 'Earlier successful steps will be skipped.') +
            '\n'
          : ''
      const labels = steps
        .slice(ticket.start)
        .map((s) =>
          s.node ? 'node --run ' + s.name : s.name + ' (' + basename(s.command[0]) + ')',
        )
      return reply(
        (ticket.options?.notice || '') +
          '**Run project checks?**\n\n`' +
          session.branch +
          '` · `' +
          ticket.head.slice(0, 12) +
          '`\n' +
          resume +
          '`' +
          labels.join('`\n`') +
          '`\n\nThis runs local code with full host access, including uncommitted edits. The last lines of output and any test screenshots will appear here. Expires in two minutes.',
        [
          [
            btn(
              ticket.options?.kind === 'fix' ? 'Allow one fix' : 'Run once',
              '/checks ' + ticket.token,
              'danger',
            ),
            btn('Cancel', '/menu'),
          ],
          ...(!arg
            ? [[btn('Add review', '/checks review'), btn('Review & fix', '/checks fix')]]
            : []),
          ...(checkpoint && !arg ? [[btn('Resume checks', '/checks resume')]] : []),
        ],
      )
    },
  }
}

async function run(cwd, step, signal, folder) {
  signal.throwIfAborted()
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(path|pathext|systemroot|windir|comspec|home|userprofile|temp|tmp|tmpdir|lang)$/i.test(key),
    ),
  )
  const child = spawn(step.command[0], step.command.slice(1), {
    cwd,
    env: { ...env, ...(folder ? { CFT_SCREENSHOTS: folder } : {}), CI: '1', NO_COLOR: '1' },
    windowsHide: true,
    detached: !windows,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let tail = ''
  const collect = (chunk) => {
    tail = (tail + chunk).slice(-4096)
  }
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', collect)
  const stop = () => {
    if (!child.pid) return
    if (windows)
      execFile(
        join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'],
        { windowsHide: true },
        () => child.kill(),
      )
    else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill()
      }
    }
  }
  signal.addEventListener('abort', stop, { once: true })
  const code = await new Promise((resolve) => {
    child.once('error', () => resolve(null))
    child.once('close', resolve)
  })
  signal.removeEventListener('abort', stop)
  if (signal.aborted) throw new InputError('Checks stopped or timed out.')
  const outcome = code === 0 ? 'Passed' : 'Failed'
  const text = preview(tail.replaceAll(cwd, '.').replaceAll(cwd.replaceAll('\\', '/'), '.')).slice(
    -1800,
  )
  return {
    outcome,
    answer:
      (code === 0 ? '✅ ' : '❌ ') +
      '**Checks ' +
      outcome.toLowerCase() +
      '**\n`' +
      (step.node ? 'node --run ' : '') +
      step.name +
      '` · ' +
      (code === null ? 'Process interrupted' : 'Exit ' + code) +
      (text ? '\n\n' + checkLog(text) : ''),
  }
}

export function checkLog(text) {
  const counts = Object.fromEntries(
    [...text.matchAll(/^(?:ℹ|#) (pass|fail|skipped) (\d+)$/gm)].map(([, k, n]) => [k, n]),
  )
  const summary =
    counts.pass && counts.fail
      ? counts.pass +
        ' passed · ' +
        counts.fail +
        ' failed' +
        (Number(counts.skipped) ? ' · ' + counts.skipped + ' skipped' : '') +
        '\n\n'
      : ''
  const lines = text.split('\n')
  if (text.length <= 420 && lines.length <= 7) return summary + '```\n' + text + '\n```'
  return (
    summary +
    lines
      .slice(-60)
      .map((line) => '>>> ' + line)
      .join('\n')
  )
}

export function preview(raw) {
  return stripVTControlCharacters(raw)
    .replace(/(?:[A-Z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\\/\r\n]+(?=[\\/])/gi, '~')
    .replace(/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/```/g, '``\u200b`')
    .replace(
      /^.*(?:password|secret|authorization|private[_ -]?key|api[_ -]?key|token|bearer\s).*/gim,
      '[sensitive line hidden]',
    )
    .replace(/(?:\d{6,}:[\w-]{25,}|(?:sk-|gh[pousr]_|github_pat_)[\w-]{12,})/g, '[hidden]')
    .trim()
}
