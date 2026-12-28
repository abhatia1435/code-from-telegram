import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { poll } from './src/telegram/poll.js'
import { settings } from './src/projects/team.js'
import { projects } from './src/projects/projects.js'
import { bridge } from './src/app/bridge.js'
import { sessions } from './src/storage/storage.js'
import { InputError } from './src/app/errors.js'
import { exportFile, maxBytes, sendExport } from './src/telegram/attachments.js'
import { usageNotifier } from './src/accounts/usage.js'
import { commandList, basicCommands } from './src/telegram/ui.js'
import { telegram, callbackMessage } from './src/telegram/telegram.js'
import { nativeTargets } from './src/providers/native.js'
import { accounts } from './src/accounts/accounts.js'
import { createTaskRunner } from './src/app/task-runner.js'
import { runtime, verifyTelegram } from './src/runtime.js'

const env = process.env
const { home, token, owner, botId, group, workspace, mode, model, outbox } = runtime()

let recordHealth
const base = 'https://api.telegram.org/'
async function api(method, params = {}, signal = AbortSignal.timeout(45000)) {
  const response = await fetch(base + 'bot' + token + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal,
  })
  const data = await response.json()
  if (!data.ok)
    throw Object.assign(Error(method + ' failed (' + response.status + ')'), {
      telegramCode: data.error_code || response.status,
      retryAfter: data.parameters?.retry_after,
      missing: /message to edit not found|message can't be edited/i.test(
        data.description || '',
      ),
      unchanged: data.description?.includes('message is not modified'),
    })
  if (
    method === 'sendMessage' &&
    params.chat_id === owner &&
    params.text?.startsWith('Host health')
  )
    recordHealth?.({ lastHealthReply: Date.now() })
  return data.result
}

async function download(name) {
  const file = await exportFile(outbox, name)
  return sendExport(token, owner, name, file)
}

const { send, progress } = telegram(api)

const run = createTaskRunner({
  workspace,
  mode,
  outbox,
  api,
  sendImage: (name, file, displayName = name, signal) => sendExport(token, owner, displayName, file, true, undefined, signal),
  sendFile: (name, file, signal) => sendExport(token, owner, name, file, false, undefined, signal),
  whisperPython: env.WHISPER_PYTHON,
  async downloadFile(file, signal) {
    const meta = await api('getFile', { file_id: file.file_id }, signal)
    if (!meta.file_size || meta.file_size > maxBytes)
      throw new InputError('Send a file under 12 MiB.')
    const response = await fetch(base + 'file/bot' + token + '/' + meta.file_path, { signal })
    if (!response.ok) throw Error('Download failed')
    return new Uint8Array(await response.arrayBuffer())
  },
})

export async function main() {
  const me = await verifyTelegram({ token, botId })
  await mkdir(home, { recursive: true, mode: 0o700 })
  const store = sessions(join(home, me.id + '-' + owner + '.sqlite'))
  await mkdir(outbox, { recursive: true })
  await mkdir(join(home, 'codex'), { recursive: true, mode: 0o700 })
  const labels = JSON.parse(env.CODEX_ACCOUNT_LABELS || '{}')
  delete env.CODEX_ACCOUNT_LABELS
  const svc = accounts({
    labels,
    native: nativeTargets(),
    openModel: env.OPENCODE_MODEL,
    claudeModel: env.CLAUDE_OPENCODE_MODEL,
    geminiModel: env.GEMINI_OPENCODE_MODEL,
    store,
    root: home,
    workspace,
    mode,
    model,
    notify: usageNotifier(api, owner),
  })
  svc.projects = projects(
    workspace,
    env.PROJECTS,
    undefined,
    JSON.parse(env.EXTERNAL_PROJECTS || '[]'),
  )
  svc.teamFor = (project) => settings(store, svc.namespace(), project)
  svc.checks = JSON.parse(env.PROJECT_CHECKS || '{}')
  svc.drafts = JSON.parse(env.GITHUB_DRAFTS || '{}')
  svc.checkImages = { outbox, send: (name, file, displayName = name, signal) => sendExport(token, owner, displayName, file, true, undefined, signal) }
  await svc.refresh()
  svc.setCommands = async (view) =>
    api('setMyCommands', {
      commands: view === 'advanced' ? commandList : basicCommands,
      scope: { type: 'chat', chat_id: owner },
    }).catch(() => console.error('Command registration failed.'))
  const directState = store.read(svc.namespace() + '/' + owner + '/0')
  const active = directState.list?.[directState.active - 1]
  await svc.setCommands(
    directState.views?.[active ? active.project || 'default' : directState.project || 'default'],
  )
  const monitor = () => svc.monitor().catch(() => console.error('Usage check failed.'))
  const monitorTimer = setInterval(monitor, 300000)
  void monitor()
  const handle = bridge({ owner, group, me, store, run, send, mode, svc, progress, download })
  let stopping = false
  const shutdown = () => {
    if (stopping) return
    stopping = true
    clearInterval(monitorTimer)
    handle.shutdown()
    // Cancellation persists final replies for the next host before exiting.
    setTimeout(() => process.exit(0), 3000).unref()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  console.log('Polling @' + me.username + ' · ' + mode + ' · ' + workspace)
  const health = store.read('telegram-health')
  function record(event) {
    if (event.failedAt) health.failures = (health.failures || 0) + 1
    Object.assign(health, event)
    store.write('telegram-health', health)
  }
  recordHealth = record
  const hostHealth = svc.health
  svc.health = async () =>
    (await hostHealth()) +
    '\nTelegram poll: ' +
    (health.lastPoll
      ? Math.floor((Date.now() - health.lastPoll) / 1000) + 's ago'
      : 'starting') +
    (health.failures
      ? '\nFailures: ' + health.failures + ' · ' + (health.lastError || 'unknown')
      : '')
  let offset = store.read('telegram-offset').next
  for (; !stopping;) {
    try {
      const updates = await poll(api, offset, record)
      if (stopping) break
      for (const update of updates) {
        offset = update.update_id + 1
        store.write('telegram-offset', { next: offset })
        const q = update.callback_query
        if (q) void api('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {})
        const m = q ? callbackMessage(q, owner, botId) : update.message
        if (m)
          void handle(m).catch(() => {
            if (m.from?.id === owner)
              void send(
                m,
                m.text?.startsWith('/login')
                  ? 'Sign-in failed or expired. Use /login browser with the bot PC available. /login device requires device-code access.'
                  : 'Operation failed. Check /health or try again.',
              ).catch(() => {})
          })
      }
    } catch (error) {
      console.error(error.message + '. Retrying in 5s.')
      await sleep(5000)
    }
  }
}
if (import.meta.main)
  main().catch(() => {
    console.error('Startup failed. Check Telegram token, network and local storage.')
    process.exitCode = 1
  })
