import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

// The pinned CLI reports cumulative thread usage, including earlier requests.
// Read only its numeric metadata, never transcript text or credentials.
export function recordedTokens(home, id) {
  if (!id) return
  let db
  try {
    db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
    db.exec('PRAGMA busy_timeout=25')
    const count = db.prepare('SELECT tokens_used FROM threads WHERE id=?').get(id)?.tokens_used
    if (Number.isSafeInteger(count) && count >= 0) return count
  } catch {
    // Ephemeral threads and unsupported/missing metadata have no partial count.
  } finally { db?.close() }
}

export function trackTokens(home, id, emit, read = recordedTokens) {
  const baseline = id ? read(home, id) : 0
  let thread = id, reported = 0, known = false
  function total(count) {
    if (!Number.isSafeInteger(baseline) || !Number.isSafeInteger(count) || count < baseline) return
    const used = count - baseline
    if (used > reported || !known) {
      emit(Math.max(0, used - reported))
      reported = Math.max(reported, used)
      known = true
    }
  }
  return {
    thread: value => { thread = value },
    poll: () => { if (thread) total(read(home, thread)) },
    total,
  }
}
