import test from 'node:test'
import assert from 'node:assert/strict'
import { sessions } from '../src/storage/storage.js'
import { bridge } from '../src/app/bridge.js'
import { topicSessions } from '../src/telegram/topics.js'
import { telegram, callbackMessage } from '../src/telegram/telegram.js'
const tick = () => new Promise(resolve => setImmediate(resolve))
const room = 'owner/1/0'
const dm = { from: { id: 1 }, chat: { id: 1, type: 'private' } }
const topic = id => ({ from: { id: 1 }, chat: { id: -10, type: 'supergroup' }, is_topic_message: true, message_thread_id: id })
function setup(t, options = {}) {
  const store = sessions(':memory:')
  store.write(room, { active: 1, project: 'alpha', list: [
    { name: 'Alpha', workspace: '/projects/alpha', project: 'alpha', account: 'main', id: 'thread-a' },
    { name: 'Beta', workspace: '/projects/beta', project: 'beta', account: 'main', id: 'thread-b' },
  ] })
  const runs = [], replies = []
  const svc = { projects: { directory: name => '/projects/' + name }, namespace: () => 'owner', profile: () => 'owner', workspace: '/projects', available: () => true, home: () => '/test', model: 'test' }
  const handle = bridge({ owner: 1, group: -10, me: { id: 2, username: 'example' }, store, svc, mode: 'workspace-write',
    send: options.send || (async (message, text, keys) => replies.push({ message, text, keys })),
    run: turn => new Promise(resolve => runs.push({ turn, resolve })),
  })
  const msg = (text, message = dm) => handle({ ...message, text })
  t.after(async () => { handle.shutdown(); for (const run of runs) run.resolve('done'); await tick(); store.close() })
  return { store, handle, msg, runs, replies, svc }
}
test('topics continue existing threads and separate projects run concurrently on one login', async t => {
  const f = setup(t)
  await f.msg('/link 1', topic(11))
  await f.msg('/link 2', topic(22))
  void f.msg('alpha work', topic(11)); await tick()
  void f.msg('beta work', topic(22)); await tick()
  assert.equal(f.runs.length, 2)
  assert.deepEqual(f.runs.map(r => r.turn.id), ['thread-a', 'thread-b'])
  assert.equal(f.store.read(room).active, 1)
  f.runs[0].turn.save('thread-a-next')
  assert.equal(f.store.read(room).list[0].threads['codex:main'], 'thread-a-next')
  await f.msg('/use 2')
  await f.msg('/stop', topic(11)); await tick()
  assert.equal(f.runs[0].turn.signal.aborted, true)
  assert.equal(f.runs[1].turn.signal.aborted, false)
  assert.equal(f.store.read(room).active, 2)
})
test('topic and DM work on one session share a queue and preserve context', async t => {
  const f = setup(t)
  await f.msg('/link 1', topic(11))
  void f.msg('first'); await tick()
  await f.msg('/ask second', topic(11))
  assert.equal(f.runs.length, 1)
  f.runs[0].turn.save('updated')
  f.runs[0].resolve('first done'); await tick()
  assert.equal(f.runs.length, 2)
  assert.equal(f.runs[1].turn.id, 'updated')
  assert.equal(f.runs[1].turn.message.message_thread_id, 11)
})
test('topic selections persist without switching DM selection or default project', async t => {
  const f = setup(t)
  await f.msg('/link 1', topic(11))
  await f.msg('/use 2', topic(11))
  const restored = topicSessions(f.store, 'owner', 1)
  assert.equal(restored.target(topic(11)).n, 2)
  assert.equal(restored.scope(topic(11)).store.read(room).project, 'beta')
  assert.equal(f.store.read(room).active, 1)
  assert.equal(f.store.read(room).project, 'alpha')
  await f.msg('/new Topic work', topic(11))
  assert.equal(f.store.read(room).list.at(-1).project, 'beta')
  assert.equal(f.store.read(room).active, 1)
  assert.equal(restored.target(topic(11)).n, 3)
})
test('other senders cannot link sessions or use linked topic context', async t => {
  const f = setup(t)
  await f.msg('/link 1', { ...topic(11), from: { id: 9 } })
  assert.equal(topicSessions(f.store, 'owner', 1).target(topic(11)), undefined)
  await f.msg('/link 1', topic(11))
  await f.msg('do something', { ...topic(11), from: { id: 9 } })
  assert.equal(f.runs.length, 0)
  await f.msg('unlinked topic', topic(22))
  assert.equal(f.runs.length, 0)
})
test('deleted or replaced session bindings cannot open a different conversation', async t => {
  const f = setup(t)
  await f.msg('/link 1', topic(11))
  const state = f.store.read(room)
  state.list[0] = { name: 'Replacement', workspace: '/replacement' }
  f.store.write(room, state)
  assert.equal(topicSessions(f.store, 'owner', 1).target(topic(11)), undefined)
  await f.msg('old context', topic(11))
  assert.equal(f.runs.length, 0)
})
test('topic Stop leaves unrelated DM work alone', async t => {
  const f = setup(t)
  await f.msg('/link 1', topic(11))
  void f.msg('topic work', topic(11)); await tick()
  await f.msg('/use 2')
  void f.msg('DM work'); await tick()
  await f.msg('/stop', topic(11)); await tick()
  assert.equal(f.runs[0].turn.signal.aborted, true)
  assert.equal(f.runs[1].turn.signal.aborted, false)
})

test('linked topic provider buttons target its session with onboarding enabled and leave DM selection alone', async t => {
  const calls = []
  const ui = telegram(async (method, data) => {
    calls.push({ method, data })
    return { message_id: calls.length }
  })
  const f = setup(t, { send: ui.send })
  f.svc.onboarding = () => undefined
  f.svc.openModel = 'test/model'
  await f.msg('/link 1', topic(11))
  await f.msg('/use 2')
  await f.msg('/provider', topic(11))
  const sent = calls.at(-1).data
  assert.equal(sent.message_thread_id, 11)
  const button = sent.reply_markup.inline_keyboard.flat().find(b => b.text === 'OpenCode')
  const selected = f.store.read(room).list[0]
  assert.equal(button.callback_data, '/provider opencode~' + selected.uid.slice(0, 12))
  const callback = callbackMessage({ from: { id: 1 }, data: button.callback_data,
    message: { ...topic(11), from: { id: 2 }, message_id: 50 },
  }, 1, 2)
  await f.handle(callback)
  assert.equal(f.store.read(room).list[0].provider, 'opencode')
  assert.equal(f.store.read(room).active, 2)
  assert.notEqual(f.store.read(room).list[1].provider, 'opencode')
})
