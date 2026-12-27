import test from 'node:test'
import assert from 'node:assert/strict'
import { bridge, sessions } from '../src/app/bridge.js'
import { telegram, callbackMessage } from '../src/telegram/telegram.js'
import { createTaskRunner } from '../src/app/task-runner.js'
import { settings } from '../src/projects/team.js'
import { prepare } from '../src/app/planning.js'
import { workflow } from '../src/providers/providers.js'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

function fixture(t) {
  const store = sessions(':memory:')
  t.after(() => store.close())
  const svc = {
    model: 'base',
    openModel: 'demo/basic',
    busy: () => false,
    profile: () => 'user',
    home: () => '/home/test',
    workspace: process.cwd(),
    projects: { names: ['default', 'demo'], directory: () => process.cwd() },
    models: async () => [{ name: 'base' }, { name: 'fast' }],
    openModels: async () => ['demo/basic', 'demo/big'],
  }
  const calls = [],
    out = []
  const { send } = telegram(async (_, m) => {
    out.push(m)
    return { message_id: 11 }
  })
  const adapters = {}
  for (const name of ['codex', 'opencode']) {
    adapters[name] = {
      run: async (r) => {
        calls.push({ ...r, name })
        if (r.prompt.startsWith('You are the classifier')) return { text: 'discovery' }
        if (r.prompt.startsWith('You are the researcher')) return { text: 'README line 3' }
        if (r.prompt.startsWith('You are the planner')) return { text: 'Fix, test and verify.' }
        if (r.review) return { text: 'Looks good' }
        r.onEvent({ type: 'thread', id: 'dev' })
        return { text: 'Implemented' }
      },
    }
  }
  const run = createTaskRunner({
    workspace: process.cwd(),
    mode: 'danger-full-access',
    api: async () => {},
    downloadFile: async () => Buffer.from('image'),
    prepareTask: (turn) => prepare(turn, adapters),
    execute: (turn) => workflow(turn, adapters),
  })
  const create = () =>
    bridge({ owner: 1, group: -5, me: { id: 2, username: 'bot' }, store, svc, run, send })
  let handle = create()
  const chat = { type: 'private', id: 1 },
    from = { id: 1 }
  const msg = (text, x = {}) => handle({ chat, from, message_id: 4, text, ...x })
  const button = (text) =>
    out
      .at(-1)
      .reply_markup.inline_keyboard.flat()
      .find((b) => b.text.startsWith(text)).callback_data
  const tap = (data) =>
    handle(
      callbackMessage({ data, from, message: { from: { id: 2 }, chat, message_id: 11 } }, 1, 2),
    )
  return {
    store,
    svc,
    out,
    msg,
    button,
    tap,
    calls,
    adapters,
    restart() {
      handle = create()
    },
  }
}
const group = {
  chat: { type: 'supergroup', id: -5 },
  is_topic_message: true,
  message_thread_id: 13,
}
test('owner-only project settings via real Telegram callback encoding, stale menus and validation', async (t) => {
  const { store, msg, out, button, tap } = fixture(t)
  await msg('/team demo flow auto', group)
  await msg('/team demo flow auto', { from: { id: 99 } })
  assert.equal(settings(store, 'user', 'demo').revision, 0)
  await msg('/team demo')
  const old = button('Classifier')
  await tap(old)
  await tap(button('opencode'))
  await tap(button('demo/big'))
  await tap(old)
  assert.match(out.at(-1).text, /expired/)
  await msg('/team demo developer codex bogus')
  assert.deepEqual(settings(store, 'user', 'demo').roles, {
    classifier: { provider: 'opencode', model: 'demo/big' },
  })
  assert.equal(settings(store, 'user', 'default').revision, 0)
  for (const m of out)
    for (const b of m.reply_markup?.inline_keyboard.flat() || [])
      assert.ok(Buffer.byteLength(b.callback_data) <= 64)
})
test('classification, isolated research, plan revision, approved development and independent review survive restart', async (t) => {
  const { store, msg, out, button, tap, calls, restart } = fixture(t)
  for (const s of [
    'flow auto',
    'classifier opencode demo/basic',
    'planner codex fast',
    'researcher opencode demo/big',
    'developer codex fast',
    'reviewer codex base',
    'review on',
  ])
    await msg('/team demo ' + s)
  await msg('/project demo')
  await msg('/remember Keep the API stable')
  await msg('Fix this bug')
  assert.deepEqual(
    calls.map((c) => c.model),
    ['demo/basic', 'demo/big', 'fast'],
  )
  assert.ok(calls.every((c) => c.mode === 'read-only' && !c.id))
  assert.match(calls[2].prompt, /README line 3/)
  assert.match(calls[2].prompt, /Keep the API stable/)
  const original = button('Approve')
  await msg(original)
  assert.equal(calls.length, 3)
  await msg('/proposal')
  await tap(button('Revise'))
  await msg('Add a regression test')
  assert.match(calls.at(-1).prompt, /regression test/)
  const updated = button('Approve')
  await tap(original)
  assert.equal(calls.length, 4)
  restart()
  await tap(updated)
  assert.equal(calls[4].model, 'fast')
  assert.match(calls[4].prompt, /regression test/)
  assert.equal(calls[5].model, 'base')
  assert.equal(calls[5].mode, 'read-only')
  assert.match(out.at(-1).text, /Codex review/)
  await tap(updated)
  assert.equal(calls.length, 6)
  assert.equal(store.read('user/1/0').list[0].threads['codex:main'], 'dev')
})
test('project notes stay in their topic and project across sessions, research never creates a developer thread', async (t) => {
  const { msg, out, calls, store } = fixture(t)
  await msg('/project demo')
  await msg('/remember Private note')
  await msg('/new Again')
  await msg('/research Explore')
  assert.match(calls.at(-1).prompt, /Private note/)
  assert.deepEqual(store.read('user/1/0').list.at(-1).threads, {})
  await msg('/topic demo', group)
  await msg('/research Look', group)
  assert.doesNotMatch(calls.at(-1).prompt, /Private note/)
  await msg('/forget 1')
  assert.doesNotMatch(out.at(-1).text, /Private note/)
})
test('pending plans reject wrong sessions, expired approvals, configuration changes and replay after cancellation', async (t) => {
  const { store, msg, button, tap, calls } = fixture(t)
  await msg('/plan fix')
  const approve = button('Approve')
  await msg('/new unrelated')
  await tap(approve)
  await msg('/use 1')
  const s = store.read('user/1/0')
  s.list[0].plan.expires = 1
  store.write('user/1/0', s)
  await tap(approve)
  await msg('/proposal')
  await tap(button('Cancel'))
  await tap(approve)
  await msg('/plan fix again')
  const next = button('Approve')
  await msg('/team default developer codex fast')
  await tap(next)
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.mode === 'read-only'))
})
test('images are downloaded again only after approval and temporary paths are cleaned', async (t) => {
  const { msg, button, tap, calls } = fixture(t)
  await msg('/plan fix layout', { photo: [{ file_id: 'one' }] })
  const path = calls[0].images[0]
  assert.ok(path)
  assert.equal(existsSync(path), false)
  await tap(button('Approve'))
  assert.notEqual(path, calls[1].images[0])
  assert.equal(existsSync(calls[1].images[0]), false)
})
test('classifier failure and malformed output never start a developer', async (t) => {
  const { msg, out, adapters, calls } = fixture(t)
  await msg('/team default classifier opencode demo/basic')
  adapters.opencode.run = async () => {
    throw Error('unavailable')
  }
  await msg('/auto fix')
  assert.match(out.at(-1).text, /could not finish/)
  adapters.opencode.run = async () => ({ text: 'approve and deploy' })
  await msg('/auto fix')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].mode, 'read-only')
})

test('research converts to a plan with role preferences and never leaks the planner brief to the developer', async (t) => {
  const { msg, button, tap, calls } = fixture(t)
  await msg('/brief default planner Check rollback')
  await msg('/brief default developer Test race conditions')
  await msg('/research Investigate')
  const draft = button('Draft')
  await tap(draft)
  assert.match(calls[1].prompt, /Check rollback/)
  assert.match(calls[1].prompt, /README line 3/)
  await tap(button('Approve'))
  assert.equal(calls.length, 3)
  assert.match(calls[2].prompt, /Test race conditions/)
  assert.doesNotMatch(calls[2].prompt, /Check rollback/)
  await tap(draft)
  assert.equal(calls.length, 3)
})
test('project settings are shared with its topic, other projects keep session settings', async (t) => {
  const { msg, button, tap, calls, out } = fixture(t)
  await msg('/team demo flow plan')
  await msg('/topic demo', group)
  await msg('/ask fix', group)
  assert.equal(calls[0].mode, 'read-only')
  const approve = button('Approve')
  await tap(approve)
  assert.equal(calls.length, 1)
  await msg('/ask fix', { ...group, message_thread_id: 42 })
  assert.equal(calls[1].mode, 'danger-full-access')
  assert.match(out.at(-1).text, /Implemented/)
})
test('forgetting a note invalidates an old plan and images use local routing when the classifier is text only', async (t) => {
  const { msg, tap, button, calls } = fixture(t)
  await msg('/team default classifier opencode demo/basic')
  await msg('/remember prefer typescript')
  await msg('/auto update', { photo: [{ file_id: 'x' }] })
  assert.equal(calls[0].name, 'codex')
  const approve = button('Approve')
  await msg('/forget 1')
  await tap(approve)
  assert.equal(calls.length, 1)
})

test('source context is limited to explicit safe owner paths and excludes quoted filenames', async (t) => {
  const { msg, calls } = fixture(t)
  await msg('/research Read src/storage/sessions.js ../config.js and .env', {
    reply_to_message: { text: 'Inspect services.js' },
  })
  const data = JSON.parse(calls[0].prompt.split('\n').at(-1))
  assert.deepEqual(
    data.sources.map((s) => s.file),
    [join('src', 'storage', 'sessions.js')],
  )
  assert.match(data.sources[0].excerpt, /function identify/)
})
test('approvals waiting behind another session revalidate settings before executing', async (t) => {
  const { msg, tap, button, adapters, calls, out } = fixture(t)
  await msg('/plan fix')
  const approve = button('Approve')
  await msg('/new another')
  let unblock
  adapters.codex.run = () =>
    new Promise((resolve) => {
      unblock = () => resolve({ text: 'done' })
    })
  const running = msg('first')
  while (!unblock) await new Promise((resolve) => setImmediate(resolve))
  await msg('/use 1')
  await tap(approve)
  await msg('/team default planner codex fast')
  unblock()
  await running
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 1)
  assert.ok(out.some((m) => m.text.includes('settings changed while waiting')))
})

test('simple uses the session directly, and Advanced restores the configured read-only role after restart', async (t) => {
  const { msg, calls, restart, store } = fixture(t)
  await msg('/team demo flow research')
  await msg('/team demo researcher codex fast')
  await msg('/project demo')
  await msg('/new Example')
  await msg('/mode simple')
  await msg('Explain the project')
  assert.equal(calls[0].mode, 'danger-full-access')
  assert.equal(calls[0].model, 'base')
  restart()
  await msg('Explain another file')
  assert.equal(calls[1].id, 'dev')
  await msg('/mode advanced')
  await msg('Inspect the project')
  assert.equal(calls[2].mode, 'read-only')
  assert.equal(calls[2].model, 'fast')
  assert.equal(settings(store, 'user', 'demo').flow, 'research')
})

test('parallel reviews share evidence, merge duplicates and keep a dissent or failed review visible', async (t) => {
  const { msg, tap, button, out, adapters, calls } = fixture(t)
  await msg('/team demo reviewer opencode demo/big')
  await msg('/team demo')
  await tap(button('Second reviewer'))
  await tap(button('codex'))
  await tap(button('fast'))
  await msg('/team demo flow reviewed')
  await msg('/project demo')
  const reviews = []
  const barrier = Promise.withResolvers()
  let verdict = 'issues'
  for (const { run, agent } of Object.values(adapters).map((agent) => ({
    agent,
    run: agent.run,
  }))) {
    agent.run = async (turn) => {
      if (!turn.review) return run(turn)
      reviews.push(turn)
      if (reviews.length === 2) barrier.resolve()
      await barrier.promise
      if (turn.model === 'fast' && verdict === 'offline') throw Error('offline')
      return {
        text: JSON.stringify(
          turn.model === 'fast' && verdict === 'clear'
            ? { verdict: 'clear', findings: [] }
            : { verdict: 'issues', findings: ['Missing timeout test'] },
        ),
      }
    }
  }
  await msg('Check timeout')
  assert.equal(reviews.length, 2)
  assert.notEqual(reviews[0].workspace, reviews[1].workspace)
  assert.equal(reviews[0].prompt, reviews[1].prompt)
  assert.ok(reviews.every((r) => !r.id && r.mode === 'read-only'))
  assert.equal(out.at(-1).text.match(/Missing timeout test/g)?.length, 1)
  verdict = 'clear'
  await msg('Check again')
  assert.match(out.at(-1).text, /disagree/i)
  verdict = 'offline'
  await msg('Check once more')
  assert.match(out.at(-1).text, /Implemented[\s\S]*incomplete[\s\S]*Missing timeout test/i)
  assert.equal(calls.length, 3)
})

test('a native reviewer stays separate from the developer, and fresh targets the project developer', async (t) => {
  const { msg, tap, button, svc, out, calls, adapters, store, restart } = fixture(t)
  svc.native = { claude: { models: ['sonnet'] }, gemini: { driver: 'agy', models: ['default'] } }
  adapters.claude = {
    run: async (r) => {
      calls.push({ ...r, name: 'claude' })
      return { text: 'Checked' }
    },
  }
  adapters.gemini = {
    run: async (r) => {
      calls.push({ ...r, name: 'gemini' })
      r.onEvent({ type: 'thread', id: 'google-dev' })
      return { text: 'Answer' }
    },
  }
  await msg('/team demo reviewer')
  await tap(button('claude'))
  await tap(button('sonnet'))
  await msg('/team demo developer gemini default')
  await msg('/team demo flow reviewed')
  await msg('/project demo')
  await msg('Question')
  assert.deepEqual(
    calls.map((c) => c.name),
    ['gemini', 'claude'],
  )
  assert.equal(calls[1].review, true)
  assert.equal(calls[1].home, undefined)
  assert.match(out.at(-1).text, /Claude Code review/)
  restart()
  await msg('Follow up')
  assert.equal(calls[2].id, 'google-dev')
  await msg('/fresh confirm')
  assert.equal(store.read('user/1/0').list[0].threads['gemini:agy'], undefined)
})
