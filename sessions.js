import { randomUUID } from 'node:crypto'

export function identify(session) {
  if (!session) return
  session.uid ||= randomUUID()
  session.threads ||= {}
  // Old builds used id for a Codex thread, never a Telegram conversation.
  if (session.id && !session.threads['codex:main']) session.threads['codex:main'] = session.id
}

export function upgrade(db) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const write = db.prepare('UPDATE rooms SET state=? WHERE room=?')
    for (const { room, state } of db
      .prepare("SELECT room,state FROM rooms WHERE room GLOB '*/*/*'")
      .all()) {
      if (!/^[^/]+\/-?\d+\/\d+$/.test(room)) continue
      const data = JSON.parse(state)
      if (!data.list?.some((s) => s && !s.uid)) continue
      data.list.forEach(identify)
      write.run(JSON.stringify(data), room)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function route(session, svc) {
  const provider = session.provider || 'codex'
  const account = session.account || 'main'
  const identity = svc?.select?.(account)?.profile()
  const own = account === 'main' && identity === svc?.namespace?.()
  const alias = provider === 'opencode' ? session.agent : undefined
  const openModel = alias ? svc?.modelsByAgent?.[alias] : svc?.openModel
  const key =
    provider === 'codex'
      ? 'codex:' + account + (identity && !own ? ':' + identity : '')
      : alias
        ? 'opencode:' + alias + ':' + openModel
        : 'opencode:local'
  return {
    provider,
    account,
    key,
    openModel,
    id: session.threads?.[key],
    workflow: session.workflow || 'solo',
  }
}
