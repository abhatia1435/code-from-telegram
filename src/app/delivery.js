import { randomUUID } from 'node:crypto'

// A completed task releases its worker immediately. Its reply survives send failures/restarts.
export function deliveryQueue({ store, send, belongs }) {
  const pending = (store.read('deliveries').items || []).filter(belongs)
  const sending = new Map()
  let timer, closed = false
  const persist = () => store.write('deliveries', { items: pending })
  function schedule() {
    clearTimeout(timer)
    if (closed) return
    const next = pending.filter(item => !sending.has(item) && item.attempts < 5)
    if (!next.length) return
    timer = setTimeout(() => { void flush().catch(() => {}) },
      Math.max(1000, Math.min(...next.map(item => item.nextAt || 0)) - Date.now()))
    timer.unref?.()
  }
  async function deliver(item, attempt) {
    if (closed || sending.has(item) || !pending.includes(item)) return
    if (!belongs(item)) { remove(item); return }
    const controller = new AbortController()
    sending.set(item, controller)
    try {
      const id = attempt ? await attempt() : await send(item.message, item.answer, item.keys,
        item.editId, item.footer, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), () => persist(), item)
      if (Number.isSafeInteger(id)) item.editId = id
      remove(item)
    } catch (error) {
      item.attempts = (item.attempts || 0) + 1
      item.nextAt = Date.now() + Math.max(5000 * 2 ** Math.min(item.attempts, 6),
        Math.min(error.retryAfter || 0, 3600) * 1000)
      persist()
    } finally {
      sending.delete(item)
      schedule()
    }
  }
  function remove(item) {
    const index = pending.indexOf(item)
    if (index >= 0) pending.splice(index, 1)
    persist()
  }
  function add(item) {
    const saved = { id: randomUUID(), attempts: 0, ...item }
    pending.push(saved)
    persist()
    return saved
  }
  function flush(force = false) {
    return Promise.allSettled(pending.filter(item => force ||
      (item.attempts < 5 && (!item.nextAt || item.nextAt <= Date.now())))
      .map(item => deliver(item)))
  }
  return {
    add, deliver, flush,
    get items() { return pending.slice() },
    cancel(match) {
      for (const item of pending.slice()) if (match(item)) {
        sending.get(item)?.abort()
        remove(item)
      }
    },
    close() {
      closed = true
      clearTimeout(timer)
      for (const controller of sending.values()) controller.abort()
    },
  }
}
