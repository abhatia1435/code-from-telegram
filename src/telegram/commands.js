import { createSession } from '../projects/projects.js'
import { effective, providerLabel, nativeProvider } from '../storage/sessions.js'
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
  '/team   /brief   /auto   /plan   /research   /discovery',
  '/proposal   /memory   /remember   /forget',
  '/project   /worktree   /changes   /topic   /topics   /link',
  '/fresh   Restart the current inspection thread',
  '/provider   /workflow   /accounts',
  '/model   /effort   /compact',
  '/budget   /queue   /history   /pause   /resume   /stop   /stopall   /usage   /health',
  '',
  '**Private chat**',
  '/desktop   /download filename',
  '/login browser   /login device   /logout',
  '',
  '**Groups**',
  'Send /connect in a group. In a project topic, use /link to continue a saved DM conversation. Linked topics accept your normal messages. Elsewhere, mention me or reply with /ask. Use /groups in private to approve more groups or disconnect one.',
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

export async function manage({
  cmd,
  arg,
  state,
  room,
  store,
  reply,
  svc,
  direct,
  mode,
  blocked,
  taskStatus,
  changeSetting,
}) {
  const { list, active } = state
  const before = structuredClone(state)
  const save = () => store.saveChanges(room, before, state)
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
          (s.name === 'Desktop copy' ? 'Desktop conversation' : s.name.slice(0, 44)) +
          (taskStatus ? ' · ' + taskStatus(s.n) : ''),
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
  const targetNumber = ['archive', 'delete'].includes(cmd)
    ? Number(arg || active)
    : cmd === 'confirm'
      ? state.pending?.n
      : active
  if (
    !['new', 'desktop', 'use', 'restore', 'model', 'effort', 'rename'].includes(cmd) &&
    (typeof blocked === 'function' ? blocked(targetNumber) : blocked)
  )
    return reply('Busy. Wait or use /stop and /queue clear.')
  if (cmd === 'new' || cmd === 'desktop') {
    if (cmd === 'desktop' && !direct) return reply('Desktop copies require a DM.')
    const session =
      cmd === 'desktop'
        ? { snapshot: await svc.snapshot(), name: 'Desktop conversation' }
        : { name: title(arg) || 'New conversation' }
    // A DM follows the selected project. Forum topics keep their pinned project.
    if (direct && cmd === 'new' && current) state.project = current.project
    state.active = list.push(createSession(state, svc, session))
    save()
    return reply(...panel({ state, svc, mode, direct, heading: 'New chat' }))
  }
  if (cmd === 'model' || cmd === 'effort') {
    const update = mutate => {
      if (changeSetting) return changeSetting(mutate)
      mutate(current || state)
      save()
      return reply(...panel({ state, svc, mode, direct }))
    }
    const selected = current || state,
      p = selected.provider
    if (nativeProvider(p)) {
      const models = svc.native?.[p]?.models
      if (!models) return reply('Choose an installed agent with /provider.', [back])
      if (cmd === 'effort')
        return reply('Reasoning is managed by ' + providerLabel(p, svc) + '.', [back])
      const active = selected.nativeModels?.[p] || models[0]
      if (!models.includes(arg))
        return reply('Choose a ' + providerLabel(p, svc) + ' model', [
          ...models.map((m) => [button((active === m ? '✓ ' : '') + m, '/model ' + m)]),
          back,
        ])
      return update(target => { target.nativeModels = { ...target.nativeModels, [p]: arg } })
    }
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
    const model = effective(target, svc).model
    const options =
      cmd === 'model'
        ? models.map((m) => m.name)
        : ['auto', ...(models.find((m) => m.name === model)?.efforts || [])]
    if (!options.includes(arg))
      return reply(
        strong(cmd === 'model' ? 'Choose a model' : 'Reasoning effort') +
          '\n\nCurrent   ' +
          code(cmd === 'model' ? model || 'default' : target.effort || 'auto'),
        [
          ...options.map((x) => [
            button(
              (x === (cmd === 'model' ? model : target.effort || 'auto') ? '✓  ' : '') + x,
              '/' + cmd + ' ' + x,
            ),
          ]),
          back,
        ],
      )
    return update(target => {
      target[cmd] = arg
      if (cmd === 'model' || arg === 'auto') delete target.effort
    })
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
    if (direct) state.project = item.project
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
