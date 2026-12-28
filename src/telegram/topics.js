// Topic bindings point to a session, never a copied provider thread.
export function topicSessions(store, profile, owner) {
  const key = 'topic-links/' + profile
  const entries = () => store.read(key).entries || {}
  const directRoom = profile + '/' + owner + '/0'
  const topicRoom = m => profile + '/' + m.chat.id + '/' + m.message_thread_id
  function target(m) {
    if (m.chat.type === 'private' || !m.is_topic_message) return
    const link = entries()[topicRoom(m)]
    if (!link || link.room !== directRoom) return
    const session = store.read(link.room).list?.[link.n - 1]
    if (!session || session.archived || session.uid !== link.uid) return
    return link
  }
  function bind(m, n) {
    if (m.chat.type === 'private' || !m.is_topic_message || !Number.isSafeInteger(n)) return
    const session = store.read(directRoom).list?.[n - 1]
    if (!session || session.archived) return
    const all = entries()
    all[topicRoom(m)] = { room: directRoom, n, uid: session.uid, name: session.name }
    store.write(key, { entries: all })
    return session
  }
  function scope(m) {
    const link = target(m)
    if (!link) return { room: profile + '/' + m.chat.id + '/' + (m.is_topic_message ? m.message_thread_id : 0), store }
    // Each topic has its own selection. Switching it must not switch the owner's DM.
    const view = {
      ...store,
      read(room) {
        const state = store.read(room)
        if (room === link.room) {
          state.active = target(m)?.n || link.n
          state.project = state.list[state.active - 1]?.project
        }
        return state
      },
      write(room, state) {
        if (room !== link.room) return store.write(room, state)
        const { active, project } = store.read(room)
        store.write(room, { ...state, active, project })
        bind(m, state.active)
      },
      saveChanges(room, before, state) {
        if (room !== link.room) return store.saveChanges(room, before, state)
        const { active, project } = store.read(room)
        store.saveChanges(room, { ...before, active, project }, { ...state, active, project })
        bind(m, state.active)
      },
    }
    return { room: link.room, store: view }
  }
  return { target, bind, scope, entries }
}
