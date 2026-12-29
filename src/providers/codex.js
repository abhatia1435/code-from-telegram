import { appRoot } from '../paths.js'
import { terminate } from './process-control.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { globSync } from 'node:fs'
import { join } from 'node:path'

export function launch(args, cwd, home, { captureErrors = false } = {}) {
  const [binary] = globSync(
    'node_modules/@openai/codex-' +
      process.platform +
      '-' +
      process.arch +
      '/vendor/*/bin/' +
      (process.platform === 'win32' ? 'codex.exe' : 'codex'),
    { cwd: appRoot },
  )
  if (!binary) throw Error('Missing Codex binary')
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(TELEGRAM_|CODEX_THREAD_ID|OPENAI_API_KEY|CODEX_API_KEY)/i.test(key)) delete env[key]
  }
  if (home) {
    env.CODEX_HOME = home
    args = ['-c', 'cli_auth_credentials_store="file"', ...args]
  }
  const child = spawn(join(appRoot, binary), args, {
    cwd,
    env,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', captureErrors ? 'pipe' : 'ignore'],
  })
  child.stdin.on('error', () => {})
  return child
}

// Codex opens the host's browser and handles its own loopback callback.
// Keep the authorization URL and credentials out of Telegram and process logs.
export async function browserLogin(workspace, home, start = launch, signal) {
  if (!home) throw Error('Missing bot home')
  signal?.throwIfAborted()
  const child = start(['login'], workspace, home)
  const stop = () => terminate(child)
  signal?.addEventListener('abort', stop, { once: true })
  child.stdout.resume()
  child.stdin.end()
  const timer = setTimeout(() => terminate(child), 900000)
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    if (code !== 0) throw Error('Browser login failed or expired')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}

// One short-lived stdio server per operation. No network listener or shared auth state.
export async function rpc(workspace, home, action, signal = AbortSignal.timeout(45000)) {
  signal.throwIfAborted()
  const child = launch(['app-server', '--stdio'], workspace, home)
  const exited = new Promise((resolve) => child.once('close', resolve))
  const pending = new Map()
  let seq = 0,
    closed = false,
    stopped
  function close() {
    if (closed) return
    closed = true
    for (const { reject } of pending.values()) reject(Error('Codex connection closed'))
    pending.clear()
    stopped = terminate(child)
  }
  signal.addEventListener('abort', close, { once: true })
  child.once('error', close)
  child.once('close', close)
  const write = (obj) => child.stdin.write(JSON.stringify(obj) + '\n')
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.method && msg.id != null) {
      write({ id: msg.id, error: { code: -32601, message: 'Not supported' } })
      return
    }
    const key = msg.method ?? msg.id
    const p = pending.get(key)
    if (!p || (p.match && !p.match(msg.params))) return
    pending.delete(key)
    if (msg.error) p.reject(Error('Codex rejected request'))
    else p.resolve(msg.params ?? msg.result)
  })
  function wait(key, match) {
    const p = new Promise((resolve, reject) => {
      if (closed) reject(Error('Closed'))
      else pending.set(key, { resolve, reject, match })
    })
    p.catch(() => {})
    return p
  }
  function call(method, params = {}) {
    const id = ++seq
    const promise = wait(id)
    write({ method, params, id })
    return promise
  }
  try {
    await call('initialize', {
      clientInfo: { name: 'code_from_telegram', version: '1.0.0', title: 'Code from Telegram' },
    })
    write({ method: 'initialized' })
    return await action(call, wait)
  } finally {
    signal.removeEventListener('abort', close)
    lines.close()
    close()
    await stopped
    let deadline
    await Promise.race([
      exited,
      new Promise((resolve) => {
        deadline = setTimeout(resolve, 2000)
      }),
    ])
    clearTimeout(deadline)
  }
}

export function compact({ workspace, home, id, mode, model, signal }) {
  if (!home || !id) throw Error('Missing bot home or session')
  return rpc(
    workspace,
    home,
    async (call, wait) => {
      await call('thread/resume', {
        threadId: id,
        cwd: workspace,
        model,
        sandbox: mode,
        approvalPolicy: 'never',
        excludeTurns: true,
      })
      const done = wait('turn/completed', (p) => p.threadId === id)
      await call('thread/compact/start', { threadId: id })
      if ((await done).turn.status !== 'completed') throw Error('Compaction failed')
      return 'Context compacted.'
    },
    signal,
  )
}
