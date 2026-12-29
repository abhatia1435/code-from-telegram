import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordedTokens, trackTokens } from '../src/providers/codex-usage.js'

test('resumed usage counts the current run without subtracting earlier requests or double counting', () => {
  let count = 1000
  const events = []
  const usage = trackTokens('home', 'existing', n => events.push(n), () => count)
  usage.poll()
  assert.deepEqual(events, [])
  count = 200; usage.poll(); usage.poll()
  count = 500; usage.poll(); usage.total(500)
  usage.total(600)
  assert.deepEqual(events, [200, 300, 100])
})

test('new threads can report partial usage before completion, with no invented measurements', () => {
  let count
  const events = []
  const usage = trackTokens('home', undefined, n => events.push(n), () => count)
  usage.poll(); usage.thread('new'); usage.poll()
  assert.deepEqual(events, [])
  count = 75; usage.poll()
  assert.deepEqual(events, [75])
})

test('missing live metadata still accepts a final total and a shorter follow-up is measured', () => {
  const events = []
  const unknown = trackTokens('home', 'existing', n => events.push(n), () => undefined)
  unknown.poll()
  unknown.total(120)
  const reset = trackTokens('home', 'existing', n => events.push(n), () => 100000)
  reset.total(500)
  assert.deepEqual(events, [120, 500])
})

test('stale and zero readings never fabricate usage and equal consecutive totals remain valid', () => {
  const events = []
  const usage = trackTokens('home', 'existing', n => events.push(n), () => 1000)
  usage.poll(); usage.poll()
  assert.deepEqual(events, [])
  usage.total(1000); usage.total(1000)
  assert.deepEqual(events, [1000])
  const empty = trackTokens('home', undefined, n => events.push(n), () => 0)
  empty.thread('new'); empty.poll(); empty.total(0)
  assert.deepEqual(events, [1000])
})

test('a current run larger than the previous one is counted in full', () => {
  let count = 100
  const events = []
  const usage = trackTokens('home', 'existing', n => events.push(n), () => count)
  count = 500; usage.poll(); usage.total(750)
  assert.deepEqual(events, [500, 250])
})

test('numeric metadata is optional and isolated to the selected account and thread', t => {
  const home = mkdtempSync(join(tmpdir(), 'usage-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.equal(recordedTokens(home, 'thread'), undefined)
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,tokens_used INTEGER)')
  db.prepare('INSERT INTO threads VALUES(?,?)').run('thread', 123)
  assert.equal(recordedTokens(home, 'thread'), 123)
  assert.equal(recordedTokens(home, 'other'), undefined)
  db.close()
})
