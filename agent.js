import { launch } from './codex.js'
import { createInterface } from 'node:readline'
export async function runAgent({
  workspace,
  mode,
  model,
  home,
  effort,
  progress,
  id,
  prompt,
  images = [],
  signal,
  save,
  changed,
  review,
}) {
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
  if (review) args.push('--ephemeral')
  if (effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort))
  if (id) args.push('resume', id)
  for (const path of images) args.push('--image', path)
  args.push('-')
  signal.throwIfAborted()
  const child = launch(args, workspace, home)
  const done = new Promise((resolve) => {
    child.once('error', () => resolve(-1))
    child.once('close', resolve)
  })
  const cancel = () => {
    child.kill()
    child.stdout.destroy()
  }
  signal.addEventListener('abort', cancel, { once: true })
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  let answer,
    started = false,
    completed = false
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const event = JSON.parse(line)
      if (event.type === 'thread.started' && event.thread_id) {
        save(event.thread_id)
        started = true
      }
      if (event.type === 'item.started') progress?.(event.item.type)
      if (event.type === 'item.completed' && event.item.type === 'command_execution')
        progress?.(event.item.exit_code === 0 ? 'command_done' : 'command_failed')
      if (event.type === 'item.completed' && event.item.type === 'file_change') {
        for (const c of event.item.changes || []) if (c.path) changed?.(c.path)
        progress?.('files_done')
      }
      if (event.type === 'item.completed' && event.item.type === 'agent_message')
        answer = event.item.text
      if (event.type === 'turn.completed') completed = true
    }
    if ((await done) !== 0 || !started || !completed || !answer) throw Error('Incomplete turn')
    return answer
  } finally {
    signal.removeEventListener('abort', cancel)
    if (child.exitCode === null) cancel()
  }
}
