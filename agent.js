import { terminate } from './process-control.js'
import { launch } from './codex.js'
import { createInterface } from 'node:readline'
import { providerOutput } from './provider-output.js'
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
  const child = start(args, workspace, home)
  const done = new Promise((resolve) => {
    child.once('error', () => resolve(-1))
    child.once('close', resolve)
  })
  const cancel = () => {
    terminate(child)
    child.stdout.destroy()
  }
  signal.addEventListener('abort', cancel, { once: true })
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  const output = providerOutput(onEvent, { id })
  let started = false,
    completed = false
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const event = JSON.parse(line)
      if (event.type === 'thread.started' && event.thread_id) {
        output.thread(event.thread_id)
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
          output.usage(u.input_tokens + u.output_tokens)
      }
    }
    signal.throwIfAborted()
    if ((await done) !== 0 || !started || !completed) throw Error('Incomplete turn')
    return output.result()
  } finally {
    signal.removeEventListener('abort', cancel)
    if (child.exitCode === null) cancel()
  }
}
