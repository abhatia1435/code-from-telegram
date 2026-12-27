import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { bounded } from '../app/permissions.js'
import { checkedHead } from './checks.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { realpath } from 'node:fs/promises'
import { btn, back, code } from '../telegram/ui.js'
import { InputError } from '../app/errors.js'
import { preview } from './checks.js'

async function snapshot(session) {
  const { workspace: cwd, baseCommit: base, branch } = session
  const git = async (...args) =>
    (
      await promisify(execFile)('git', args, { cwd, windowsHide: true, timeout: 15000 })
    ).stdout.trim()
  if (
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(base) ||
    !/^telegram\/[a-f0-9-]+$/.test(branch) ||
    (await realpath(await git('rev-parse', '--show-toplevel'))) !== (await realpath(cwd)) ||
    (await git('branch', '--show-current')) !== branch
  )
    throw new InputError('The worktree branch changed. Check /changes.')
  if (await git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'))
    throw new InputError(
      'Uncommitted files found. Review /changes and commit the intended files before continuing.',
    )
  const head = await git('rev-parse', 'HEAD')
  if (head === base) throw new InputError('No new commits in this worktree yet.')
  await git('merge-base', '--is-ancestor', base, head)
  const summary = await git(
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--shortstat',
    base,
    head,
    '--',
  )
  if (!summary) throw new InputError('No changes to release.')
  const range = base + '..' + head
  const total = Number(await git('rev-list', '--count', range))
  const subjects = (await git('log', '-12', '--format=%s', range)).split('\n').map(
    (s) =>
      preview(s)
        .replace(/[\x00-\x1f`*<>\[\]@#]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 110) || 'Untitled change',
  )
  const title = subjects[0]
  const notes =
    subjects.map((s) => '- ' + s).join('\n') +
    (total > 12 ? '\n… and ' + (total - 12) + ' earlier commits' : '')
  return { head, base, branch, summary, title, notes }
}

function validTarget(target) {
  return (
    typeof target?.repo === 'string' &&
    /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9_.-]*$/i.test(target.repo) &&
    typeof target.base === 'string' &&
    /^[a-z0-9][\w./-]{0,99}$/i.test(target.base) &&
    !target.base.includes('..') &&
    !target.base.endsWith('/')
  )
}

async function originMatches(cwd, repo) {
  const { stdout } = await promisify(execFile)('git', ['remote', 'get-url', 'origin'], {
    cwd,
    windowsHide: true,
    timeout: 10000,
  })
  return ['https://github.com/', 'git@github.com:'].some(
    (prefix) => stdout.trim().replace(/\.git$/, '') === prefix + repo,
  )
}

// Use the host CLI credential store, never a Telegram token, agent home or project-local CLI configuration.
async function github(path, body) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|SystemRoot|USERPROFILE|HOME|LOCALAPPDATA|APPDATA|XDG_CONFIG_HOME|TEMP|TMP|TMPDIR|PATHEXT)$/i.test(
        k,
      ),
    ),
  )
  const args = ['api', '--hostname', 'github.com', path]
  if (body) {
    args.push('--method', 'POST', '-F', 'draft=true')
    for (const field of ['head', 'base', 'title', 'body'])
      args.push('-f', field + '=' + body[field])
  }
  const { stdout } = await promisify(execFile)('gh', args, {
    cwd: homedir(),
    env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    windowsHide: true,
    timeout: 30000,
  })
  return JSON.parse(stdout)
}

function receipt(store, key, entry) {
  store.write(key, { events: [entry, ...(store.read(key).events || [])].slice(0, 12) })
}

async function submit(api, plan, target, authorized, record) {
  const root = '/repos/' + target.repo
  let attempted = false
  try {
    const repository = await api(root)
    if (repository.private !== true || repository.full_name !== target.repo)
      return 'Only the configured private GitHub repository is supported.'
    const [base, head] = await Promise.all(
      [target.base, plan.branch].map((b) => api(root + '/branches/' + encodeURIComponent(b))),
    )
    if (base.commit.sha !== plan.base || head.commit.sha !== plan.head)
      return 'GitHub branches changed or are missing. No draft created.'
    if (!(await authorized()))
      return 'Approval expired or the worktree changed. Open /release again.'
    attempted = true
    record('Submitting')
    const created = await api(root + '/pulls', {
      draft: true,
      head: plan.branch,
      base: target.base,
      title: plan.title,
      body: plan.notes,
    })
    if (!Number.isSafeInteger(created.number) || created.number <= 0 || created.draft !== true)
      throw Error()
    const url = 'https://github.com/' + target.repo + '/pull/' + created.number
    if (created.head?.sha !== plan.head || created.base?.sha !== plan.base) {
      record('Changed refs · #' + created.number)
      return 'GitHub refs changed during creation. Inspect the draft before continuing.\n' + url
    }
    record('Draft #' + created.number)
    return '**Draft PR created**\n' + url + '\n\nNo merge or release requested.'
  } catch {
    if (attempted) {
      record('Delivery unknown')
      return 'Draft status unknown. Check GitHub before trying again.'
    }
    return 'Could not verify both GitHub branches. Check the host login and pushed commits. No draft requested.'
  }
}

export function releaseMenu(mode) {
  let pending
  return {
    cancel() {
      pending = undefined
    },
    async open({ session, room, project, view, reply, arg, callback, svc, store }) {
      const prior = pending
      pending = undefined
      if (!session?.baseCommit)
        return reply('Start an isolated project chat with /worktree first.', [back])
      if (view === 'simple')
        return reply('Open Advanced mode to prepare a release.', [
          [btn('Advanced mode', '/mode advanced')],
          back,
        ])
      const key = 'drafts/' + room + '/' + session.uid
      if (arg === 'history') {
        const entries = store.read(key).events || []
        return reply(
          '**Draft history**\n\n' +
            (entries
              .map(
                (e) =>
                  e.time.slice(0, 16).replace('T', ' ') +
                  ' UTC · ' +
                  e.status +
                  '\n' +
                  code(e.repo) +
                  ' · ' +
                  code(e.head.slice(0, 12)),
              )
              .join('\n\n') || 'No draft attempts in this chat.'),
          [back],
        )
      }
      const confirming = arg && arg !== 'notes'
      const ticket = { token: randomBytes(10).toString('hex') }
      const expired = () => reply('Approval expired. Open /release again.', [back])
      if (
        confirming &&
        (!callback || !prior?.ready || prior.token !== arg || Date.now() >= prior.until)
      )
        return expired()
      pending = ticket
      try {
        const plan = await snapshot(session)
        const { head, branch, summary, notes } = plan
        if (arg === 'notes')
          return reply('**Release notes**\n\n```markdown\n' + notes + '\n```', [
            [btn('‹ Preview', '/release')],
            back,
          ])
        const target = structuredClone(svc.drafts?.[project])
        const binding = JSON.stringify([
          room,
          session.uid,
          session.workspace,
          project,
          plan,
          target,
          session.runs?.[0]?.started,
        ])
        if (confirming && prior.binding !== binding) return expired()
        const rows = [[btn('Release notes', '/release notes'), btn('Changes', '/changes')]]
        const text = [
          '**Release preview** · ' + code(project),
          code(branch) + ' · ' + code(head.slice(0, 12)),
          summary,
          '',
          notes,
          '',
        ]
        let eligible = false
        if (!validTarget(target)) text.push('Local preview only. No GitHub changes.')
        else if (bounded(mode, session.permission) !== 'danger-full-access')
          text.push('Local preview only. GitHub drafts require full host and session access.')
        else if (!(await originMatches(session.workspace, target.repo)))
          text.push('Local preview only. Git origin does not match the configured repository.')
        else if (!(await checkedHead(session, svc.checks?.[project]))) {
          text.push('Run /checks on this commit before requesting a GitHub draft.')
          rows.unshift([btn('Run checks', '/checks')])
        } else {
          eligible = true
          text.push(
            '**Checks passed**',
            'Private GitHub draft · ' + code(target.repo) + ' → ' + code(target.base),
            'The title is the first commit above. The notes become the PR description. Both branches must already be on GitHub. Drafts may trigger CI. Approval expires in two minutes.',
          )
          rows.unshift([
            btn('Create draft PR', '/release ' + ticket.token, 'primary'),
            btn('Cancel', '/menu'),
          ])
        }
        if (pending !== ticket) return expired()
        if (confirming) {
          if (!eligible) return expired()
          const authorized = async () =>
            pending === ticket &&
            Date.now() < prior.until &&
            JSON.stringify(await snapshot(session)) === JSON.stringify(plan) &&
            (await checkedHead(session, svc.checks[project])) &&
            pending === ticket &&
            Date.now() < prior.until
          const result = await submit(svc.github || github, plan, target, authorized, (status) =>
            receipt(store, key, {
              time: new Date().toISOString(),
              repo: target.repo,
              head,
              status,
            }),
          )
          return reply(result, [[btn('Draft history', '/release history')], back])
        }
        if (eligible) Object.assign(ticket, { binding, until: Date.now() + 120000, ready: true })
        if (store.read(key).events?.length) rows.push([btn('Draft history', '/release history')])
        return reply(text.join('\n'), [...rows, back])
      } catch (e) {
        return reply(
          e instanceof InputError
            ? e.message
            : 'Could not verify worktree history. Check /changes.',
          [back],
        )
      }
    },
  }
}
