import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordedTokens, trackTokens } from '../src/providers/codex-usage.js'

test('usage excludes earlier requests and never double-counts live and final totals', () => {
  let count = 1000
  const events = []
  const usage = trackTokens('home', 'existing', n => events.push(n), () => count)
  count = 1200; usage.poll(); usage.poll()
  count = 1500; usage.poll(); usage.total(1500)
  usage.total(1600)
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

test('missing resume baseline and counter resets cannot charge historical tokens to a request', () => {
  const events = []
  const unknown = trackTokens('home', 'existing', n => events.push(n), () => undefined)
  unknown.total(100000)
  const reset = trackTokens('home', 'existing', n => events.push(n), () => 100000)
  reset.total(500)
  assert.deepEqual(events, [])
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
