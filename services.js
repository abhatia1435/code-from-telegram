import { browserLogin, rpc } from './codex.js'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { freemem, totalmem } from 'node:os'
import { statfsSync } from 'node:fs'

export function limits(data) {
  const bucket = data.rateLimitsByLimitId?.codex ?? data.rateLimits
  return ['primary', 'secondary'].flatMap((key) => {
    const w = bucket?.[key]
    if (!Number.isFinite(w?.usedPercent)) return []
    const mins = w.windowDurationMins
    const label = mins
      ? mins % 1440 === 0
        ? mins / 1440 + 'd'
        : mins % 60 === 0
          ? mins / 60 + 'h'
          : mins + 'm'
      : key
    const left = Math.max(0, 100 - w.usedPercent)
    const reset = w.resetsAt
    const when = reset
      ? new Date(reset * 1000).toLocaleString('en-IN', {
          timeZone: 'UTC',
          day: 'numeric',
          month: 'short',
          hour: 'numeric',
          minute: '2-digit',
        }) + ' UTC'
      : 'unknown'
    return [{ key, left, reset, text: label + ' · ' + left + '% left · resets ' + when }]
  })
}

export async function alerts(rows, state, notify) {
  for (const { key, left, reset, text } of rows) {
    const prior = state[key]
    const same = prior && prior.reset === reset
    const level = left <= 5 ? 5 : left <= 10 ? 10 : 0
    if (level && (!same || !prior.level || level < prior.level)) {
      await notify(
        'Codex limit warning\n' +
          text +
          '\nUse /usage to check again. After reset, resend any unfinished request.',
      )
    } else if (left > 10 && prior?.level && (!same || !reset)) {
      await notify('Codex capacity available again\n' + text + '\nYou can continue.')
    }
    state[key] = {
      reset,
      level: same && reset && prior.level ? Math.min(prior.level, level || 10) : level,
    }
  }
}

export function services({ store, root, workspace, mode, model, notify, slot = 'main' }) {
  const configuredModel = model
  let profile
  let changing = false,
    checking
  const home = () => join(root, 'codex')
  const call = (method) => rpc(workspace, home(), (send) => send(method))
  async function refresh() {
    const { account } = await call('account/read')
    profile = account?.email
      ? createHash('sha256').update(account.email.toLowerCase()).digest('hex')
      : undefined
    model = configuredModel
    if (profile && !model) {
      const catalog = await call('model/list').catch(() => null)
      model = catalog?.data.find((entry) => entry.isDefault && !entry.hidden)?.model
    }
    return Boolean(profile)
  }
  async function check() {
    if (!profile || changing) return 'Sign in with /login in DM.'
    if (checking) return checking
    const key = 'limits/' + (slot === 'main' ? '' : slot + '/') + profile
    checking = (async () => {
      const rows = limits(await call('account/rateLimits/read'))
      const state = store.read(key)
      try {
        await alerts(rows, state, notify)
      } catch {
        console.error('Alert delivery failed. Start the bot in DM.')
      } finally {
        store.write(key, state)
      }
      return rows.map((r) => r.text).join('\n') || 'No limits reported.'
    })()
    try {
      return await checking
    } finally {
      checking = null
    }
  }
  return {
    home,
    workspace,
    check,
    get model() {
      return model
    },
    refresh,
    profile: () => profile,
    busy: () => changing,
    models: async () =>
      (await call('model/list')).data
        .filter((x) => !x.hidden)
        .map((x) => ({
          name: x.model,
          efforts: x.supportedReasoningEfforts.map((y) => y.reasoningEffort),
        })),
    snapshot: async () => JSON.parse(await readFile(join(root, 'desktop.json'), 'utf8')),
    health: async () => {
      const disk = statfsSync(workspace)
      const gb = (n) => (n / 2 ** 30).toFixed(1)
      const account = await call('account/read').catch(() => null)
      return [
        'Bridge up ' + Math.floor(process.uptime() / 60) + ' min',
        'Free RAM ' +
          gb(freemem()) +
          ' / ' +
          gb(totalmem()) +
          ' GiB · disk ' +
          gb(disk.bavail * disk.bsize) +
          ' GiB free',
        'Codex ' +
          (account?.account?.type || 'unavailable') +
          ' · ' +
          (profile ? 'isolated login' : 'signed out'),
      ].join('\n')
    },
    async switchAccount(login, reply, method = 'device') {
      if (changing) return reply('Account change already running.')
      if (!login && !profile) return reply('Already signed out.')
      if (login && profile) return reply('Use /logout before switching bot accounts.')
      changing = true
      try {
        if (login && method === 'browser') {
          await reply(
            'Finish sign-in in the browser on the bot PC. Select your intended workspace there.',
          )
          await browserLogin(workspace, home())
        } else if (login) {
          await rpc(
            workspace,
            home(),
            async (send, wait) => {
              const result = wait('account/login/completed')
              const auth = await send('account/login/start', { type: 'chatgptDeviceCode' })
              if (!auth.userCode || !auth.verificationUrl?.startsWith('https://'))
                throw Error('Login unavailable')
              await reply(
                'Sign in for this bot only. Keep this code private.\n' +
                  auth.verificationUrl +
                  '\n' +
                  auth.userCode,
              )
              const done = await result
              if (!done.success || done.loginId !== auth.loginId) throw Error('Login failed')
            },
            AbortSignal.timeout(900000),
          )
        } else {
          await call('account/logout')
          profile = undefined
        }

        if (login && !(await refresh())) throw Error('Account unavailable')
        return reply(
          profile
            ? 'Bot login active. Try /usage, /new or /desktop.'
            : 'Bot signed out. Desktop unchanged.',
        )
      } finally {
        changing = false
      }
    },
  }
}
