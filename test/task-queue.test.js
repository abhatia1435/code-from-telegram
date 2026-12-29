import test from 'node:test'
import assert from 'node:assert/strict'
import { taskQueue } from '../src/app/task-queue.js'
import { sessions } from '../src/storage/storage.js'
const tick = () => new Promise((resolve) => setImmediate(resolve))
function fixture(options = {}) {
  const store = sessions(':memory:')
  const runs = [],
    sent = []
  const room = 'owner/1/0'
  store.write(room, {
    active: 1,
    list: Array.from({ length: 5 }, (_, i) => ({
      name: 'Project ' + i,
      account: 'slot' + i,
      workspace: '/projects/project' + i,
    })),
  })
  const queue = taskQueue({
    store,
    belongs: () => true,
    send: (_, text) => sent.push(text),
    svc: { available: () => true, home: () => '/test' },
    run: (turn) =>
      new Promise((resolve) => {
        runs.push({ turn, resolve })
      }),
    ...options,
  })
  function add(n = 1, request = 'task') {
    const session = store.read(room).list[n - 1]
    queue.enqueue({
      room,
      n,
      profile: 'owner',
      uid: session.uid,
      request,
      files: [],
      direct: true,
      message: { chat: { id: 1, type: 'private' } },
      context: {},
    })
  }
  return { store, queue, runs, sent, room, add }
}
test('five accounts run independent projects concurrently; same session stays serial', async () => {
  const f = fixture()
  for (let i = 1; i <= 5; i++) f.add(i)
  f.add(1, 'next')
  const done = f.queue.pump()
  assert.equal(f.runs.length, 5)
  f.runs[0].resolve('first')
  await tick()
  assert.equal(f.runs.length, 6)
  f.queue.emergency()
  await done
  await tick()
  assert.equal(f.queue.jobs.length, 0)
  f.store.close()
})
test('same or nested workspace serializes different accounts', async () => {
  const f = fixture()
  const state = f.store.read(f.room)
  state.list[1].workspace = '/projects/project0/subdir'
  f.store.write(f.room, state)
  f.add(1)
  f.add(2)
  const done = f.queue.pump()
  assert.equal(f.runs.length, 1)
  f.queue.emergency()
  await done
  f.store.close()
})
test('stop releases an uncooperative worker and ignores late saves and results', async () => {
  const f = fixture()
  f.add()
  const done = f.queue.pump()
  const old = f.runs[0]
  assert.equal(f.queue.stop(f.room, 1), true)
  await done
  assert.equal(f.queue.jobs.length, 0)
  old.turn.save('late-thread')
  old.resolve('late answer')
  await tick()
  assert.equal(f.store.read(f.room).list[0].id, undefined)
  assert.ok(!f.sent.includes('late answer'))
  f.add()
  const next = f.queue.pump()
  assert.equal(f.runs.length, 2)
  f.queue.emergency()
  await next
  f.store.close()
})
test('account emergency stop cancels its running and waiting work only', async () => {
  const f = fixture()
  f.add(1)
  f.add(1)
  f.add(2)
  const done = f.queue.pump()
  f.queue.emergency('slot0')
  assert.equal(f.runs[0].turn.signal.aborted, true)
  assert.equal(f.runs[1].turn.signal.aborted, false)
  await tick()
  assert.equal(f.queue.jobs.length, 1)
  f.queue.emergency()
  await done
  f.store.close()
})
test('stale stop tokens cannot stop a newer turn', async () => {
  const f = fixture()
  f.add()
  const done = f.queue.pump()
  const token = f.queue.current.token
  f.queue.stop(f.room, 1, token)
  await done
  f.add()
  const next = f.queue.pump()
  assert.equal(f.queue.stop(f.room, 1, token), false)
  assert.equal(f.runs[1].turn.signal.aborted, false)
  f.queue.emergency()
  await next
  f.store.close()
})
test('restart drops interrupted jobs and never offers recovery for an empty queue', () => {
  const store = sessions(':memory:')
  store.write('jobs', { queue: [{ started: true }, { started: true }, { check: true }] })
  const queue = taskQueue({ store, belongs: () => true })
  assert.equal(queue.paused, false)
  assert.deepEqual(queue.jobs, [])
  assert.deepEqual(store.read('jobs').queue, [])
  store.close()
})
test('unavailable account cannot block a ready account', async () => {
  const f = fixture({
    svc: { available: (account) => account !== 'slot0', home: () => '/test' },
  })
  f.add(1)
  f.add(2)
  const done = f.queue.pump()
  assert.equal(f.runs.length, 1)
  assert.equal(f.runs[0].turn.account, 'slot1')
  f.queue.emergency()
  await done
  f.store.close()
})
test('stalled result delivery never blocks the next worker', async () => {
  const f = fixture({ send: () => new Promise(() => {}) })
  f.add()
  f.add()
  void f.queue.pump()
  f.runs[0].resolve('done')
  await tick()
  assert.equal(f.runs.length, 2)
  f.queue.emergency()
  await tick()
  assert.equal(f.queue.jobs.length, 0)
  f.store.close()
})

test('workspace locks block related projects without blocking unrelated worktrees', async () => {
  const f = fixture()
  f.add(1)
  const done = f.queue.pump()
  assert.equal(f.queue.workspaceBusy('/projects/project0/subdir'), true)
  assert.equal(f.queue.workspaceBusy('/projects/project0/..cache'), true)
  assert.equal(f.queue.workspaceBusy('/projects/project1'), false)
  f.queue.emergency()
  await done
  f.store.close()
})

test('automatic routing preserves account threads while independent projects share a login', async () => {
  const f = fixture({ svc: {
    autoRouting: () => true,
    chooseAccount: async () => 'slot1',
    available: () => true,
    home: () => '/test',
    accountLabel: name => name,
  } })
  const state = f.store.read(f.room)
  state.list[0].threads = { 'codex:slot0': 'original-thread', 'codex:slot1': 'other-thread' }
  f.store.write(f.room, state)
  f.add(1)
  f.add(2)
  const done = f.queue.pump()
  await tick()
  assert.equal(f.runs.length, 2)
  assert.equal(f.runs[0].turn.account, 'slot1')
  assert.equal(f.runs[0].turn.id, 'other-thread')
  f.runs[0].turn.save('new-thread')
  assert.equal(f.store.read(f.room).list[0].threads['codex:slot0'], 'original-thread')
  f.runs[0].resolve('done')
  await tick()
  assert.equal(f.runs.length, 2)
  f.queue.emergency()
  await done
  await tick()
  f.store.close()
})

test('stop all during automatic quota lookup cannot start the removed request', async () => {
  let resolve
  const f = fixture({ svc: {
    autoRouting: () => true,
    chooseAccount: () => new Promise(done => { resolve = done }),
    available: () => true,
  } })
  f.add()
  const done = f.queue.pump()
  f.queue.emergency()
  resolve('slot1')
  await done
  assert.equal(f.runs.length, 0)
  assert.equal(f.queue.jobs.length, 0)
  f.store.close()
})

test('automatic routing reports exhausted accounts without starting a worker', async () => {
  const f = fixture({ svc: {
    autoRouting: () => true,
    chooseAccount: async () => undefined,
    available: () => true,
  } })
  f.add()
  await f.queue.pump()
  assert.equal(f.runs.length, 0)
  assert.equal(f.queue.jobs.length, 0)
  assert.match(f.sent[0], /remaining capacity/)
  f.store.close()
})

test('waiting tasks recheck account capacity after the preceding task completes', async () => {
  let next = 'slot0', reads = 0
  const f = fixture({ svc: {
    autoRouting: () => true,
    chooseAccount: async () => { reads++; return next },
    available: () => true,
    home: () => '/test',
    accountLabel: name => name,
  } })
  f.add(1)
  f.add(1)
  const done = f.queue.pump()
  await tick()
  assert.equal(reads, 1)
  assert.equal(f.runs[0].turn.account, 'slot0')
  next = 'slot1'
  f.runs[0].resolve('first done')
  await tick()
  assert.equal(f.runs.length, 2)
  assert.equal(f.runs[1].turn.account, 'slot1')
  f.queue.emergency()
  await done
  await tick()
  f.store.close()
})

test('account switch notices name the destination once and announce switching back', async () => {
  let destination = 'slot1'
  const f = fixture({ svc: {
    autoRouting: () => true,
    chooseAccount: async () => destination,
    available: () => true,
    home: () => '/test',
    accountLabel: name => name === 'slot1' ? 'Work' : 'Primary',
  } })
  for (const account of ['slot1', 'slot1', 'slot0']) {
    destination = account
    f.add()
    const done = f.queue.pump()
    await tick()
    f.runs.at(-1).resolve('done')
    await done
  }
  assert.deepEqual(f.sent.filter(text => text.startsWith('Switched to ')),
    ['Switched to Work account.', 'Switched to Primary account.'])
  f.store.close()
})

test('pause preserves a request, releases its lane and resumes with current reasoning', async () => {
  const f = fixture()
  f.add(1, 'Keep working on this project')
  const done = f.queue.pump()
  f.runs[0].turn.save('paused-thread')
  const token = f.queue.pause(f.room, 1)
  assert.ok(token)
  await done
  assert.equal(f.queue.status(f.room, 1), 'Paused')
  assert.equal(f.queue.jobs.length, 1)
  const state = f.store.read(f.room)
  state.list[0].effort = 'high'
  f.store.write(f.room, state)
  assert.equal(f.queue.resumeSession(f.room, 1, 'stale'), false)
  assert.equal(f.queue.resumeSession(f.room, 1, token), true)
  await tick()
  assert.equal(f.runs.length, 2)
  assert.equal(f.runs[1].turn.request, 'Keep working on this project')
  assert.equal(f.runs[1].turn.effort, 'high')
  f.queue.emergency()
  await tick()
  f.store.close()
})

test('a paused request survives restart without running until explicitly resumed', async () => {
  const f = fixture()
  f.add()
  const done = f.queue.pump()
  const token = f.queue.pause(f.room, 1)
  await done
  let turn
  const restored = taskQueue({store:f.store, belongs:()=>true, svc:{home:()=>'/test'},
    send:()=>{}, run:async t=>{turn=t;return 'done'}})
  assert.equal(turn, undefined)
  assert.equal(restored.resumeSession(f.room, 1, token), true)
  await tick()
  assert.equal(turn.request, 'task')
  assert.equal(restored.jobs.length, 0)
  f.store.close()
})

test('quota rejection before work switches once, keeps account threads and delivers one result', async () => {
  const { CapacityError } = await import('../src/app/errors.js')
  const turns = [], rejected = [], lookups = []
  const f = fixture({
    svc: {
      autoRouting: () => true, available: () => true, home: () => '/test',
      markExhausted: account => rejected.push(account),
      chooseAccount: async (account, options = {}) => {
        lookups.push(options.exclude || [])
        return options.exclude?.length ? 'slot1' : 'slot0'
      },
    },
    run: async turn => {
      turns.push(turn)
      if (turn.account === 'slot0') throw new CapacityError(true)
      return 'finished on replacement'
    },
  })
  const state = f.store.read(f.room)
  state.list[0].threads = { 'codex:slot0': 'old-thread', 'codex:slot1': 'replacement-thread' }
  f.store.write(f.room, state)
  f.add()
  await f.queue.pump()
  assert.deepEqual(turns.map(t => [t.account, t.id]), [['slot0', 'old-thread'], ['slot1', 'replacement-thread']])
  assert.deepEqual(rejected, ['slot0'])
  assert.deepEqual(lookups, [[], ['slot0']])
  assert.deepEqual(f.sent, ['Switched to slot1 account.', 'finished on replacement'])
  assert.equal(f.queue.jobs.length, 0)
  f.queue.close(); f.store.close()
})

test('exhaustion after work starts is explained without replaying edits', async () => {
  const { CapacityError } = await import('../src/app/errors.js')
  let runs = 0, marked
  const f = fixture({
    svc: { autoRouting: () => true, available: () => true, home: () => '/test',
      chooseAccount: async () => 'slot0', markExhausted: account => { marked = account } },
    run: async () => { runs++; throw new CapacityError(false) },
  })
  f.add(); await f.queue.pump()
  assert.equal(runs, 1)
  assert.equal(marked, 'slot0')
  assert.match(f.sent.at(-1), /Changes may be partial.*another account on your next request/s)
  f.queue.close(); f.store.close()
})

test('rejected fallbacks are bounded and manual routing never retries', async () => {
  const { CapacityError } = await import('../src/app/errors.js')
  for (const automatic of [true, false]) {
    let runs = 0
    const f = fixture({
      svc: { autoRouting: () => automatic, available: () => true, home: () => '/test',
        chooseAccount: async () => 'slot0' },
      run: async () => { runs++; throw new CapacityError(true) },
    })
    f.add(); await f.queue.pump()
    assert.equal(runs, 1)
    assert.match(f.sent.at(-1), /No work started/)
    f.queue.close(); f.store.close()
  }
})

test('private provider failures identify the selected account and explain manual quota handling', async () => {
  const { ProviderError, CapacityError } = await import('../src/app/errors.js')
  for (const kind of ['auth', 'quota']) {
    let runs = 0
    const f = fixture({
      svc: { available: () => true, home: () => '/test', autoRouting: () => false, accountLabel: () => 'Work' },
      run: async () => { runs++; throw kind === 'quota' ? new CapacityError(true) : new ProviderError('codex', kind, { workStarted: false }) },
    })
    f.add(); await f.queue.pump()
    assert.equal(runs, 1)
    assert.match(f.sent.at(-1), /Codex \(Work account\)/)
    assert.match(f.sent.at(-1), /No work started/)
    if (kind === 'quota') assert.match(f.sent.at(-1), /No automatic account switch was attempted/)
    else assert.match(f.sent.at(-1), /sign in again/)
    f.queue.close(); f.store.close()
  }
})

test('task deadlines report a timeout rather than an owner Stop and never replay the task', async t => {
  const deadline = new AbortController()
  const original = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', milliseconds => milliseconds === 1800000 ? deadline.signal : original(milliseconds))
  const f = fixture()
  f.add()
  const done = f.queue.pump()
  assert.equal(f.runs.length, 1)
  deadline.abort(new DOMException('Deadline exceeded', 'TimeoutError'))
  await done
  assert.match(f.sent.at(-1), /Timed out.*Codex.*Check your files/s)
  assert.doesNotMatch(f.sent.at(-1), /Stopped/)
  assert.equal(f.store.read(f.room).list[0].runs[0].outcome, 'Failed')
  assert.equal(f.queue.jobs.length, 0)
  assert.equal(f.runs.length, 1)
  f.queue.close(); f.store.close()
})

test('Stop during a quota fallback prevents the replacement from running', async () => {
  const { CapacityError } = await import('../src/app/errors.js')
  let release, runs = 0
  const f = fixture({
    svc: { autoRouting: () => true, available: () => true, home: () => '/test',
      chooseAccount: async (_, opts) => opts ? new Promise(resolve => { release = resolve }) : 'slot0' },
    run: async () => { runs++; throw new CapacityError(true) },
  })
  f.add(); const done = f.queue.pump(); await tick()
  assert.equal(typeof release, 'function')
  f.queue.stop(f.room, 1)
  release('slot1'); await done
  assert.equal(runs, 1)
  assert.match(f.sent.at(-1), /Stopped/)
  f.queue.close(); f.store.close()
})

for (const outcome of ['completed', 'failed', 'stopped', 'paused']) {
  test('a resumed task reports its real outcome when ' + outcome, async () => {
    const f = fixture()
    f.add(); const first = f.queue.pump()
    const token = f.queue.pause(f.room, 1)
    await first
    assert.equal(f.queue.resumeSession(f.room, 1, token), true)
    await tick()
    assert.equal(f.runs[1].turn.continuing, true, 'The worker still receives continuation context')
    if (outcome === 'completed') f.runs[1].resolve('The actual completed answer')
    if (outcome === 'failed') f.runs[1].resolve(Promise.reject(Error('provider unavailable')))
    if (outcome === 'stopped') f.queue.stop(f.room, 1)
    if (outcome === 'paused') assert.ok(f.queue.pause(f.room, 1))
    await tick()
    const expected = { completed: /The actual completed answer/, failed: /Task failed/, stopped: /Stopped/, paused: /Paused/ }
    try {
      assert.match(f.sent.at(-1), expected[outcome])
      assert.doesNotMatch(f.sent.at(-1), /Continuing with updated settings/)
      if (outcome === 'paused') assert.equal(f.queue.status(f.room, 1), 'Paused')
    } finally {
      f.queue.emergency(); await tick(); f.queue.close(); f.store.close()
    }
  })
}

test('graceful restart preserves the task, measured usage and Resume control without replaying it', async () => {
  const f = fixture()
  f.add(1, 'Finish the saved work')
  const done = f.queue.pump()
  f.runs[0].turn.usage(321)
  f.queue.shutdown()
  await done
  const saved = f.store.read('jobs').queue
  assert.equal(saved.length, 1)
  assert.equal(saved[0].held, true)
  const receipt = f.store.read('deliveries').items[0]
  assert.match(receipt.answer, /Paused for a host restart/)
  assert.equal(receipt.keys[0][0].callback_data, '/resume ' + saved[0].resumeToken)
  assert.equal(f.store.read(f.room).list[0].runs[0].tokens, 321)
  let calls = 0
  const restarted = taskQueue({ store: f.store, belongs: () => true, svc: {home:()=>'/test'}, send: async()=>{}, run: async turn => {
    calls++; assert.equal(turn.request, 'Finish the saved work'); assert.equal(turn.continuing, true); return 'Completed after resume'
  } })
  await tick(); assert.equal(calls, 0)
  assert.equal(restarted.resumeSession(f.room, 1, saved[0].resumeToken), true)
  await tick(); assert.equal(calls, 1)
  assert.equal(restarted.jobs.length, 0)
  restarted.close(); f.store.close()
})

test('host restart never automatically resumes an approved task', async () => {
  const f = fixture()
  f.add(); const done = f.queue.pump()
  // Model a workflow whose approval was consumed after execution started.
  f.queue.jobs[0].approved = { token: 'consumed' }
  f.queue.shutdown(); await done
  assert.equal(f.queue.jobs.length, 0)
  assert.match(f.store.read('deliveries').items[0].answer, /Interrupted by a host restart/)
  assert.equal(f.store.read('deliveries').items[0].keys, undefined)
  f.store.close()
})

test('a matching completed update produces one durable startup confirmation', async () => {
  const {default: pkg} = await import('../package.json', {with:{type:'json'}})
  const store = sessions(':memory:')
  store.write('host-update', {status:'pending',version:pkg.version,commit:'tested-commit',room:'owner/1/0',direct:true,message:{chat:{id:1}}})
  const sent=[]
  const options={store,belongs:()=>true,send:async(_,text)=>sent.push(text)}
  const first=taskQueue(options)
  await tick(); first.close()
  const second=taskQueue(options)
  await tick(); second.close()
  assert.equal(sent.length,1)
  assert.match(sent[0],/Update installed/)
  assert.equal(store.read('host-update').status,'announced')
  store.close()
})
