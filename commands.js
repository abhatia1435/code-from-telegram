import { randomBytes } from 'node:crypto'

export const help = [
  '/new [name] · /sessions · /use 2 · /rename name',
  '/archive [number] · /archived · /restore 2 · /delete [number]',
  '/search words · /compact · /model · /effort',
  '/ask question · /status · /queue · /stop · /usage · /health',
  '/connect in group · /disconnect in DM',
  'DM only · /desktop · /download filename · /login · /logout',
  '/login browser opens the host browser. /login device requests a code.',
  'Mention me or reply to me in groups. Send photos, text files or documents directly.',
].join('\n')

export const button = (text, cmd) => ({ text, callback_data: cmd })
export const title = (name) => name.replace(/\s+/g, ' ').trim().slice(0, 64)
export const commands = new Set([
  'new',
  'use',
  'rename',
  'sessions',
  'archived',
  'archive',
  'restore',
  'delete',
  'confirm',
  'search',
  'model',
  'effort',
  'desktop',
])

export async function manage({ cmd, arg, state, room, store, reply, svc, direct, blocked }) {
  const { list, active } = state
  const save = () => store.write(room, state)
  const current = list[active - 1]
  if (['sessions', 'archived', 'search'].includes(cmd)) {
    const query = cmd === 'search' ? arg.toLowerCase() : ''
    if (cmd === 'search' && !query) return reply('Use /search words.')
    const hits = query ? store.search(room, query) : new Set()
    const entries = list
      .map((s, i) => s && { ...s, n: i + 1 })
      .reverse()
      .filter(
        (s) =>
          s &&
          (query
            ? s.name.toLowerCase().includes(query) || hits.has(s.n)
            : Boolean(s.archived) === (cmd === 'archived')),
      )
    if (!entries.length) return reply('No matching sessions.')
    const page = query ? 1 : Number(arg || 1)
    if (!Number.isInteger(page) || page < 1 || page > Math.ceil(entries.length / 8))
      return reply('Invalid page.')
    const rows = entries.slice((page - 1) * 8, page * 8)
    const labels = rows.map(
      (s) => (s.n === active ? '* ' : '') + s.n + ' · ' + s.name + (s.archived ? ' (archived)' : ''),
    )
    const keys = rows.map((s, i) => [
      button(
        (s.archived ? 'Restore ' : '') + labels[i].slice(0, 50),
        (s.archived ? '/restore ' : '/use ') + s.n,
      ),
    ])
    const nav = []
    if (page > 1) nav.push(button('Previous', '/' + cmd + ' ' + (page - 1)))
    if (!query && page * 8 < entries.length) nav.push(button('Next', '/' + cmd + ' ' + (page + 1)))
    if (nav.length) keys.push(nav)
    return reply(
      labels.join('\n') + (query && entries.length > 8 ? '\nShowing newest 8 of ' + entries.length : ''),
      keys,
    )
  }
  if (blocked) return reply('Busy. Wait or use /stop and /queue clear.')
  if (cmd === 'new' || cmd === 'desktop') {
    if (cmd === 'desktop' && !direct) return reply('Desktop copies require a DM.')
    const session =
      cmd === 'desktop'
        ? { snapshot: await svc.snapshot(), name: 'Desktop copy' }
        : { name: title(arg) || 'Session ' + (list.length + 1) }
    session.model = state.model
    session.effort = state.effort
    state.active = list.push(session)
    save()
    return reply('Started session ' + state.active + ' · ' + session.name)
  }
  if (cmd === 'model' || cmd === 'effort') {
    const models = await svc.models()
    const target = current || state
    const model = target.model || state.model || svc.model
    const options =
      cmd === 'model' ? models.map((m) => m.name) : models.find((m) => m.name === model)?.efforts || []
    if (!options.includes(arg))
      return reply(
        'Current ' + cmd + ' · ' + (cmd === 'model' ? model || 'default' : target.effort || 'default'),
        options.map((x) => [button(x, '/' + cmd + ' ' + x)]),
      )
    target[cmd] = arg
    if (cmd === 'model') delete target.effort
    save()
    return reply(cmd + ' set to ' + arg)
  }
  const n = cmd === 'rename' ? active : cmd === 'confirm' ? state.pending?.n : Number(arg || active)
  const item = list[n - 1]
  if (!Number.isSafeInteger(n) || !item) return reply('Choose an existing session number.')
  if (cmd === 'delete') {
    const token = randomBytes(10).toString('hex')
    state.pending = { n, token, expires: Date.now() + 120000 }
    save()
    return reply(
      'Remove ' + n + ' · ' + item.name + ' and its local search history? Codex records remain.',
      [[button('Confirm removal', '/confirm ' + token), button('Keep', '/sessions')]],
    )
  }
  if (cmd === 'confirm') {
    if (state.pending.token !== arg || Date.now() > state.pending.expires)
      return reply('Confirmation expired.')
    list[n - 1] = null
    store.erase(room, n)
    if (active === n) state.active = 0
    delete state.pending
  } else if (cmd === 'rename') {
    if (!title(arg)) return reply('Use /rename name.')
    item.name = title(arg)
  } else if (cmd === 'archive') {
    item.archived = true
    if (active === n) state.active = 0
  } else {
    if (item.archived && cmd !== 'restore') return reply('Use /restore ' + n)
    item.archived = false
    state.active = n
  }
  save()
  return reply(
    { confirm: 'Removed', rename: 'Renamed', archive: 'Archived', restore: 'Restored', use: 'Using' }[
      cmd
    ] +
      ' session ' +
      n +
      ' · ' +
      item.name,
  )
}
