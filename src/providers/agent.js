import { terminate } from './process-control.js'
import { launch } from './codex.js'
import { createInterface } from 'node:readline'
import { providerOutput } from './provider-output.js'
import { CapacityError, ProviderError, failureKind, captureFailure } from '../app/errors.js'
import { trackTokens } from './codex-usage.js'
export async function runAgent(
  {
    workspace,
    mode,
    model,
    home,
    effort,
    onEvent,
    id,
    prompt,
    images = [],
    signal,
    review,
    ephemeral,
  },
  start = launch,
) {
  if (!home) throw Error('Missing bot home')
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--sandbox',
    mode,
    '-c',
    'approval_policy="never"',
  ]
  if (model) args.push('-m', model)
  // Some container hosts disallow nested namespaces. Only opt in for read-only turns.
  if (
    process.platform === 'linux' &&
    process.env.CFT_READONLY_LANDLOCK === '1' &&
    mode === 'read-only'
  )
    args.unshift('--enable', 'use_legacy_landlock')
  if (review || ephemeral) args.push('--ephemeral')
  if (effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort))
  if (id) args.push('resume', id)
  for (const path of images) args.push('--image', path)
  args.push('-')
  signal.throwIfAborted()
  const output = providerOutput(onEvent, { id })
  const usage = trackTokens(home, id, count => output.usage(count))
  let child
  try { child = start(args, workspace, home, { captureErrors: true }) }
  catch (error) { throw new ProviderError('codex', failureKind(error), { workStarted: false }) }
  const diagnostic = captureFailure(child)
  let spawnCode
  const done = new Promise((resolve) => {
    child.once('error', error => { spawnCode = error.code; resolve(-1) })
    child.once('close', resolve)
  })
  const cancel = () => {
    terminate(child)
  }
  signal.addEventListener('abort', cancel, { once: true })
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  const usageTimer = setInterval(() => { if (!signal.aborted) usage.poll() }, 1000)
  usageTimer.unref?.()
  let started = false,
    completed = false
  let quotaRejected = false, workStarted = false, kind = 'unknown'
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const event = JSON.parse(line)
      if (event.type.startsWith('item.')) workStarted = true
      // Only provider error events qualify. Never infer quota from assistant/tool text.
      if (event.type === 'error' || event.type === 'turn.failed') {
        const classified = failureKind(event)
        if (classified !== 'unknown') kind = classified
        if (classified === 'quota') quotaRejected = true
      }
      if (event.type === 'thread.started' && event.thread_id) {
        output.thread(event.thread_id)
        usage.thread(event.thread_id)
        started = true
      }
      if (event.type === 'item.started') output.progress(event.item.type)
      if (event.type === 'item.completed' && event.item.type === 'file_change') {
        for (const c of event.item.changes || []) output.changed(c.path)
      }
      if (event.type === 'item.completed' && event.item.type === 'agent_message') {
        output.message(event.item.text)
      }
      if (event.type === 'turn.completed') {
        completed = true
        const u = event.usage
        if (Number.isFinite(u?.input_tokens) && Number.isFinite(u?.output_tokens))
          usage.total(u.input_tokens + u.output_tokens)
      }
    }
    signal.throwIfAborted()
    const code = await done
    if (!completed && quotaRejected) throw new CapacityError(!workStarted)
    if (code !== 0 || !started || !completed)
      throw new ProviderError('codex', kind !== 'unknown' ? kind : failureKind(spawnCode || diagnostic()), { workStarted: workStarted || (!spawnCode && kind === 'unknown') })
    return output.result()
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ProviderError) throw error
    throw new ProviderError('codex', kind, { workStarted: true })
  } finally {
    clearInterval(usageTimer)
    signal.removeEventListener('abort', cancel)
    if (child.exitCode === null) cancel()
  }
}
