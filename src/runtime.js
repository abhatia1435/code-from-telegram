import { appRoot } from './paths.js'
import { homedir } from 'node:os'
import { join, resolve, isAbsolute } from 'node:path'
import { mkdirSync, statSync } from 'node:fs'
import pkg from '../package.json' with { type: 'json' }

export function dataHome(env = process.env) {
  if (env.CFT_HOME && !isAbsolute(env.CFT_HOME)) throw Error('CFT_HOME must be absolute')
  return env.CFT_HOME || join(homedir(), '.' + pkg.name)
}

export function identity(env) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim()
  const botId = Number(env.TELEGRAM_BOT_ID || token?.split(':')[0])
  const owner = Number(env.TELEGRAM_OWNER_ID)
  const group = Number(env.TELEGRAM_GROUP_ID || 0)
  if (
    !/^[1-9]\d*:[\w-]{25,}$/.test(token) ||
    !Number.isSafeInteger(botId) ||
    String(botId) !== token.split(':')[0]
  )
    throw Error('Check the BotFather token and bot ID.')
  if (!Number.isSafeInteger(owner) || owner <= 0)
    throw Error('Use a positive numeric Telegram owner ID.')
  if (!Number.isSafeInteger(group) || group > 0)
    throw Error('Use a negative Telegram group ID or leave it empty.')
  return { token, botId, owner, group }
}

export function runtime({ defaultMode = 'read-only', defaultWorkspace = '.', defaultModel } = {}) {
  const env = process.env
  const home = dataHome(env)
  try {
    process.loadEnvFile(join(home, '.env'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw Error('Cannot load the bot configuration.')
  }
  const account = identity(env)
  delete env.TELEGRAM_BOT_TOKEN
  const mode = env.ACCESS || (env.CFT_HOME ? 'read-only' : defaultMode)
  if (!['read-only', 'workspace-write', 'confirm-full', 'danger-full-access'].includes(mode))
    throw Error('Invalid ACCESS setting.')
  const workspace = resolve(
    env.WORKSPACE || (env.CFT_HOME ? join(home, 'workspace') : defaultWorkspace),
  )
  const outbox = env.CFT_HOME ? join(home, 'outbox') : join(appRoot, 'outbox')
  if (!env.WORKSPACE && env.CFT_HOME) mkdirSync(workspace, { recursive: true, mode: 0o700 })
  if (!statSync(workspace, { throwIfNoEntry: false })?.isDirectory())
    throw Error('Workspace folder not found.')
  return { ...account, home, mode, workspace, outbox, model: env.MODEL || defaultModel }
}

export async function verifyTelegram(account, request = fetch) {
  async function call(method) {
    try {
      const r = await request('https://api.telegram.org/bot' + account.token + '/' + method, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      })
      const data = await r.json()
      if (data.ok && data.result) return data.result
    } catch {
      /* A fetch error can contain the full token-bearing URL. */
    }
    throw Error('Telegram verification failed. Check your connection and bot token.')
  }
  const me = await call('getMe')
  if (!me.is_bot || me.id !== account.botId) throw Error('Bot identity mismatch.')
  if ((await call('getWebhookInfo')).url)
    throw Error('A webhook is active. Use a dedicated Telegram bot.')
  return me
}
