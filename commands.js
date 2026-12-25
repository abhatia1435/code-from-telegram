import { randomBytes } from 'node:crypto'

import { btn as button, back, panel, strong, code } from './ui.js'
export const help = [
  '**Quick guide**',
  '',
  '**Conversations**',
  '/new name   /sessions   /use 2',
  '/rename name   /search words',
  '/archive   /archived   /restore 2   /delete',
  '',
  '**Work**',
  '/provider   /workflow   /accounts',
  '/model   /effort   /compact',
  '/queue   /stop   /usage   /health',
  '',
  '**Private chat**',
  '/desktop   /download filename',
  '/login browser   /login device   /logout',
  '',
  '**Groups**',
  'Send /connect in a group. Mention me or reply with /ask. Use /disconnect in private.',
].join('\n')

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

export async function manage({ cmd, arg, state, room, store, reply, svc, direct, mode, blocked }) {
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
    if (!entries.length)
      return reply('**Conversations**\n\nNo matching conversations yet.', [
        [button('New chat', '/new', 'primary'), button('Sessions', '/sessions')],
        back,
      ])
    const page = query ? 1 : Number(arg || 1)
    if (!Number.isInteger(page) || page < 1 || page > Math.ceil(entries.length / 8))
      return reply('Invalid page.')
    const rows = entries.slice((page - 1) * 8, page * 8)
    const keys = rows.map((s) => [
      button(
        (s.archived ? 'Restore  ' : s.n === active ? '✓  ' : '') +
          s.n +
          '   ' +
          (s.name === 'Desktop copy' ? 'Desktop conversation' : s.name.slice(0, 44)),
        (s.archived ? '/restore ' : '/use ') + s.n,
        s.n === active ? 'success' : undefined,
      ),
    ])
    const nav = []
    if (page > 1) nav.push(button('Previous', '/' + cmd + ' ' + (page - 1)))
    if (!query && page * 8 < entries.length) nav.push(button('Next', '/' + cmd + ' ' + (page + 1)))
    if (nav.length) keys.push(nav)
    keys.push(
      [
        button('New chat', '/new'),
        button(
          cmd === 'archived' ? 'Sessions' : 'Archived',
          cmd === 'archived' ? '/sessions' : '/archived',
        ),
      ],
      back,
    )
    const heading = query
      ? 'Search results'
      : cmd === 'archived'
        ? 'Archived chats'
        : 'Conversations'
    return reply(
      strong(heading) +
        '\n\n' +
        (current
          ? 'Active   ' +
            strong(current.name === 'Desktop copy' ? 'Desktop conversation' : current.name) +
            '\n'
          : '') +
        (query
          ? 'Showing ' + rows.length + ' of ' + entries.length
          : 'Page ' + page + ' of ' + Math.ceil(entries.length / 8)),
      keys,
    )
  }
  if (blocked) return reply('Busy. Wait or use /stop and /queue clear.')
  if (cmd === 'new' || cmd === 'desktop') {
    if (cmd === 'desktop' && !direct) return reply('Desktop copies require a DM.')
    const session =
      cmd === 'desktop'
        ? { snapshot: await svc.snapshot(), name: 'Desktop conversation' }
        : { name: title(arg) || 'New conversation' }
    session.account = state.account
    if (!state.account && cmd === 'new' && svc?.openModel && !svc.profile())
      session.provider = 'opencode'
    if (cmd === 'new' && state.provider) {
      session.provider = state.provider
      session.agent = state.agent
    }
    session.model = state.model
    session.effort = state.effort
    state.active = list.push(session)
    save()
    return reply(...panel({ state, svc, mode, direct, heading: 'New chat' }))
  }
  if (cmd === 'model' || cmd === 'effort') {
    if ((current || state).provider === 'opencode')
      return reply(
        'OpenCode uses ' +
          code(
            (current || state).agent
              ? svc.modelsByAgent?.[(current || state).agent]
              : svc.openModel,
          ) +
          '. Change the model on the host.',
        [back],
      )
    const models = await (svc.select?.((current || state).account) || svc).models()
    const target = current || state
    const model = target.model || state.model || svc.select?.(target.account)?.model || svc.model
    const options =
      cmd === 'model'
        ? models.map((m) => m.name)
        : models.find((m) => m.name === model)?.efforts || []
    if (!options.includes(arg))
      return reply(
        strong(cmd === 'model' ? 'Choose a model' : 'Reasoning effort') +
          '\n\nCurrent   ' +
          code(cmd === 'model' ? model || 'default' : target.effort || 'auto'),
        [
          ...options.map((x) => [
            button(
              (x === (cmd === 'model' ? model : target.effort) ? '✓  ' : '') + x,
              '/' + cmd + ' ' + x,
            ),
          ]),
          back,
        ],
      )
    target[cmd] = arg
    if (cmd === 'model') delete target.effort
    save()
    return reply(...panel({ state, svc, mode, direct }))
  }
  const n = cmd === 'rename' ? active : cmd === 'confirm' ? state.pending?.n : Number(arg || active)
  const item = list[n - 1]
  if (!Number.isSafeInteger(n) || !item) return reply('Choose an existing session number.')
  if (cmd === 'delete') {
    const token = randomBytes(10).toString('hex')
    state.pending = { n, token, expires: Date.now() + 120000 }
    save()
    return reply(
      '**Delete this conversation?**\n\n' +
        strong(item.name) +
        ' and its search history will be removed. Codex keeps its own records.',
      [[button('Delete chat', '/confirm ' + token, 'danger'), button('Keep', '/keep')]],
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
    ...panel({
      state,
      svc,
      mode,
      direct,
      heading: ['archive', 'confirm'].includes(cmd)
        ? undefined
        : cmd === 'rename'
          ? 'Chat renamed'
          : 'Chat selected',
    }),
  )
}
