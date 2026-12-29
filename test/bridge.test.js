import test from 'node:test'
import assert from 'node:assert/strict'
import { bridge, sessions } from '../src/app/bridge.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(options = {}) {
  const sends = [],
    turns = [],
    keys = []
  const handle = bridge({
    owner: 1,
    group: -10,
    me: { id: 5, username: 'BridgeBot' },
    store: sessions(':memory:'),
    send: (_, s, k) => {
      sends.push(s)
      keys.push(k)
    },
    run: async (t) => {
      turns.push(t)
      t.save(t.id || 'id' + turns.length)
      return 'ok'
    },
    ...options,
  })
  return {
    sends,
    turns,
    keys,
    msg: (text, extra = {}) =>
      handle({ text, from: { id: 1 }, chat: { id: -10, type: 'group' }, ...extra }),
  }
}
test('reject other senders, groups, anonymous posts, untargeted text and other bots', async () => {
  const { msg, sends, turns } = fixture()
  await msg('/new', { from: { id: 2 } })
  await msg('@BridgeBot hey', { sender_chat: { id: -10 } })
  await msg('/ask hi', { chat: { id: -11, type: 'group' } })
  await msg('hi')
  await msg('/ask@OtherBot hi')
  assert.deepEqual([sends, turns], [[], []])
})
test('resume after restart, isolate topics and DMs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-test-'))
  const file = join(dir, 'db')
  let store = sessions(file)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true })
  })
  const first = fixture({ store })
  await first.msg('/ask@bridgebot hello')
  await first.msg('/new second')
  await first.msg('/ask follow up')
  store.close()
  store = sessions(file)
  const { msg, sends, turns } = fixture({ store })
  await msg('/sessions')
  assert.match(sends[0], /Active +\*\*second/)
  await msg('/use 1')
  await msg('@BridgeBot hey')
  await msg('/ask other', { is_topic_message: true, message_thread_id: 6 })
  await msg('hello', { chat: { type: 'private', id: 1 } })
  assert.deepEqual(
    turns.map((t) => t.id),
    ['id1', undefined, undefined],
  )
})
test('include selected quote, largest photo and caption, no passive history by default', async () => {
  const { msg, turns } = fixture()
  await msg('ignore', { from: { id: 2 } })
  await msg(undefined, {
    caption: '@bridgebot read',
    photo: [{ file_id: 'tiny' }, { file_id: 'big' }],
    quote: { text: 'part' },
    reply_to_message: { text: 'whole part', photo: [{ file_id: 'quoted' }] },
  })
  const [turn] = turns
  assert.equal(turn.request, 'read')
  assert.deepEqual(turn.context, { reply: '', selection: 'part', desktop: undefined })
  assert.deepEqual(
    turn.files.map(([f]) => f.file_id),
    ['big'],
  )
})
test('only the owner can bind one group and reply without a mention', async () => {
  const { msg, turns, sends } = fixture({ group: 0 })
  await msg('/connect', { from: { id: 2 } })
  await msg('/ask ignored')
  assert.equal(sends.length, 0)
  await msg('/connect@BridgeBot')
  await msg('/connect', { chat: { type: 'group', id: -12 } })
  await msg('/ask ignored', { chat: { type: 'group', id: -12 } })
  await msg('hello', { reply_to_message: { from: { id: 5 } } })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].request, 'hello')
})
test('busy session can be cancelled only by the owner', async () => {
  const { msg, sends } = fixture({
    run: ({ signal }) => new Promise((resolve) => (signal.onabort = () => resolve('discard'))),
  })
  const pending = msg('/ask hello')
  await msg('/use 2')
  await msg('/cancel', { from: { id: 2 } })
  await msg('/cancel')
  await pending
  assert.equal(sends.length, 3)
  assert.match(sends[2], /Stopped/)
  assert.match(sends[0], /Choose an existing session number/)
  assert.match(sends[1], /Stop/)
})
test('sessions switch during work without losing selection, threads or other queued work', async () => {
  const store = sessions(':memory:')
  const running = []
  const { msg, sends, keys } = fixture({
    store,
    run: (turn) =>
      new Promise((resolve) => {
        running.push({ turn, resolve })
        turn.signal.addEventListener('abort', () => resolve('stopped'), { once: true })
      }),
  })
  await msg('/new Alpha')
  const first = msg('/ask A')
  await msg('/new Beta')
  await msg('/ask B')
  await msg('/status')
  assert.match(sends.at(-1), /Queued$/)
  await msg('/sessions')
  assert.ok(
    keys
      .at(-1)
      .flat()
      .some((k) => /Alpha · Running/.test(k.text)),
  )
  assert.ok(
    keys
      .at(-1)
      .flat()
      .some((k) => /Beta · Queued/.test(k.text)),
  )
  await msg('/stop')
  assert.equal(running[0].turn.signal.aborted, false)
  await msg('/ask B') // Stop also cleared Beta's waiting request.
  await msg('/delete 1')
  assert.match(sends.at(-1), /Busy/)
  running[0].turn.save('thread-alpha')
  running[0].resolve('A done')
  await first
  assert.equal(running.length, 2)
  assert.equal(store.read('test/-10/0').active, 2)
  assert.equal(store.read('test/-10/0').list.length, 2)
  running[1].turn.save('thread-beta')
  await msg('/use 1')
  await msg('/ask A again')
  await msg('/queue clear')
  assert.equal(store.read('jobs').queue.length, 1)
  assert.equal(store.read('jobs').queue[0].n, 2)
  await msg('/use 2')
  await msg('/stop')
  await new Promise((resolve) => setImmediate(resolve))
  const state = store.read('test/-10/0')
  assert.equal(state.active, 2)
  assert.equal(state.list[0].id, 'thread-alpha')
  assert.equal(state.list[1].id, 'thread-beta')
  store.close()
})

test('completion cannot overwrite another session settings or pinned workspace', async () => {
  const store = sessions(':memory:')
  let finish, turn
  const svc = {
    profile: () => 'test', home: () => 'isolated-home', workspace: 'C:/project-a',
    busy: () => false,
    model: 'default', models: async () => [{ name: 'other', efforts: ['high'] }],
  }
  const { msg } = fixture({
    store,
    svc,
    run: (t) => {
      turn = t
      return new Promise((resolve) => {
        finish = resolve
      })
    },
  })
  await msg('/new Alpha')
  svc.workspace = 'C:/project-b'
  const first = msg('/ask A')
  assert.equal(turn.workspace, 'C:/project-a')
  await msg('/new Beta')
  await msg('/model other')
  await msg('/effort high')
  turn.save('alpha-thread')
  finish('done')
  await first
  const state = store.read('test/-10/0')
  assert.equal(state.active, 2)
  assert.equal(state.list[1].workspace, 'C:/project-b')
  assert.equal(state.list[1].model, 'other')
  assert.equal(state.list[1].effort, 'high')
  assert.equal(state.list[0].id, 'alpha-thread')
  store.close()
})

test('restart preserves session metadata and resumes only waiting work', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-multi-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'sessions.sqlite')
  let store = sessions(path)
  const room = 'test/1/0'
  store.write(room, { active: 2, list: [
    { name: 'Alpha', id: 'thread-a', workspace: 'C:/a' },
    { name: 'Beta', id: 'thread-b', workspace: 'C:/b', account: 'main', model: 'chosen', effort: 'high' },
  ] })
  const state = store.read(room)
  store.log(room, 1, 'alpha history')
  store.write('jobs', { queue: state.list.map((s, i) => ({
    room, n: i + 1, uid: s.uid, key: 'codex:main', profile: 'test',
    direct: true, message: { chat: { id: 1, type: 'private' } },
    request: s.name, files: [], context: {}, started: i === 0,
  })) })
  store.close()
  store = sessions(path)
  const f = fixture({ store })
  await f.msg('/queue resume', { chat: { id: 1, type: 'private' } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.turns.length, 1)
  assert.equal(f.turns[0].id, 'thread-b')
  assert.equal(f.turns[0].workspace, 'C:/b')
  assert.equal(f.turns[0].model, 'chosen')
  assert.equal(f.turns[0].effort, 'high')
  assert.equal(store.read(room).active, 2)
  assert.deepEqual(
    store.read(room).list.map((s) => s.uid),
    state.list.map((s) => s.uid),
  )
  assert.ok(store.search(room, 'alpha history').has(1))
  assert.equal(store.read('jobs').queue.length, 1)
  assert.equal(store.read('jobs').queue[0].held, true)
  store.close()
})

test('async settings save preserves another session finishing in the meantime', async () => {
  const store = sessions(':memory:')
  let finish, releaseModels, runningTurn
  const svc = {
    profile: () => 'test',
    home: () => 'isolated',
    busy: () => false,
    models: () =>
      new Promise((resolve) => {
        releaseModels = resolve
      }),
  }
  const f = fixture({
    store,
    svc,
    run: (turn) => {
      runningTurn = turn
      return new Promise((resolve) => {
        finish = resolve
      })
    },
  })
  await f.msg('/new Alpha')
  const work = f.msg('/ask A')
  await f.msg('/new Beta')
  const settings = f.msg('/model chosen')
  runningTurn.save('thread-a')
  finish('retained answer')
  await work
  releaseModels([{ name: 'chosen', efforts: [] }])
  await settings
  const state = store.read('test/-10/0')
  assert.equal(state.list[0].id, 'thread-a')
  assert.equal(state.list[0].handoff.answer, 'retained answer')
  assert.equal(state.list[1].model, 'chosen')
  store.close()
})

test('disconnect suppresses pending group output and blocks new turns after restart', async () => {
  const store = sessions(':memory:')
  const { msg, sends } = fixture({
    store,
    group: 0,
    run: ({ signal }) => new Promise((resolve) => (signal.onabort = () => resolve('private'))),
  })
  await msg('/connect')
  const pending = msg('/ask hello')
  await msg('/disconnect', { chat: { id: 1, type: 'private' } })
  await pending
  assert.equal(sends.length, 2)
  const next = fixture({ store, group: 0 })
  await next.msg('/ask hello')
  assert.equal(next.turns.length, 0)
})

import { callbackMessage, telegram } from '../src/telegram/telegram.js'
import { alerts, limits } from '../src/accounts/services.js'
const dm = { chat: { type: 'private', id: 1 } }
test('full replies include quoted media, filenames do not define paths, reject executable', async () => {
  const { msg, turns, sends } = fixture()
  await msg('/ask check', {
    reply_to_message: { caption: 'data', document: { file_name: '../a.csv', file_id: 'q' } },
  })
  assert.equal(turns[0].context.reply, 'data')
  assert.equal(turns[0].files[0][1], 'csv')
  await msg('/ask check', { document: { file_name: 'x.exe' } })
  assert.match(sends.at(-1), /DOCX/)
  assert.equal(turns.length, 1)
})
test('rename, search message history, archive, restore and confirmed deletion keep stable numbers', async () => {
  const { msg, sends, keys } = fixture()
  await msg('/new Test')
  await msg('/ask needle')
  await msg('/rename Alpha')
  await msg('/archive')
  await msg('/new Beta')
  await msg('/search NEEDLE')
  assert.match(keys.at(-1)[0][0].text, /Restore +1 +Alpha/)
  await msg(keys.at(-1)[0][0].callback_data)
  await msg('/delete')
  const confirm = keys.at(-1)[0][0].callback_data
  await msg('/confirm invalid')
  await msg('/sessions')
  assert.match(sends.at(-1), /Alpha/)
  await msg(confirm)
  await msg('/sessions')
  assert.equal(keys.at(-1)[0][0].callback_data, '/use 2')
  await msg('/new Gamma')
  assert.match(sends.at(-1), /Gamma/)
})
test('model and effort validated per session, compaction uses correct thread', async () => {
  const svc = {
    busy: () => false,
    home: () => '/bot',
    profile: () => 'a',
    model: 'm',
    models: async () => [{ name: 'x', efforts: ['high'] }],
  }
  const { msg, turns, keys } = fixture({ svc })
  await msg('/new Model')
  await msg('/model')
  await msg(keys.at(-1)[0][0].callback_data)
  await msg('/effort invalid')
  await msg(keys.at(-1).flat().find(k => k.callback_data === '/effort high').callback_data)
  await msg('/ask one')
  await msg('/compact')
  assert.equal(turns[1].compact, true)
  assert.equal(turns[1].id, 'id1')
  assert.equal(turns[1].effort, 'high')
  assert.equal(turns[1].model, 'x')
  assert.equal(turns[1].home, '/bot')
  await msg('/new Other')
  await msg('/ask two')
  assert.equal(turns[2].model, 'm')
})
test('only DM can log in or import the one desktop snapshot, accounts have separate history', async () => {
  let account = 'a',
    logins = 0
  const svc = {
    busy: () => false,
    home: () => '/bot',
    profile: () => account,
    snapshot: async () => ['only'],
    switchAccount: async () => {
      logins++
    },
  }
  const { msg, turns, sends } = fixture({ svc })
  await msg('/login')
  await msg('/desktop')
  assert.equal(logins, 0)
  await msg('/login', dm)
  assert.equal(logins, 1)
  await msg('/desktop', dm)
  await msg('hi', dm)
  assert.deepEqual(turns[0].context.desktop, ['only'])
  await msg('again', dm)
  assert.equal(turns[1].context.desktop, undefined)
  account = 'b'
  await msg('/sessions', dm)
  assert.match(sends.at(-1), /No matching/)
  account = undefined
  await msg('never', dm)
  assert.equal(turns.length, 2)
})
test('FIFO uses latest thread id and never runs concurrent jobs', async () => {
  let release
  const calls = []
  const { msg, sends } = fixture({
    run: async (t) => {
      calls.push(t)
      if (calls.length === 1) await new Promise((r) => (release = r))
      t.save('abc')
      return 'ok'
    },
  })
  const first = msg('/ask a')
  await msg('/ask b')
  await msg('/queue')
  assert.equal(calls.length, 1)
  assert.match(sends.at(-1), /b/)
  release()
  await first
  assert.equal(calls[1].id, 'abc')
})
test('restart holds an interrupted task and its following requests until Resume', async () => {
  const store = sessions(':memory:')
  const room = 'test/1/0'
  store.write(room, { active: 1, list: [{ name: 'one' }] })
  const job = { room, n: 1, direct: true, profile: 'test', message: dm, request: 'next' }
  store.write('jobs', { queue: [{ ...job, started: true }, job] })
  const { msg, turns } = fixture({ store })
  await msg('hello', dm)
  assert.equal(turns.length, 0)
  await msg('/queue resume', dm)
  assert.equal(turns.length, 0)
  const token = store.read('jobs').queue.find(j => j.resumeToken).resumeToken
  await msg('/resume ' + token, dm)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(turns.length, 3)
  assert.ok(turns[0].continuing)
  assert.equal(turns[1].request, 'next')
  assert.equal(turns[2].request, 'hello')
})
test('Codex threshold alerts deduplicate, reset and ignore unrelated buckets', async () => {
  const sent = [],
    state = {}
  for (const [usedPercent, resetsAt] of [
    [19, 100],
    [20, 100],
    [21, 100],
    [40, 100],
    [60, 100],
    [80, 100],
    [97, 100],
    [0, 200],
    [20, 200],
  ]) {
    const rows = limits({
      rateLimitsByLimitId: {
        codex: { primary: { usedPercent, resetsAt, windowDurationMins: 300 } },
        other: { primary: { usedPercent: 100 } },
      },
    })
    await alerts(rows, state, (s) => sent.push(s))
  }
  assert.equal(sent.length, 5)
  assert.match(sent[0], /5h · 80% left .*UTC/)
  assert.match(sent[1], /60% left/)
  assert.match(sent[2], /40% left/)
  assert.match(sent[3], /20% left/)
  assert.match(sent[4], /80% left/)
})
test('callback identity and command restrictions', () => {
  const q = {
    from: { id: 1 },
    message: { from: { id: 5 }, chat: { id: -10 }, message_id: 8 },
    data: '/use 2',
  }
  assert.equal(callbackMessage(q, 1, 5).text, '/use 2')
  assert.equal(callbackMessage(q, 2, 5), undefined)
  assert.equal(callbackMessage(q, 1, 6), undefined)
  assert.equal(callbackMessage({ ...q, data: '/ask hi' }, 1, 5), undefined)
})
test('progress edits one message and preserves topic', async () => {
  const calls = []
  const { progress } = telegram(async (method, data) => {
    calls.push({ method, data })
    return { message_id: 7 }
  })
  const display = progress({ chat: { id: -10 }, is_topic_message: true, message_thread_id: 33 }, 1)
  display.update('file_change')
  await display.finish('done')
  assert.deepEqual(
    calls.map((c) => c.method),
    ['sendMessage', 'editMessageText'],
  )
  assert.equal(calls[0].data.message_thread_id, 33)
  assert.equal(calls[1].data.message_id, 7)
})

import { exportFile } from '../src/telegram/attachments.js'
import { linkSync, symlinkSync, writeFileSync } from 'node:fs'
test('private outbox rejects traversal, linked files, unsupported types and groups', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'outbox-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const path = join(dir, 'report.txt')
  writeFileSync(path, 'ok')
  assert.equal(await (await exportFile(dir, 'report.txt')).text(), 'ok')
  await assert.rejects(exportFile(dir, '../report.txt'))
  await assert.rejects(exportFile(dir, '.env'))
  const linked = join(dir, 'alias')
  symlinkSync(dir, linked, 'junction')
  await assert.rejects(exportFile(linked, 'report.txt'))
  if (process.platform === 'win32')
    assert.equal(await (await exportFile(dir.toUpperCase(), 'report.txt')).text(), 'ok')
  linkSync(path, join(dir, 'copy.txt'))
  await assert.rejects(exportFile(dir, 'copy.txt'))
  const files = []
  const { msg } = fixture({ download: (name) => files.push(name) })
  await msg('/download report.txt')
  assert.equal(files.length, 0)
  await msg('/download report.txt', dm)
  assert.deepEqual(files, ['report.txt'])
})
test('clear pending requests without losing the running job', async () => {
  let release
  const store = sessions(':memory:')
  const { msg } = fixture({ store, run: () => new Promise((r) => (release = r)) })
  const first = msg('/ask first')
  await msg('/ask second')
  await msg('/queue clear')
  assert.equal(store.read('jobs').queue.length, 1)
  release('ok')
  await first
  assert.equal(store.read('jobs').queue.length, 0)
})
test('usage alert failure can be retried, repeated threshold does not spam', async () => {
  const state = {}
  const rows = limits({
    rateLimits: { secondary: { usedPercent: 97, windowDurationMins: 10080, resetsAt: 500 } },
  })
  await assert.rejects(
    alerts(rows, state, async () => {
      throw Error('offline')
    }),
  )
  const sent = []
  for (let i = 0; i < 2; i++) await alerts(rows, state, (s) => sent.push(s))
  assert.equal(sent.length, 1)
  assert.match(sent[0], /7d/)
})

import { services } from '../src/accounts/services.js'
import { runAgent } from '../src/providers/agent.js'
import { compact } from '../src/providers/codex.js'
import { mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
test('real Codex subprocess uses empty isolated home, never the PC login', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bridge-codex-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }))
  const svc = services({ workspace: process.cwd(), root })
  mkdirSync(svc.home())
  assert.equal(await svc.refresh(), false)
  assert.match(await svc.check(), /Sign in/)
  await assert.rejects(runAgent({}), /Missing bot home/)
  assert.throws(() => compact({ id: 'missing' }), /Missing bot home/)
})

test('only the owner in DM can select a host browser or device code login', async () => {
  const methods = []
  const { msg } = fixture({
    svc: { switchAccount: (login, reply, method) => methods.push(method) },
  })
  await msg('/login browser')
  await msg('/login browser', { ...dm, from: { id: 2 } })
  await msg('/login unknown', dm)
  await msg('/login browser', dm)
  await msg('/login device', dm)
  await msg('/login', dm)
  assert.deepEqual(methods, ['browser', 'device', process.platform === 'win32' ? 'browser' : 'device'])
})

test('browser login requires isolated storage and propagates failed sign-ins', async () => {
  const { browserLogin } = await import('../src/providers/codex.js')
  const { EventEmitter } = await import('node:events')
  const start = (code) => (args, cwd, home) => {
    assert.deepEqual(args, ['login'])
    assert.equal(home, 'bot-home')
    const child = new EventEmitter()
    child.stdout = { resume() {} }
    child.stdin = {
      end() {
        queueMicrotask(() => child.emit('close', code))
      },
    }
    return child
  }
  await assert.rejects(browserLogin('.', undefined, start(0)), /Missing bot home/)
  await assert.rejects(browserLogin('.', 'bot-home', start(1)), /failed/)
  await browserLogin('.', 'bot-home', start(0))
})

test('plain messages steer a running turn with the original request and saved thread', async () => {
  const running = []
  const f = fixture({
    run: (turn) =>
      new Promise((resolve) => {
        running.push({ turn, resolve })
        turn.save('thread-steer')
      }),
  })
  const first = f.msg('Build the project', dm)
  await f.msg('Use a compact layout', dm)
  await first
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(running.length, 2)
  assert.equal(running[0].turn.signal.aborted, true)
  assert.equal(running[1].turn.id, 'thread-steer')
  assert.match(running[1].turn.request, /Build the project/)
  assert.match(running[1].turn.request, /Use a compact layout/)
  await f.msg('/stop', dm)
})

test('logout bypasses busy services and cancels uncooperative account work', async () => {
  let busy = false,
    turn,
    loggedOut
  const f = fixture({
    svc: {
      profile: () => 'owner',
      busy: () => busy,
      home: () => '/test',
      logout: async (name) => {
        loggedOut = name
      },
    },
    run: (t) => {
      turn = t
      return new Promise(() => {})
    },
  })
  const first = f.msg('/ask work', dm)
  busy = true
  await f.msg('/logout main', dm)
  assert.equal(loggedOut, 'main')
  assert.equal(turn.signal.aborted, true)
  await first
})

test('emergency stop remains available during account changes and rejects other senders', async () => {
  let busy = false,
    turn
  const f = fixture({
    svc: { profile: () => 'owner', busy: () => busy, home: () => '/test' },
    run: (t) => {
      turn = t
      return new Promise(() => {})
    },
  })
  const first = f.msg('/ask work', dm)
  busy = true
  await f.msg('/stopall', { ...dm, from: { id: 2 } })
  assert.equal(turn.signal.aborted, false)
  await f.msg('/stopall', dm)
  assert.equal(turn.signal.aborted, true)
  await first
})

test('reasoning is editable during a turn and resumes only that conversation', async () => {
  const running = []
  const store = sessions(':memory:')
  const f = fixture({store, svc:{profile:()=> 'test', home:()=>'/test', model:'base',
    models:async()=>[{name:'base',efforts:['low','high']}]},
    run:turn=>new Promise(resolve=>{running.push({turn,resolve});turn.save('same-thread')})})
  const first = f.msg('/ask implement the feature', dm)
  await f.msg('/effort', dm)
  assert.equal(running[0].turn.signal.aborted, false)
  assert.match(f.sends.at(-1), /Reasoning effort/)
  await f.msg('/effort high', dm)
  await first
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(running.length, 2)
  assert.equal(running[0].turn.signal.aborted, true)
  assert.equal(running[1].turn.effort, 'high')
  assert.equal(running[1].turn.request, 'implement the feature')
  assert.equal(running[1].turn.id, 'same-thread')
  await f.msg('/pause', dm)
  await new Promise(resolve=>setImmediate(resolve))
  await f.msg('/effort low', dm)
  assert.equal(running.length, 2)
  await f.msg('/resume', dm)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(running.length, 3)
  assert.equal(running[2].turn.effort, 'low')
  await f.msg('/stop', dm)
  await new Promise(resolve=>setImmediate(resolve))
  store.close()
})

test('changing account during work preserves the task and starts the new account thread', async () => {
  const running = []
  const svc = {profile:()=> 'test', home:()=>'/test', model:'base', available:()=>true,
    select:()=>({profile:()=> 'test',home:()=>'/test',model:'base'})}
  const f = fixture({svc,run:turn=>new Promise(resolve=>running.push({turn,resolve}))})
  const first = f.msg('/ask continue the project', dm)
  await f.msg('/account second', dm)
  await first
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(running.length, 2)
  assert.equal(running[0].turn.signal.aborted, true)
  assert.equal(running[1].turn.account, 'second')
  assert.equal(running[1].turn.request, 'continue the project')
  await f.msg('/stop', dm)
})
