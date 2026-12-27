import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sessions, bridge } from '../src/app/bridge.js'
import { accounts } from '../src/accounts/accounts.js'
import { workflow, executable } from '../src/providers/providers.js'

test('OpenCode falls back to PATH in a clean check environment', () => {
  const env = { ...process.env }
  try {
    delete process.env.OPENCODE_BIN
    delete process.env.APPDATA
    assert.equal(executable(), 'opencode')
  } finally {
    for (const name of ['OPENCODE_BIN', 'APPDATA'])
      if (env[name] !== undefined) process.env[name] = env[name]
  }
})

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('upgrade preserves existing rooms, history, queued work, null entries and stable thread ids', (t) => {
  const file = join(temp(t), 'old.sqlite')
  const db = new DatabaseSync(file)
  db.exec(
    'CREATE TABLE rooms(room TEXT PRIMARY KEY,state TEXT NOT NULL);CREATE TABLE history(room TEXT,n INTEGER,body TEXT)',
  )
  const put = db.prepare('INSERT INTO rooms VALUES(?,?)')
  put.run('user/1/0', JSON.stringify({ active: 2, list: [null, { name: 'work', id: 'native' }] }))
  put.run('jobs', JSON.stringify({ queue: [{ n: 2 }] }))
  db.prepare('INSERT INTO history VALUES(?,?,?)').run('user/1/0', 2, 'needle')
  db.close()
  let store = sessions(file)
  const first = store.read('user/1/0')
  assert.ok(first.list[1].uid)
  assert.equal(first.list[1].threads['codex:main'], 'native')
  assert.equal(first.list[1].id, 'native')
  assert.equal(first.list[0], null)
  assert.equal(first.active, 2)
  store.close()
  store = sessions(file)
  assert.deepEqual(store.read('user/1/0'), first)
  assert.equal(store.read('jobs').queue[0].n, 2)
  assert.ok(store.search('user/1/0', 'needle').has(2))
  store.close()
})

function setup(t) {
  const root = temp(t),
    store = sessions(':memory:'),
    live = new Set(['main']),
    turns = [],
    out = []
  t.after(() => store.close())
  const make = () =>
    accounts({ store, root, openModel: 'demo/model' }, ({ root, slot }) => ({
      home: () => join(root, 'codex'),
      model: 'test',
      busy: () => false,
      refresh: async () => live.has(slot),
      profile: () => (live.has(slot) ? 'same-email' : undefined),
      check: async () => slot + ' usage',
      switchAccount: async (login) => (login ? live.add(slot) : live.delete(slot)),
    }))
  const svc = make()
  const handle = bridge({
    store,
    svc,
    owner: 1,
    group: -1,
    me: { id: 2, username: 'bot' },
    send: async (m, s) => out.push(s),
    run: async (turn) => {
      turns.push(turn)
      turn.save(turn.id || 'native' + turns.length)
      return 'answer' + turns.length
    },
  })
  const msg = (text, group = false) =>
    handle({
      from: { id: 1 },
      chat: group ? { id: -1, type: 'group' } : { id: 1, type: 'private' },
      text,
    })
  return { store, svc, turns, out, msg, make }
}
test('one Telegram session maps to separate native threads, including same-email account slots', async (t) => {
  const { svc, turns, msg, store, out, make } = setup(t)
  await msg('/new Shopping')
  await msg('first')
  const uid = store.read('same-email/1/0').list[0].uid
  await msg('/addaccount work browser')
  await msg('/accounts')
  assert.match(out.at(-1), /work usage/)
  await msg('/account work')
  await msg('second')
  await msg('/provider opencode')
  await msg('third')
  await msg('/account main')
  await msg('fourth')
  await msg('/provider opencode')
  await msg('fifth')
  assert.deepEqual(
    turns.map((x) => x.id),
    [undefined, undefined, undefined, 'native1', 'native3'],
  )
  assert.equal(turns[1].context.previousTurn.answer, 'answer1')
  assert.notEqual(turns[0].home, turns[1].home)
  assert.equal(store.read('same-email/1/0').list[0].uid, uid)
  assert.equal(make().select('work').home(), svc.select('work').home())
  await msg('/logout work')
  assert.equal(svc.available('work'), false)
  assert.equal(svc.available('main'), true)
})
test('accounts stay private and invalid names cannot leave account storage', async (t) => {
  const { msg, svc, turns, out } = setup(t)
  await msg('/addaccount work browser', true)
  await msg('/addaccount ../work browser')
  await msg('/accounts', true)
  assert.match(out.at(-1), /private/)
  assert.equal(svc.available('work'), false)
  assert.equal(turns.length, 0)
})
test('review gets only bounded task material, no developer credentials or inherited thread', async (t) => {
  const workspace = temp(t),
    file = join(workspace, 'example.js')
  writeFileSync(file, 'const sum=(a,b)=>a+b')
  const opts = {
    provider: 'codex',
    request: 'fix',
    id: 'dev',
    workspace,
    signal: AbortSignal.timeout(5000),
    workflow: 'reviewed',
    openModel: 'demo/model',
    home: 'dev-home',
  }
  let captured
  const agents = {
    codex: {
      run: async (a) => {
        a.onEvent({ type: 'file-change', path: file })
        return { text: 'fixed', threadId: 'dev', tokens: null }
      },
    },
    opencode: {
      run: async (a) => {
        captured = a
        return { text: 'looks good', threadId: 'review', tokens: null }
      },
    },
  }
  const answer = await workflow(opts, agents)
  assert.match(answer, /looks good/)
  assert.equal(captured.id, undefined)
  assert.equal(captured.home, undefined)
  assert.equal(captured.mode, 'read-only')
  assert.equal(captured.review, true)
  assert.notEqual(captured.workspace, workspace)
  assert.match(captured.prompt, /AFTER developer edits/)
  assert.equal(captured.model, 'demo/model')
  agents.opencode.run = async () => {
    throw Error('offline')
  }
  assert.match(await workflow(opts, agents), /fixed.*Review incomplete/s)
})
test('solo, questions and canceled turns never start a reviewer', async () => {
  let reviews = 0
  const c = new AbortController()
  const agents = { codex: { run: async (a) => ({ text: a.prompt, threadId: 'dev', tokens: null }) }, opencode: { run: async () => reviews++ } }
  const turn = { provider: 'codex', prompt: 'complete', signal: c.signal }
  await workflow(turn, agents)
  await workflow(
    { ...turn, workflow: 'reviewed', prompt: 'Choose\n<choices>["A","B"]</choices>' },
    agents,
  )
  c.abort()
  await assert.rejects(workflow({ ...turn, workflow: 'reviewed' }, agents))
  assert.equal(reviews, 0)
})

test('stale Telegram requests are held without executing or changing the active conversation', async () => {
  const store = sessions(':memory:')
  let runs = 0
  const handle = bridge({
    store,
    owner: 1,
    me: { username: 'test', id: 2 },
    send: async () => {},
    run: async () => runs++,
  })
  await handle({
    from: { id: 1 },
    chat: { id: 1, type: 'private' },
    message_id: 22,
    date: 1,
    text: 'old task',
  })
  assert.equal(runs, 0)
  assert.equal(store.read('held/1/22').messageId, 22)
  store.close()
})
