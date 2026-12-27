import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bridge, sessions } from '../src/app/bridge.js'
import { projects } from '../src/projects/projects.js'
import { telegram, callbackMessage } from '../src/telegram/telegram.js'
import { taskQueue } from '../src/app/task-queue.js'

function setup(t, mode) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'topics-')))
  const workspace = join(root, 'projects'),
    repo = join(workspace, 'demo')
  mkdirSync(repo, { recursive: true })
  const store = sessions(join(root, 'db'))
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const svc = {
    home: () => root,
    busy: () => false,
    profile: () => 'p',
    workspace,
    projects: projects(workspace, '{"demo":"demo","outside":".."}', join(root, 'trees')),
  }
  const turns = [],
    messages = []
  const { send } = telegram(async (_, m) => {
    messages.push(m)
    return { message_id: 5 }
  })
  const handle = bridge({
    mode,
    owner: 1,
    me: { id: 3, username: 'bot' },
    store,
    svc,
    send,
    run: async (task) => {
      turns.push(task)
      task.usage?.(125)
      task.save(task.id || 'thread-' + turns.length)
      return 'done'
    },
  })
  const msg = (text, topic = 11, extra = {}) =>
    handle({
      text,
      from: { id: 1 },
      message_id: 4,
      chat: topic ? { type: 'supergroup', id: -5 } : { type: 'private', id: 1 },
      is_topic_message: !!topic,
      message_thread_id: topic,
      ...extra,
    })
  return { msg, turns, messages, handle, repo, workspace, store, svc }
}

async function checkProject(t, mode = 'danger-full-access') {
  const ctx = setup(t, mode)
  const { repo, svc, msg, messages, handle } = ctx
  const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true })
  git('init', '-q')
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node test.cjs' } }))
  writeFileSync(join(repo, 'test.cjs'), 'console.log("fixture passed")')
  git('add', '.')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base',
  )
  svc.checks = { demo: 'test' }
  await msg('/worktree demo', 0)
  const tap = (data) =>
    handle(
      callbackMessage(
        {
          data,
          from: { id: 1 },
          message: { from: { id: 3 }, chat: { type: 'private', id: 1 }, message_id: 5 },
        },
        1,
        3,
      ),
    )
  const button = (label) =>
    messages
      .at(-1)
      .reply_markup?.inline_keyboard.flat()
      .find((b) => b.text === label)?.callback_data
  return { ...ctx, tap, button, git }
}

async function releaseProject(t) {
  const ctx = await checkProject(t)
  const { store, msg, git } = ctx
  const session = store.read('p/1/0').list[0]
  const cwd = session.workspace
  const commit = (title) => {
    writeFileSync(join(cwd, 'library.js'), '// ' + title)
    git('-C', cwd, 'add', 'library.js')
    git(
      '-C',
      cwd,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      title,
    )
  }
  commit('Fix rounding on the order page')
  await msg('/mode advanced', 0)
  return { ...ctx, commit, cwd, session }
}

test('private release preview uses committed worktree history only and stays local by default', async (t) => {
  const { msg, button, tap, messages, cwd } = await releaseProject(t)
  await msg('/menu', 0)
  await tap(button('Release'))
  assert.match(messages.at(-1).text, /Fix rounding on the order page/)
  assert.match(messages.at(-1).text, /Local preview/)
  assert.equal(button('Create draft PR'), undefined)
  await tap(button('Release notes'))
  assert.match(messages.at(-1).text, /Fix rounding/)
  assert.doesNotMatch(messages.at(-1).text, /example\.com|library\.js/)
  await msg('/connect')
  await msg('/release')
  assert.match(messages.at(-1).text, /private/i)
  writeFileSync(join(cwd, 'extra'), 'secret')
  await msg('/release', 0)
  assert.match(messages.at(-1).text, /uncommitted/i)
})

async function testedDraft(t) {
  const ctx = await releaseProject(t)
  const { svc, git, cwd, session, msg, tap, button, messages } = ctx
  const target = { repo: 'example/project', base: 'main' }
  const calls = []
  const head = git('-C', cwd, 'rev-parse', 'HEAD').toString().trim()
  git('remote', 'add', 'origin', 'https://github.com/example/project.git')
  svc.drafts = { demo: target }
  svc.github = async (path, body) => {
    calls.push({ path, body })
    if (path === '/repos/example/project') return { private: true, full_name: target.repo }
    if (path.endsWith('/branches/main')) return { commit: { sha: session.baseCommit } }
    if (path.endsWith('/branches/' + encodeURIComponent(session.branch)))
      return { commit: { sha: head } }
    if (path.endsWith('/pulls') && body)
      return { number: 42, draft: true, head: { sha: head }, base: { sha: session.baseCommit } }
    throw Error('Unexpected route')
  }
  await msg('/release', 0)
  assert.equal(button('Create draft PR'), undefined)
  assert.match(messages.at(-1).text, /checks/i)
  await msg('/checks', 0)
  await tap(button('Run once'))
  await msg('/release', 0)
  return { ...ctx, calls, head, target }
}

test('GitHub draft needs a passing head and private approval, with a receipt and no replay', async (t) => {
  const { tap, msg, button, messages, calls, session } = await testedDraft(t)
  assert.equal(calls.length, 0)
  const confirm = button('Create draft PR')
  await msg(confirm.split('~')[0], 0)
  assert.equal(calls.length, 0)
  await msg('/release', 0)
  const current = button('Create draft PR')
  await tap(current)
  assert.match(messages.at(-1).text, /pull\/42/)
  await tap(current)
  await msg('/release history', 0)
  assert.match(messages.at(-1).text, /Draft #42/)
  const writes = calls.filter((r) => r.body)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].body.head, session.branch)
  assert.equal(writes[0].body.draft, true)
  assert.equal(writes[0].body.base, 'main')
  assert.match(writes[0].body.body, /Fix rounding/)
})

test('stale head or changed target invalidates approval before GitHub receives a write', async (t) => {
  const { button, tap, msg, target, calls, commit, messages } = await testedDraft(t)
  const old = button('Create draft PR')
  target.repo = 'example/other'
  await tap(old)
  assert.equal(calls.length, 0)
  target.repo = 'example/project'
  await msg('/release', 0)
  const latest = button('Create draft PR')
  commit('Another commit')
  await tap(latest)
  assert.equal(calls.length, 0)
  await msg('/release', 0)
  assert.equal(button('Create draft PR'), undefined)
  assert.match(messages.at(-1).text, /checks/i)
})

test('public repositories and stale remote branches are blocked, unknown delivery is recorded without retry', async (t) => {
  const { tap, button, msg, messages, svc, calls } = await testedDraft(t)
  let scenario = 'public'
  const api = svc.github
  svc.github = async (path, body) => {
    const result = await api(path, body)
    if (scenario === 'public' && result.full_name) result.private = false
    if (scenario === 'moved' && result.commit) result.commit.sha = 'b'.repeat(40)
    if (body) throw Error('response lost')
    return result
  }
  await tap(button('Create draft PR'))
  assert.match(messages.at(-1).text, /private GitHub/)
  scenario = 'moved'
  await msg('/release', 0)
  await tap(button('Create draft PR'))
  assert.match(messages.at(-1).text, /branches changed/)
  assert.equal(calls.filter((r) => r.body).length, 0)
  scenario = 'timeout'
  await msg('/release', 0)
  const confirm = button('Create draft PR')
  await Promise.all([tap(confirm), tap(confirm)])
  assert.equal(calls.filter((r) => r.body).length, 1)
  await msg('/release history', 0)
  assert.match(messages.at(-1).text, /Delivery unknown/)
})

test('Advanced worktree menu fits narrow screens and keeps secondary controls one tap away', async (t) => {
  const { msg, tap, button, messages } = await checkProject(t)
  await msg('/mode advanced', 0)
  const card = messages.at(-1)
  assert.ok(card.reply_markup.inline_keyboard.every((row) => row.length <= 3))
  assert.ok(card.reply_markup.inline_keyboard.length <= 7)
  assert.match(card.text, /Advanced/)
  assert.match(card.text, /Ready/)
  await tap(button('More'))
  for (const name of ['Access', 'Groups', 'Budget', 'Health', 'Topics', 'Help', 'Memory'])
    assert.ok(button(name), name)
  await tap(button('‹  Menu'))
  assert.ok(button('Run checks'))
})

test('ordered checks attach screenshots and resume only the failed step after fresh confirmation', async (t) => {
  const { msg, tap, button, messages, store, svc } = await checkProject(t)
  const cwd = store.read('p/1/0').list[0].workspace
  const outbox = join(svc.workspace, 'outbox')
  mkdirSync(outbox)
  const pictures = []
  svc.checkImages = { outbox, send: async (name) => pictures.push(name) }
  svc.checks.demo = [{ name: 'lint', command: [process.execPath, 'lint.cjs'] }, 'test']
  writeFileSync(join(cwd, 'lint.cjs'), 'console.log("lint ran")')
  writeFileSync(
    join(cwd, 'test.cjs'),
    `
    const fs=require('fs'), folder=process.env.CFT_SCREENSHOTS
    fs.mkdirSync(folder)
    fs.writeFileSync(folder+'/result.png',Buffer.from("89504e470d0a1a0a"+"00".repeat(40),"hex"))
    process.exitCode=1`,
  )
  await msg('/mode advanced', 0)
  await msg('/checks', 0)
  await tap(button('Run once'))
  assert.match(messages.at(-1).text, /lint.+passed/i)
  assert.match(messages.at(-1).text, /Checks failed/)
  assert.equal(pictures.length, 1)
  await msg('/checks resume', 0)
  assert.match(messages.at(-1).text, /Retry test/)
  assert.doesNotMatch(messages.at(-1).text, /lint.cjs/)
  await tap(button('Run once'))
  assert.doesNotMatch(messages.at(-1).text, /lint ran/)
  assert.equal(pictures.length, 2)
  writeFileSync(join(cwd, 'test.cjs'), 'console.log("changed")')
  await msg('/checks resume', 0)
  assert.match(messages.at(-1).text, /changed/)
})

async function reviewedWorktree(t) {
  const ctx = await checkProject(t)
  const { store, svc, msg } = ctx
  svc.openModel = 'demo/first'
  svc.model = 'demo-codex'
  svc.models = async () => [{ name: svc.model }]
  const cwd = store.read('p/1/0').list[0].workspace
  writeFileSync(join(cwd, 'test.cjs'), "require('./logic.cjs')")
  const file = join(cwd, 'logic.cjs')
  writeFileSync(file, 'console.log("broken"); process.exitCode=1')
  ctx.git('-C', cwd, 'add', 'logic.cjs')
  const requests = []
  const agent = {
    async run(turn) {
      requests.push(turn)
      turn.onEvent({ type: 'usage', tokens: 25 })
      if (!turn.repair)
        return {
          text: JSON.stringify(
            turn.prompt.includes('broken') &&
              !turn.prompt.includes('"after":"console.log(\\"repair verified')
              ? { verdict: 'issues', findings: ['Wrong return value'] }
              : { verdict: 'clear', findings: [] },
          ),
        }
      return {
        text: JSON.stringify({
          path: 'logic.cjs',
          before: 'console.log("broken"); process.exitCode=1',
          after: 'console.log("repair verified")',
        }),
      }
    },
  }
  svc.checkAgents = { opencode: agent, codex: agent }
  await msg('/mode advanced', 0)
  await msg('/team demo reviewer2 codex demo-codex', 0)
  return { ...ctx, requests, file }
}

test('confirmed repair uses one fresh Codex call and repeats checks and parallel review once', async (t) => {
  const { msg, button, tap, messages, requests } = await reviewedWorktree(t)
  await msg('/checks fix return correct answer', 0)
  assert.match(messages.at(-1).text, /one repair/i)
  assert.equal(requests.length, 0)
  await tap(button('Allow one fix'))
  assert.equal(requests.length, 5)
  assert.deepEqual(
    requests.map((r) => r.mode),
    ['read-only', 'read-only', 'read-only', 'read-only', 'read-only'],
  )
  assert.ok(requests.every((r) => !r.id))
  assert.match(requests[2].prompt, /Wrong return value/)
  const finalEvidence = JSON.parse(requests.at(-1).prompt.split('\n').at(-1))
  assert.equal(finalEvidence.repair.after, 'console.log("repair verified")')
  assert.equal(finalEvidence.repair.path, 'logic.cjs')
  assert.match(messages.at(-1).text, /repair verified/)
  await msg('/history', 0)
  assert.match(messages.at(-1).text, /Passed.*125 tokens/)
  await msg('/budget', 0)
  assert.match(messages.at(-1).text, /125/)
})

test('review disagreement, exhausted budget and stale confirmation block automatic edits', async (t) => {
  const { msg, button, tap, messages, requests, svc } = await reviewedWorktree(t)
  const confirm = async () => {
    await msg('/checks fix correct addition', 0)
    await tap(button('Allow one fix'))
  }
  const agent = svc.checkAgents.opencode
  svc.checkAgents.opencode = { run: async () => ({ text: '{"verdict":"clear","findings":[]}' }) }
  await confirm()
  assert.match(messages.at(-1).text, /disagree/)
  svc.checkAgents.opencode = agent
  await msg('/budget 26', 0)
  await confirm()
  assert.match(messages.at(-1).text, /budget reached/i)
  await msg('/checks fix correct addition', 0)
  const old = button('Allow one fix')
  await msg('/menu', 0)
  await tap(old)
  assert.match(messages.at(-1).text, /expired/)
  assert.ok(requests.every((r) => !r.repair))
})

test('review alone cannot edit and an unsuccessful repair never loops', async (t) => {
  const { msg, button, tap, messages, requests, svc, file } = await reviewedWorktree(t)
  await msg('/checks review correct addition', 0)
  await tap(button('Run once'))
  assert.equal(requests.length, 2)
  assert.ok(requests.every((r) => !r.repair))
  const agent = svc.checkAgents.codex
  svc.checkAgents.codex = {
    async run(turn) {
      const result = await agent.run(turn)
      if (turn.repair)
        result.text = JSON.stringify({
          ...JSON.parse(result.text),
          after: 'console.log("still broken"); process.exitCode=1',
        })
      return result
    },
  }
  await msg('/checks fix correct addition', 0)
  await tap(button('Allow one fix'))
  assert.match(messages.at(-1).text, /Repair limit reached/)
  assert.equal(requests.filter((r) => r.repair).length, 1)
})

test('repair refuses model output targeting tests or a different path', async (t) => {
  const { msg, button, tap, messages, svc, file, store } = await reviewedWorktree(t)
  const agent = svc.checkAgents.codex
  const cwd = store.read('p/1/0').list[0].workspace
  svc.checkAgents.codex = {
    async run(turn) {
      if (!turn.repair) return agent.run(turn)
      return {
        text: JSON.stringify({
          path: 'test.cjs',
          before: "require('./logic.cjs')",
          after: 'process.exit(0)',
        }),
      }
    },
  }
  await msg('/checks fix correct addition', 0)
  await tap(button('Allow one fix'))
  assert.match(messages.at(-1).text, /No safe matching source edit/)
  assert.equal(readFileSync(join(cwd, 'test.cjs'), 'utf8'), "require('./logic.cjs')")
  assert.match(readFileSync(file, 'utf8'), /broken/)
})

test('Advanced mode runs one confirmed project check in a worktree without calling an agent', async (t) => {
  const { msg, tap, button, messages, turns } = await checkProject(t)
  await msg('/menu', 0)
  assert.equal(button('Run checks'), undefined)
  await msg('/mode advanced', 0)
  assert.match(button('Run checks'), /^\/checks~/)
  await tap(button('Run checks'))
  assert.match(messages.at(-1).text, /node --run test/)
  const confirm = button('Run once')
  await tap(confirm)
  assert.match(messages.at(-1).text, /Checks passed[\s\S]*fixture passed/)
  await tap(button('Changes'))
  assert.match(messages.at(-1).text, /Worktree changes/)
  await tap(confirm)
  assert.match(messages.at(-1).text, /expired/)
  await msg('/history', 0)
  assert.match(messages.at(-1).text, /Passed · local · test/)
  assert.equal(turns.length, 0)
})

test('project check failure shows a short private log with common credentials masked', async (t) => {
  const { msg, tap, button, messages, store } = await checkProject(t)
  await msg('/mode advanced', 0)
  const cwd = store.read('p/1/0').list[0].workspace
  writeFileSync(
    join(cwd, 'test.cjs'),
    'console.error("x".repeat(6000)); console.error("API_KEY=fakeFixtureKey\\nexpected 2, got 3"); console.error(process.cwd(), "C:/Users/example/fixture"); process.exitCode=2',
  )
  await msg('/checks', 0)
  await tap(button('Run once'))
  const log = messages.at(-1).text
  assert.match(log, /Checks failed[\s\S]*Exit [1-9][\s\S]*expected 2, got 3/)
  assert.ok(log.length < 2100)
  assert.ok(messages.at(-1).entities.some((e) => e.type === 'expandable_blockquote'))
  assert.doesNotMatch(log, /fakeFixtureKey/)
  assert.ok(!log.includes(cwd))
  assert.doesNotMatch(log, /Users\/example/)
  await msg('/history', 0)
  assert.match(messages.at(-1).text, /Failed · local · test/)
  assert.doesNotMatch(messages.at(-1).text, /expected 2/)
})

test('project checks cannot run in groups, at workspace access or after a script change', async (t) => {
  const { msg, tap, button, messages, store } = await checkProject(t)
  await msg('/connect')
  await msg('/checks')
  assert.match(messages.at(-1).text, /private worktree/)
  await msg('/mode advanced', 0)
  await msg('/checks', 0)
  const cwd = store.read('p/1/0').list[0].workspace
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'echo unexpected' } }))
  await tap(button('Run once'))
  assert.match(messages.at(-1).text, /script changed/)
  await msg('/access workspace-write', 0)
  await msg('/checks', 0)
  assert.match(messages.at(-1).text, /require full access/)
  assert.equal(button('Run once'), undefined)
})

test(
  'project checks respect Stop and never continue after cancellation',
  { timeout: 15000 },
  async (t) => {
    const { msg, tap, button, messages, store } = await checkProject(t)
    const cwd = store.read('p/1/0').list[0].workspace
    writeFileSync(
      join(cwd, 'test.cjs'),
      "require('fs').writeFileSync('running', 'yes'); setTimeout(() => {}, 8000)",
    )
    await msg('/mode advanced', 0)
    await msg('/checks', 0)
    const running = tap(button('Run once'))
    const { existsSync } = await import('node:fs')
    for (let i = 0; i < 100 && !existsSync(join(cwd, 'running')); i++)
      await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(existsSync(join(cwd, 'running')))
    await msg('/stop', 0)
    await running
    await msg('/history', 0)
    assert.match(messages.at(-1).text, /Stopped · local · test/)
  },
)

test('diff preview is private, excludes untracked and sensitive files and keeps the base commit', async (t) => {
  const { msg, messages, store, git, repo, tap, button } = await checkProject(t)
  await msg('/mode advanced', 0)
  const cwd = store.read('p/1/0').list[0].workspace
  writeFileSync(join(cwd, 'test.cjs'), 'console.log("revised test", `template`)')
  writeFileSync(join(cwd, 'notes.txt'), 'untracked text')
  writeFileSync(join(cwd, '.env'), 'sensitive-value')
  git('-C', cwd, 'add', '-f', '.env')
  await msg('/changes', 0)
  await tap(button('Preview diff'))
  const log = messages.at(-1).text
  assert.match(log, /revised test/)
  assert.match(log, /`template`/)
  assert.ok(messages.at(-1).entities.some((e) => e.type === 'pre' && e.language === 'diff'))
  assert.doesNotMatch(log, /untracked text|sensitive-value/)
  assert.ok(log.length < 3000)
  assert.equal(readFileSync(join(repo, 'test.cjs'), 'utf8'), 'console.log("fixture passed")')
  await msg('/connect')
  await msg('/diff')
  assert.match(messages.at(-1).text, /private/)
})

test('forum mapping pins new sessions, preserves earlier workspaces and keeps topic replies scoped', async (t) => {
  const { msg, turns, messages, repo, workspace, store } = setup(t)
  await msg('/connect')
  await msg('/ask before')
  await msg('/topic demo')
  await msg('ordinary group message')
  await msg('/ask after')
  assert.equal(messages.at(-1).message_thread_id, 11)
  await msg('/new again')
  await msg('/ask next')
  await msg('/ask different', 12)
  await msg('/use 1')
  await msg('/ask original')
  assert.deepEqual(
    turns.map((x) => x.workspace),
    [workspace, repo, repo, workspace, workspace],
  )
  assert.equal(turns.at(-1).id, 'thread-1')
  await msg('/topic outside')
  await msg('/project ../foo')
  assert.equal(store.read('p/-5/11').project, 'demo')
  await msg('/topics', 0)
  assert.match(messages.at(-1).text, /Topic 11 +demo/)
  assert.ok(messages.every((m) => !m.text.includes(workspace)))
})

test('a real isolated worktree starts at HEAD and never changes the original checkout', async (t) => {
  const { repo, msg, turns, messages } = setup(t)
  const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true })
  git('init', '-q')
  writeFileSync(join(repo, 'file'), 'committed')
  git('add', 'file')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base',
  )
  writeFileSync(join(repo, 'file'), 'local')
  await msg('/connect')
  await msg('/worktree demo')
  await msg('/ask isolated')
  const cwd = turns[0].workspace
  assert.notEqual(cwd, repo)
  assert.equal(readFileSync(join(cwd, 'file'), 'utf8'), 'committed')
  assert.equal(readFileSync(join(repo, 'file'), 'utf8'), 'local')
  const base = git('rev-parse', 'HEAD').toString().trim().slice(0, 12)
  writeFileSync(join(cwd, 'file'), 'changed')
  writeFileSync(join(cwd, 'private-client.txt'), 'untracked')
  await msg('/changes')
  const report = messages.at(-1).text
  assert.ok(report.includes(base))
  assert.match(report, /1 file changed/)
  assert.match(report, /1 untracked/)
  assert.doesNotMatch(report, /private-client|changed contents/)
  assert.equal(turns.length, 1)
  assert.match(git('-C', cwd, 'branch', '--show-current').toString(), /^telegram\//)
})

test('stale binding requests and session controls cannot alter newer sessions', async (t) => {
  const { msg, store, handle, messages } = setup(t)
  await msg('/connect', 11, { date: 1 })
  assert.equal(store.read('binding').id, undefined)
  await msg('/connect')
  await msg('/disconnect', 0, { date: 1 })
  assert.equal(store.read('binding').id, -5)
  await msg('/new first')
  await msg('/settings')
  const data = messages
    .at(-1)
    .reply_markup.inline_keyboard.flat()
    .find((b) => b.text === 'Archive').callback_data
  assert.match(data, /^\/archive~/)
  const tap = () =>
    handle(
      callbackMessage(
        {
          data,
          from: { id: 1 },
          message: {
            from: { id: 3 },
            chat: { type: 'supergroup', id: -5 },
            message_id: 5,
            is_topic_message: true,
            message_thread_id: 11,
          },
        },
        1,
        3,
      ),
    )
  await msg('/new second')
  await tap()
  assert.equal(store.read('p/-5/11').active, 2)
  await msg('/use 1')
  await tap()
  assert.equal(store.read('p/-5/11').list[0].archived, true)
})

test('recovery waits for the required named login without consuming jobs', async (t) => {
  const { store } = setup(t)
  store.write('r', { list: [{ account: 'work' }] })
  store.write('jobs', { queue: [{ room: 'r', n: 1, request: 'test', message: {} }] })
  let signed = false,
    calls = 0
  const queue = taskQueue({
    store,
    belongs: () => true,
    svc: { home: () => '/test', available: () => signed },
    run: async () => {
      calls++
      return 'ok'
    },
    send: async () => {},
  })
  assert.equal(queue.resume(), false)
  assert.equal(store.read('jobs').queue.length, 1)
  signed = true
  assert.equal(queue.resume(), true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.equal(queue.jobs.length, 0)
})

test('a second group needs private owner approval and revocation affects only that group', async (t) => {
  const { msg, turns, store } = setup(t)
  const second = { chat: { type: 'supergroup', id: -22, title: 'Second' } }
  await msg('/connect')
  await msg('/connect', 11, second)
  await msg('/allowgroup -22', 0, { from: { id: 9 } })
  await msg('/ask ignored', 11, second)
  assert.equal(turns.length, 0)
  await msg('/allowgroup -22', 0)
  await msg('/ask allowed', 11, second)
  await msg('/ask original')
  assert.deepEqual(
    turns.map((task) => task.id),
    [undefined, undefined],
  )
  assert.deepEqual(store.read('binding').ids, [-5, -22])
  await msg('/disconnect -22', 0)
  await msg('/ask ignored', 11, second)
  await msg('/ask original again')
  assert.equal(turns.length, 3)
  assert.equal(turns.at(-1).id, 'thread-2')
})

test('fresh OpenCode thread retains a handoff without reusing the missing ID', async (t) => {
  const { msg, svc, turns } = setup(t)
  svc.openModel = 'demo/model'
  await msg('/new demo', 0)
  await msg('/provider opencode', 0)
  await msg('hello', 0)
  await msg('/fresh confirm', 0)
  await msg('continue', 0)
  assert.equal(turns[1].id, undefined)
  assert.equal(turns[1].context.previousTurn.request, 'hello')
})

test('external projects require an exact canonical host allowlist entry', (t) => {
  const { workspace, repo } = setup(t)
  const config = JSON.stringify({ other: workspace })
  assert.throws(() => projects(repo, config).directory('other'))
  assert.throws(() => projects(repo, config, undefined, [repo]).directory('other'))
  assert.equal(projects(repo, config, undefined, [workspace]).directory('other'), workspace)
  assert.throws(() => projects(repo, '{"other":".."}', undefined, [workspace]).directory('other'))
})

test('task history is scoped to this session and excludes private prompts and outputs', async (t) => {
  const { msg, messages, turns } = setup(t)
  await msg('private prompt', 0)
  await msg('/history', 0)
  assert.match(messages.at(-1).text, /Completed.*codex/i)
  assert.doesNotMatch(messages.at(-1).text, /private prompt|done/i)
  await msg('/new Another', 0)
  await msg('/history', 0)
  assert.match(messages.at(-1).text, /No tasks/)
  assert.equal(turns.length, 1)
})

test('a daily project budget blocks new work across sessions until the owner changes it in private', async (t) => {
  const { msg, messages, turns } = setup(t)
  await msg('/project demo', 0)
  await msg('/budget 100', 0)
  assert.match(messages.at(-1).text, /100 tokens/)
  await msg('work', 0)
  await msg('/new Second', 0)
  await msg('follow-up', 0)
  assert.equal(turns.length, 1)
  assert.match(messages.at(-1).text, /budget reached/i)
  await msg('/connect')
  await msg('/topic demo')
  await msg('/budget off')
  await msg('/ask still blocked')
  assert.equal(turns.length, 1)
  await msg('/budget off', 0)
  await msg('/ask allowed')
  assert.equal(turns.length, 2)
})

test('project picker resumes an existing chat but skips archived chats', async (t) => {
  const { msg, store, turns } = setup(t)
  await msg('/project demo', 0)
  await msg('first', 0)
  await msg('/project default', 0)
  await msg('/project demo', 0)
  await msg('again', 0)
  assert.equal(turns.at(-1).id, 'thread-1')
  assert.equal(store.read('p/1/0').list.length, 2)
  await msg('/archive', 0)
  await msg('/project demo', 0)
  assert.equal(store.read('p/1/0').active, 3)
})

test('a private session switch carries the selected project and only its notes into a new chat', async (t) => {
  const { msg, store, turns, repo } = setup(t)
  await msg('/project demo', 0)
  await msg('/remember Demo only', 0)
  await msg('/project default', 0)
  await msg('/remember Default only', 0)
  await msg('/use 1', 0)
  await msg('/new Follow up', 0)
  await msg('What is next?', 0)
  assert.equal(turns.at(-1).workspace, repo)
  assert.deepEqual(turns.at(-1).context.projectNotes, ['Demo only'])
  assert.equal(store.read('p/1/0').project, 'demo')
})
