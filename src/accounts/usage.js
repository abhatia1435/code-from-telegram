import { btn, strong, render } from '../telegram/ui.js'
import { alerts } from './services.js'

export function usageNotifier(api, owner) {
  return async (text, keys, id) => {
    const data = { chat_id: owner, ...render(text)[0], reply_markup: { inline_keyboard: keys } }
    if (id) {
      try {
        return await api('editMessageText', { ...data, message_id: id })
      } catch (error) {
        if (error.unchanged) return { message_id: id }
        // A timeout does not mean the previous message disappeared.
        if (!error.missing) throw error
      }
    }
    return api('sendMessage', { ...data, disable_notification: true })
  }
}

function bar(row, details) {
  const raw = row.label || row.text.split(' · ')[0]
  const label = raw === '7d' ? 'Week' : raw
  const count = Math.round(row.left / 10)
  const meter =
    label.padEnd(5) +
    ' ' +
    ('▰'.repeat(count) + '▱'.repeat(10 - count)) +
    ' ' +
    String(row.left).padStart(3) +
    '%'
  const when = row.when || row.text.split('resets ')[1] || 'unknown'
  return '`' + meter + '`' + (details ? '\nResets ' + when : '')
}

export async function accountInfo(s, details = false, showPlan = true) {
  if (!s.profile()) return { text: 'Signed out' }
  const rows = s.usage ? await s.usage().catch(() => []) : []
  if (!rows.length)
    return {
      text: s.usage
        ? 'Limits unavailable'
        : await s.check().catch(() => 'Usage temporarily unavailable'),
    }
  const plan = details && showPlan ? s.plan?.() : null
  return {
    text:
      (plan ? plan + '\n\n' : '') + rows.map((r) => bar(r, details)).join(details ? '\n\n' : '\n'),
    left: Math.min(...rows.map((r) => r.left)),
  }
}

export function createMonitor(slots, store, notify, label = (name) => name) {
  let monitoring
  async function scan() {
    const preferences = store.read('usage-alerts')
    if (preferences.enabled === false) return
    const snapshot = await Promise.all(
      [...slots].map(async ([name, s]) => {
        const profile = s.profile()
        if (!profile || s.busy()) return
        const rows = await s.usage().catch(() => [])
        if (!rows.length || s.profile() !== profile) return
        const key = 'limits/' + (name === 'main' ? '' : name + '/') + profile
        const state = store.read(key)
        const events = []
        await alerts(rows, state, (_, row) => events.push(row), preferences)
        return { key, state, events, name, rows }
      }),
    )
    const checks = snapshot.filter(Boolean)
    if (store.read('usage-alerts').enabled === false) return
    const triggered = checks.filter((c) => c.events.length)
    if (triggered.length) {
      const text = [
        '**Codex usage alert**',
        ...triggered.map(({ name, rows, events }) => {
          const brief = rows
            .map((r) => (r.label === '7d' ? 'Week' : r.label || r.key) + ' ' + r.left + '%')
            .join('   ·   ')
          const times = events
            .filter((e) => e.low)
            .map((e) => (e.label || e.key) + ' resets ' + (e.when || 'unknown'))
          return [strong(label(name)) + '   ' + brief, ...times].join('\n')
        }),
      ].join('\n\n')
      await notify(
        text,
        [[btn('Accounts', '/balance'), btn('Alerts', '/tune')]],
      )
    }
    for (const { key, state } of checks) store.write(key, state)
  }
  function monitor() {
    if (!monitoring)
      monitoring = scan().finally(() => {
        monitoring = undefined
      })
    return monitoring
  }

  return monitor
}
