import { btn, back, strong } from './ui.js'

export function groups(store, fixed) {
  const state = store.read('binding')
  const ids = new Set(fixed ? [fixed] : state.ids || (state.id ? [state.id] : []))
  const names = state.names || {}
  const pending = state.pending || {}
  const save = () => store.write('binding', { id: [...ids][0], ids: [...ids], names, pending })
  function list(reply) {
    const rows = [...ids].map((id) => [
      btn('Remove ' + (names[id] || id), '/disconnect ' + id, 'danger'),
    ])
    for (const [id, request] of Object.entries(pending)) {
      if (request.until > Date.now())
        rows.push([btn('Allow ' + request.name + ' (' + id + ')', '/allowgroup ' + id)])
    }
    return reply(
      '**Allowed groups**\n\n' +
        ([...ids].map((id) => strong(names[id] || 'Group') + '   ' + id).join('\n') ||
          'No groups yet.') +
        (fixed
          ? '\n\nManaged with TELEGRAM_GROUP_ID on the host.'
          : '\n\nSend /connect in a group. Approve additional groups here within ten minutes. Only your messages can start work.'),
      fixed ? [back] : [...rows, back],
    )
  }
  function connect(chat, reply) {
    if (fixed && fixed !== chat.id) return reply('The host allows a different group.')
    if (ids.has(chat.id)) return reply('Already connected.')
    const name = (chat.title || String(chat.id)).replace(/[\r\n]/g, ' ').slice(0, 36)
    if (ids.size) {
      for (const [id, request] of Object.entries(pending))
        if (request.until <= Date.now()) delete pending[id]
      pending[chat.id] = { name, until: Date.now() + 600000 }
      save()
      return reply('Open /groups in private chat to approve this group (' + chat.id + ').')
    }
    ids.add(chat.id)
    names[chat.id] = name
    save()
    return reply('Group connected. Only the owner can send requests.')
  }
  function manage(cmd, arg, reply, queue) {
    if (cmd === 'groups' || fixed) return list(reply)
    const id = arg ? Number(arg) : ids.size === 1 ? [...ids][0] : undefined
    if (cmd === 'allowgroup') {
      if (!arg || !pending[id] || pending[id].until <= Date.now())
        return reply('Request expired. Send /connect in the group again.')
      ids.add(id)
      names[id] = pending[id].name
      delete pending[id]
      save()
      return list(reply)
    }
    if (!ids.has(id)) return list(reply)
    const matches = (job) => !job.direct && job.message.chat.id === id
    if (queue.current && matches(queue.current)) queue.current.controller.abort()
    queue.clear(matches)
    ids.delete(id)
    delete names[id]
    save()
    return reply('Group disconnected. Sessions remain saved.', [[btn('Groups', '/groups')], back])
  }
  return { ids, connect, manage }
}
