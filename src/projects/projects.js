import { realpathSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve, relative, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { btn, back, strong } from '../telegram/ui.js'
import { preview, sourcePatch } from './checks.js'

const git = (cwd, ...args) =>
  promisify(execFile)('git', args, { cwd, windowsHide: true, timeout: 60000 })
export function projects(
  workspace,
  config = '{}',
  root = join(homedir(), '.codex', 'worktrees'),
  external = [],
) {
  const entries = JSON.parse(config)
  if (
    !entries ||
    Array.isArray(entries) ||
    typeof entries !== 'object' ||
    Object.keys(entries).length > 32
  )
    throw Error('Invalid PROJECTS configuration')
  const paths = new Map([['default', '.']])
  for (const [name, path] of Object.entries(entries)) {
    if (
      !/^[a-z][a-z0-9_-]{0,29}$/.test(name) ||
      name === 'default' ||
      typeof path !== 'string' ||
      !path
    )
      throw Error('Invalid project alias or path')
    paths.set(name, path)
  }
  function directory(name) {
    if (!paths.has(name)) throw Error('Unknown project')
    const base = realpathSync.native(workspace)
    const path = realpathSync.native(resolve(base, paths.get(name)))
    const rel = relative(base, path)
    const outside = isAbsolute(rel) || rel.startsWith('..')
    const allowed =
      isAbsolute(paths.get(name)) && Array.isArray(external) && external.includes(path)
    if ((outside && !allowed) || !statSync(path).isDirectory()) throw Error('Invalid folder')
    return path
  }
  return {
    names: [...paths.keys()],
    directory,
    async isolate(name) {
      const cwd = directory(name)
      const top = (await git(cwd, 'rev-parse', '--show-toplevel')).stdout.trim()
      if (realpathSync.native(top) !== cwd) throw Error('Choose a repository root')
      const id = randomUUID().slice(0, 12)
      const path = join(root, id, name)
      const branch = 'telegram/' + id
      const baseCommit = (await git(cwd, 'rev-parse', '--verify', 'HEAD')).stdout.trim()
      await git(cwd, 'worktree', 'add', '-b', branch, path, baseCommit)
      return { workspace: path, branch, baseCommit }
    },
  }
}

export async function changeSummary(session, diff = false) {
  if (!session?.branch || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(session.baseCommit || ''))
    return 'Start a new /worktree to record the starting commit.'
  const { workspace, baseCommit, branch } = session
  try {
    const run = async (...args) => (await git(workspace, ...args)).stdout
    if ((await run('branch', '--show-current')).trim() !== branch)
      return 'The worktree branch changed. Check the checkout before continuing.'
    const head = (await run('rev-parse', 'HEAD')).trim()
    if (diff) {
      const patch = await sourcePatch(workspace, baseCommit)
      if (!patch) return 'No tracked changes in supported source files. See /changes for totals.'
      const text = preview(patch)
      return (
        '**Source changes**\nSince `' +
        baseCommit.slice(0, 12) +
        '` · tracked source only\n\n```diff\n' +
        text.slice(0, 2400) +
        '\n```' +
        (text.length > 2400 ? '\nPreview shortened.' : '')
      )
    }
    const summary = (
      await run('diff', '--no-ext-diff', '--no-textconv', '--shortstat', baseCommit, '--')
    ).trim()
    const files = await run('ls-files', '--others', '--exclude-standard', '-z')
    return [
      '**Worktree changes**',
      'Base `' + baseCommit.slice(0, 12) + '`',
      'Head `' + head.slice(0, 12) + '`',
      summary || 'No tracked changes.',
      files.split('\0').length - 1 + ' untracked files',
    ].join('\n')
  } catch {
    return 'Cannot read the worktree summary. Check that the repository and starting commit are available.'
  }
}

export async function projectCommand({ cmd, arg, state, room, store, svc, reply, direct, busy }) {
  const catalog = svc?.projects
  if (!catalog) return reply('Project selection is unavailable.')
  const name = arg || state.project || 'default'
  if (cmd === 'project' && !arg) {
    const keys = catalog.names.map((alias) => [
      btn((name === alias ? '✓  ' : '') + alias, '/project ' + alias),
    ])
    return reply(
      '**Projects**\n\nChoose a project to resume its chat. Use /new for a separate chat. Each topic remembers its own selection.\n\nSelected   ' +
        strong(name),
      [...keys, [btn('New isolated chat', '/worktree ' + name)], back],
    )
  }
  if (!catalog.names.includes(name)) return reply('Choose an allowed project from /project.')
  if (cmd === 'worktree' && (typeof busy === 'function' ? busy(catalog.directory(name)) : busy))
    return reply('Wait for the running task to finish before creating a worktree.')
  let extra
  try {
    extra =
      cmd === 'worktree' ? await catalog.isolate(name) : { workspace: catalog.directory(name) }
  } catch {
    return reply(
      cmd === 'worktree'
        ? 'Cannot create a worktree. Choose a Git repository with a commit.'
        : 'Project folder unavailable. Check the host configuration.',
    )
  }
  if (
    cmd === 'project' &&
    state.project === name &&
    state.list[state.active - 1]?.workspace === extra.workspace
  )
    return reply('Already using ' + strong(name) + '. Send /new for a separate chat.', [back])
  const before = structuredClone(state)
  if (cmd === 'project') {
    state.project = name
    const index = state.list.findLastIndex(
      (s) =>
        s &&
        !s.archived &&
        !s.snapshot &&
        !s.branch &&
        s.project === name &&
        s.workspace === extra.workspace,
    )
    if (index >= 0) {
      state.active = index + 1
      store.saveChanges(room, before, state)
      return reply(
        'Resumed ' + strong(state.list[index].name) + '. Use /new for a separate chat.',
        [[btn('Open chat', '/menu')]],
      )
    }
  }
  const item = createSession(state, svc, {
    name: name + (extra.branch ? ' • ' + extra.branch : ''),
    project: name,
    ...extra,
  })
  state.active = state.list.push(item)
  store.saveChanges(room, before, state)
  return reply(
    '**New project chat**\n\n' +
      strong(item.name) +
      (direct ? '\n`' + item.workspace + '`' : '') +
      (item.branch
        ? '\nStarted at `' +
          item.baseCommit.slice(0, 12) +
          '`. Uncommitted changes stay in the original folder.'
        : '\nNew chats here will use this project.'),
    [[btn('Open chat', '/menu')]],
  )
}

export function createSession(state, svc, fields) {
  const project = fields.project || state.project
  return {
    account: state.account,
    agent: fields.snapshot ? undefined : state.agent,
    provider: fields.snapshot
      ? 'codex'
      : state.provider ||
        (!state.account && svc?.openModel && !svc.profile() ? 'opencode' : 'codex'),
    nativeModels: { ...state.nativeModels },
    model: state.model,
    effort: state.effort,
    project,
    workspace: fields.workspace || (project ? svc.projects.directory(project) : svc?.workspace),
    ...fields,
  }
}
