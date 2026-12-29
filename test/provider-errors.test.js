import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { ProviderError, failureKind } from '../src/app/errors.js'
import { runAgent } from '../src/providers/agent.js'
import { openCode, reviewPanel } from '../src/providers/providers.js'
import { nativeRun } from '../src/providers/native.js'

const turn = () => ({ home: 'missing-test-home', model: 'test/model', prompt: 'test', workspace: process.cwd(), signal: new AbortController().signal })
function processFixture(events, { code = 1, stderr = '', spawnCode } = {}) {
  return () => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.exitCode = null
    child.kill = () => { child.exitCode = 1; child.emit('close', 1) }
    setImmediate(() => {
      child.stderr.end(stderr)
      child.stdout.end(events.map(e => JSON.stringify(e)).join('\n'))
      if (spawnCode) child.emit('error', Object.assign(Error('private failure'), { code: spawnCode }))
      child.exitCode = code
      child.emit('close', code)
    })
    return child
  }
}

test('provider errors explain the category without exposing diagnostics or private account labels', () => {
  for (const [input, expected] of [
    ['401 unauthorized key=private-fixture', 'auth'],
    [{ name: 'ProviderAuthError', data: { message: 'not logged in' } }, 'auth'],
    ['usage_limit_reached', 'quota'],
    ['429 too many requests', 'rate'],
    ['503 Service unavailable at https://private.invalid', 'connection'],
    [{ code: 'ETIMEDOUT' }, 'timeout'],
    ['model test is not available', 'model'],
    ['session abc not found', 'session'],
    ['403 Forbidden', 'access'],
    [{ code: 'ENOENT' }, 'installation'],
    ['unrecognized private-fixture', 'unknown'],
  ]) {
    assert.equal(failureKind(input), expected)
    const error = new ProviderError('codex', expected)
    assert.doesNotMatch(error.message, /private-fixture|private.invalid/)
    assert.doesNotMatch(error.describe('user@example.invalid'), /example.invalid/)
    assert.match(error.describe('work'), /work account/)
  }
})

test('Codex classifies structured failures and missing executables without raw output', async () => {
  for (const [message, kind] of [['401 unauthorized secret-fixture', 'auth'], ['429 too many requests', 'rate'], ['thread missing', 'session']])
    await assert.rejects(runAgent(turn(), processFixture([{ type: 'turn.failed', error: { message } }])), e =>
      e instanceof ProviderError && e.kind === kind && !e.message.includes('secret-fixture'))
  await assert.rejects(runAgent(turn(), processFixture([], { spawnCode: 'ENOENT' })), e => e.kind === 'installation')
})

test('OpenCode and native CLIs classify structured and stderr failures, including nonzero exits', async () => {
  await assert.rejects(openCode(turn(), processFixture([{ type: 'error', error: { data: { message: '401 unauthorized private-fixture' } } }])), e => e.kind === 'auth' && !e.message.includes('private-fixture'))
  for (const [provider, driver] of [['claude', 'claude'], ['gemini', 'gemini'], ['gemini', 'agy']]) {
    const config = { driver, bin: 'test', models: ['default'] }
    const input = { ...turn(), model: 'default' }
    const result = { error: { code: 429, message: 'private-fixture' }, status: 'ERROR' }
    const events = [driver === 'agy' ? { event: 'result', result } : result]
    await assert.rejects(nativeRun(provider, input, config, processFixture(events)), e => e.kind === 'rate' && !e.message.includes('private-fixture'))
    await assert.rejects(nativeRun(provider, input, config, processFixture([], { stderr: '401 unauthorized private-fixture' })), e => e.kind === 'auth' && !e.message.includes('private-fixture'))
    await assert.rejects(nativeRun(provider, input, config, processFixture([], { spawnCode: 'ENOENT' })), e => e.kind === 'installation')
  }
})

test('successful assistant text is never classified as a provider failure', async () => {
  const text = '401 unauthorized and usage_limit_reached are example error codes.'
  const codex = await runAgent(turn(), processFixture([
    { type: 'thread.started', thread_id: 'test-thread' },
    { type: 'item.completed', item: { type: 'agent_message', text } },
    { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } },
  ], { code: 0, stderr: '503 example warning' }))
  assert.equal(codex.text, text)
  assert.equal(codex.tokens, 15)
  const native = await nativeRun('claude', { ...turn(), model: 'default' }, { bin: 'test', models: ['default'] }, processFixture([
    { type: 'result', subtype: 'success', session_id: '12345678-1234-4234-8888-123456789012', result: text },
  ], { code: 0 }))
  assert.equal(native.text, text)
})

test('review failures explain recovery while preserving the developer result', async () => {
  const panel = await reviewPanel({ ...turn(), provider: 'codex', openModel: 'test/model' }, {}, {
    opencode: { run: async () => { throw new ProviderError('opencode', 'auth') } },
  })
  assert.match(panel.text, /Developer result preserved/)
  assert.match(panel.text, /OpenCode could not authenticate/)
})
