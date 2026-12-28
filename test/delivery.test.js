import test from 'node:test'
import assert from 'node:assert/strict'
import { sessions } from '../src/storage/storage.js'
import { deliveryQueue } from '../src/app/delivery.js'
import { telegram } from '../src/telegram/telegram.js'
const message = { chat: { id: 1 } }
const tick = () => new Promise(resolve => setImmediate(resolve))

test('failed replies survive restart and retry without rerunning work', async () => {
  const store = sessions(':memory:')
  const first = deliveryQueue({ store, belongs: () => true, send: async () => { throw Error('offline') } })
  await first.deliver(first.add({ message, answer: 'saved result', editId: 17 }))
  assert.equal(store.read('deliveries').items.length, 1)
  first.close()
  const sent = []
  const next = deliveryQueue({ store, belongs: () => true, send: async (...args) => { sent.push(args); return 17 } })
  await next.flush(true)
  assert.equal(sent[0][1], 'saved result')
  assert.equal(sent[0][3], 17)
  assert.equal(store.read('deliveries').items.length, 0)
  next.close(); store.close()
})
test('duplicate retry taps cannot send a reply twice', async () => {
  const store = sessions(':memory:')
  let finish, calls = 0
  const q = deliveryQueue({ store, belongs: () => true, send: () => { calls++; return new Promise(resolve => { finish = resolve }) } })
  q.add({ message, answer: 'result' })
  const first = q.flush(true)
  await q.flush(true)
  assert.equal(calls, 1)
  finish(1); await first
  q.close(); store.close()
})
test('a revoked destination aborts an in-flight delivery', async () => {
  const store = sessions(':memory:')
  let signal
  const q = deliveryQueue({ store, belongs: () => true, send: (...args) => {
    signal = args[5]
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  } })
  q.add({ message, answer: 'private result' })
  const pending = q.flush()
  q.cancel(() => true)
  assert.equal(signal.aborted, true)
  await pending
  assert.equal(q.items.length, 0)
  q.close(); store.close()
})
test('partial multi-page deliveries retry by editing saved page IDs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = sessions(':memory:')
  const calls = []; let sequence = 0, rejectSecond = true
  const api = async (method, data) => {
    calls.push({ method, data })
    if (method === 'sendMessage' && sequence === 1 && rejectSecond) throw Error('offline')
    return { message_id: method === 'sendMessage' ? ++sequence : data.message_id }
  }
  const q = deliveryQueue({ store, belongs: () => true, send: telegram(api).send })
  const item = q.add({ message, answer: 'a'.repeat(7000) })
  const first = q.deliver(item)
  await tick(); t.mock.timers.tick(1200); await first
  assert.deepEqual(store.read('deliveries').items[0].messageIds, [1])
  rejectSecond = false
  const retry = q.flush(true)
  await tick(); t.mock.timers.tick(1200); await retry
  assert.equal(calls[2].method, 'editMessageText')
  assert.equal(calls[2].data.message_id, 1)
  assert.equal(sequence, 2)
  assert.equal(q.items.length, 0)
  q.close(); store.close()
})
test('transient edits fail without posting a duplicate; deleted cards can be replaced', async () => {
  const calls = []
  let missing = false
  const send = telegram(async (method, data) => {
    calls.push(method)
    if (method === 'editMessageText') throw Object.assign(Error('edit failed'), { missing })
    return { message_id: 2 }
  }).send
  await assert.rejects(send(message, 'result', undefined, 1))
  assert.deepEqual(calls, ['editMessageText'])
  missing = true
  assert.equal(await send(message, 'result', undefined, 1), 2)
  assert.deepEqual(calls, ['editMessageText', 'editMessageText', 'sendMessage'])
})
test('terminal card edits explicitly remove old Pause and Stop buttons', async () => {
  const calls = []
  const view = telegram(async (method, data) => { calls.push(data); return { message_id: 9 } }).progress(message, 1, false, 'Task', '/stop abc', undefined, '/pause abc')
  await tick()
  await view.finish('done')
  assert.deepEqual(calls.at(-1).reply_markup, { inline_keyboard: [] })
})
