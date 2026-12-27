import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { services } from '../src/accounts/services.js'

test('sign-out interrupts device login and removes local credentials without an RPC', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'logout-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'codex'))
  const auth = join(root, 'codex', 'auth.json')
  await writeFile(auth, '{}')
  let signal,
    calls = 0
  const svc = services({
    root,
    workspace: root,
    transport: (_w, _h, _action, s) => {
      calls++
      signal = s
      return new Promise((_, reject) =>
        s.addEventListener('abort', () => reject(s.reason), { once: true }),
      )
    },
  })
  const login = svc.switchAccount(true, () => {})
  const rejected = assert.rejects(login)
  assert.equal(svc.busy(), true)
  await svc.switchAccount(false, () => {})
  await rejected
  assert.equal(signal.aborted, true)
  assert.equal(svc.busy(), false)
  assert.equal(svc.profile(), undefined)
  assert.equal(calls, 1)
  await assert.rejects(access(auth))
})

test('an account read completing after sign-out cannot restore the old identity', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'logout-refresh-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let complete
  const svc = services({
    root,
    workspace: root,
    transport: () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  })
  const refresh = svc.refresh()
  await svc.switchAccount(false, () => {})
  complete({ account: { email: 'test@example.invalid', planType: 'test' } })
  await refresh
  assert.equal(svc.profile(), undefined)
})

test('sign-out also interrupts background account RPCs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'logout-rpc-'))
  t.after(() => rm(root, {recursive:true, force:true}))
  let background
  const svc = services({root, workspace:root, model:'test-model',
    transport: (_w,_h,action,signal) => action(async method => {
      if (method === 'account/read') return {account:{email:'test@example.invalid'}}
      background = signal
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}))
    })})
  await svc.refresh()
  const usage = assert.rejects(svc.usage())
  await svc.switchAccount(false, () => {})
  await usage
  assert.equal(background.aborted, true)
  assert.equal(svc.profile(), undefined)
})

import { alerts } from '../src/accounts/services.js'
test('weekly alerts only fire at 50 and 10 percent and rearm after reset', async () => {
  const state = {}, sent = []
  const check = (left, reset = 100) => alerts(
    [{ key: 'secondary', windowMinutes: 10080, left, reset, text: String(left) }],
    state, (_, event) => sent.push(event.milestone),
  )
  for (const left of [100, 80, 60, 51, 50, 49, 40, 20, 11, 10, 9, 0]) await check(left)
  assert.deepEqual(sent, [50, 10])
  await check(100, 200)
  await check(50, 200)
  assert.deepEqual(sent, [50, 10, 50])
})

test('milestones tolerate upward jitter and unknown reset times without duplicate alerts', async () => {
  const state = {}, sent = []
  for (const left of [81, 80, 81, 80, 61, 60, 59, 40, 20, 10, 0])
    await alerts([{ key: 'primary', left, text: String(left) }], state,
      (_, event) => sent.push(event.milestone))
  assert.deepEqual(sent, [80, 60, 40, 20])
})
