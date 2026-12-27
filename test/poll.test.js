import test from 'node:test'
import assert from 'node:assert/strict'
import { poll, pollFailure } from '../src/telegram/poll.js'

test('wake after standby abandons a stuck request and retries with the same offset', async () => {
  const log = []
  let time = 100,
    signal,
    finish
  const stale = poll(
    (_, params, s) => {
      assert.equal(params.offset, 7)
      signal = s
      return new Promise((resolve) => {
        finish = resolve
      })
    },
    7,
    (event) => log.push(event),
    () => time,
    2,
  )
  time += 3600000
  await assert.rejects(stale, /poll failed/)
  assert.ok(signal.aborted)
  const updates = await poll(
    async (_, params) => [{ update_id: params.offset }],
    7,
    (event) => log.push(event),
    () => time,
  )
  finish([{ update_id: 99 }])
  assert.deepEqual(updates, [{ update_id: 7 }])
  assert.deepEqual(log, [
    { failedAt: time, lastError: 'network-or-timeout' },
    { lastPoll: time, failures: 0 },
  ])
})

test('poll diagnostics distinguish conflicts without leaking error URLs', () => {
  assert.equal(pollFailure({ telegramCode: 409 }), 'poller-conflict')
  assert.equal(pollFailure({ telegramCode: 401 }), 'unauthorized')
  assert.equal(pollFailure({ telegramCode: 429 }), 'rate-limited')
  assert.equal(pollFailure({ name: 'TimeoutError' }), 'timeout')
  assert.equal(pollFailure(Error('https://example.invalid/botSECRET')), 'network-or-timeout')
})
