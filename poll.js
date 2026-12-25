// A suspended host can resume with a stale connection and a paused timeout clock.
// Use wall time as well as the fetch timeout. Ignore late responses after a retry.
export async function poll(api, offset, status, now = Date.now, interval = 5000) {
  const controller = new AbortController()
  const start = now()
  let timer
  try {
    const deadline = new Promise((_, reject) => {
      timer = setInterval(() => {
        if (now() - start < 45000) return
        controller.abort()
        reject(Error('Telegram poll stalled'))
      }, interval)
    })
    const updates = await Promise.race([
      api('getUpdates', {
        offset,
        timeout: 30,
        allowed_updates: ['message', 'callback_query'],
      }, AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])),
      deadline,
    ])
    status({ lastPoll: now(), failures: 0 })
    return updates
  } catch {
    status({ failedAt: now() })
    throw Error('Telegram poll failed')
  } finally {
    clearInterval(timer)
  }
}
