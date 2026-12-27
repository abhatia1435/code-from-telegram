// Deliberately allowlist diagnostics: fetch errors may contain bot credentials.
export function pollFailure(error) {
  const code = error?.telegramCode
  if (code === 401) return 'unauthorized'
  if (code === 409) return 'poller-conflict'
  if (code === 429) return 'rate-limited'
  if (code >= 500 && code < 600) return 'telegram-unavailable'
  if (['AbortError', 'TimeoutError'].includes(error?.name)) return 'timeout'
  return 'network-or-timeout'
}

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
  } catch (error) {
    const reason = pollFailure(error)
    status({ failedAt: now(), lastError: reason })
    throw Error('Telegram poll failed (' + reason + ')')
  } finally {
    clearInterval(timer)
  }
}
