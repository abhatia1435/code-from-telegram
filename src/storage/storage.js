import { DatabaseSync } from 'node:sqlite'
import { identify, upgrade } from './sessions.js'

export function sessions(path) {
  const db = new DatabaseSync(path)
  db.exec(
    'CREATE TABLE IF NOT EXISTS rooms (room TEXT PRIMARY KEY, state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS history(room TEXT,n INTEGER,body TEXT)',
  )
  upgrade(db)
  const get = db.prepare('SELECT state FROM rooms WHERE room=?')
  const put = db.prepare('INSERT OR REPLACE INTO rooms VALUES (?,?)')
  return {
    read: (room) => JSON.parse(get.get(room)?.state ?? '{"active":0,"list":[]}'),
    write: (room, state) => {
      state.list?.forEach(identify)
      return put.run(room, JSON.stringify(state))
    },
    log: (room, n, text) =>
      db.prepare('INSERT INTO history VALUES (?,?,?)').run(room, n, text.toLowerCase()),
    search: (room, q) =>
      new Set(
        db
          .prepare('SELECT DISTINCT n FROM history WHERE room=? AND instr(body,?)>0')
          .all(room, q)
          .map((x) => x.n),
      ),
    erase: (room, n) => db.prepare('DELETE FROM history WHERE room=? AND n=?').run(room, n),
    saveSession(room, n, session) {
      const state = JSON.parse(get.get(room)?.state ?? '{"active":0,"list":[]}')
      if (state.list[n - 1]?.uid !== session.uid) throw Error('Session changed')
      state.list[n - 1] = session
      put.run(room, JSON.stringify(state))
    },
    saveChanges(room, before, state) {
      const latest = JSON.parse(get.get(room)?.state ?? '{"active":0,"list":[]}')
      for (const key of new Set([...Object.keys(before), ...Object.keys(state)])) {
        if (key === 'list') continue
        if (JSON.stringify(before[key]) !== JSON.stringify(state[key])) {
          if (key in state) latest[key] = state[key]
          else delete latest[key]
        }
      }
      state.list.forEach((session, i) => {
        if (JSON.stringify(before.list[i]) !== JSON.stringify(session)) {
          identify(session)
          const prior = before.list[i]
          if (session && prior?.uid === session.uid && latest.list[i]?.uid === session.uid) {
            for (const key of new Set([...Object.keys(prior), ...Object.keys(session)])) {
              if (JSON.stringify(prior[key]) === JSON.stringify(session[key])) continue
              if (key in session) latest.list[i][key] = session[key]
              else delete latest.list[i][key]
            }
          } else latest.list[i] = session
        }
      })
      put.run(room, JSON.stringify(latest))
    },
    topics(profile, group) {
      const prefix = profile + '/' + group + '/'
      return db
        .prepare('SELECT room, state FROM rooms WHERE instr(room, ?) = 1')
        .all(prefix)
        .map((row) => ({
          id: row.room.slice(prefix.length),
          project: JSON.parse(row.state).project,
        }))
        .filter((t) => /^[1-9]\d*$/.test(t.id) && t.project)
    },
    close: () => db.close(),
  }
}
