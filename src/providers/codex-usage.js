import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

// The pinned CLI resets usage for each invocation, including resumed threads.
// SQLite can still hold the previous run until the first fresh measurement.
// Read only numeric metadata, never transcript text or credentials.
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
  let thread = id, reported = 0
  function total(count) {
    if (!Number.isSafeInteger(count) || count <= reported) return
    emit(count - reported)
    reported = count
  }
  return {
    thread: value => { thread = value },
    poll: () => {
      if (!thread || !Number.isSafeInteger(baseline)) return
      const count = read(home, thread)
      if (count !== baseline) total(count)
    },
    total,
  }
}
