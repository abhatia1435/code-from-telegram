import test from 'node:test'
import assert from 'node:assert/strict'
import { accounts } from '../src/accounts/accounts.js'
import { sessions } from '../src/storage/storage.js'

function routing(t, capacity, mode = 'auto') {
  const store = sessions(':memory:')
  t.after(() => store.close())
  const names = ['main', 'two', 'three', 'four', 'five']
  store.write('accounts', { names })
  store.write('account-routing', { mode })
  const reads = []
  const svc = accounts({ store, root: '/test' }, ({ slot }) => ({
    profile: () => 'profile-' + slot,
    busy: () => false,
    usage: async () => {
      reads.push(slot)
      const value = capacity[slot]
      if (value instanceof Error) throw value
      return value == null ? [] : [{ left: value }, { left: 50 }]
    },
  }))
  return { svc, store, reads }
}

test('routing is opt-in and keeps a selected login with remaining capacity', async t => {
  const { svc, store, reads } = routing(t, { main: 0, two: 60 }, 'manual')
  assert.equal(await svc.chooseAccount('main'), 'main')
  assert.deepEqual(reads, [])
  store.write('account-routing', { mode: 'auto' })
  assert.equal(await svc.chooseAccount('two'), 'two')
  assert.deepEqual(reads, ['two'])
})

test('routing rotates across five slots, skips unknown limits and wraps around', async t => {
  const { svc } = routing(t, { main: 0, two: 0, three: null, four: 80, five: 0 })
  assert.equal(await svc.chooseAccount('main'), 'four')
  assert.equal(await svc.chooseAccount('five'), 'four')
})

test('routing never mistakes unavailable usage for exhaustion or replays a task', async t => {
  const { svc } = routing(t, { main: new Error('offline'), two: 70 })
  assert.equal(await svc.chooseAccount('main'), 'main')
})

test('routing stops before execution when all five slots are exhausted', async t => {
  const { svc } = routing(t, { main: 0, two: 0, three: 0, four: 0, five: 0 })
  assert.equal(await svc.chooseAccount('main'), undefined)
})
