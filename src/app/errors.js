export class InputError extends Error {}

const labels = { codex: 'Codex', opencode: 'OpenCode', claude: 'Claude Code', gemini: 'Gemini' }

// Classify provider failures locally. Never include raw diagnostics, URLs or
// credentials in a chat message. Only call this for error events or failed exits.
export function failureKind(value) {
  const parts = []
  function read(item, depth = 0) {
    if (depth > 3 || parts.length >= 16) return
    if (typeof item === 'string' || typeof item === 'number') parts.push(String(item).slice(0, 2000))
    else if (item && typeof item === 'object')
      for (const key of ['name', 'code', 'type', 'status', 'statusCode', 'message', 'error', 'data']) read(item[key], depth + 1)
  }
  read(value)
  const text = parts.join(' ')
  if (/\b(?:usage_limit_reached|insufficient_quota|quota_exceeded|quota exhausted|you(?:'ve| have) hit your usage limit|usage limit (?:has been )?(?:reached|exceeded)|credit balance (?:is )?too low)\b/i.test(text)) return 'quota'
  if (/\b(?:401|unauthorized|authentication_error|authentication failed|invalid[_ ]api[_ ]key|not (?:logged|signed) in|(?:token|credentials?|login|session) (?:has |have |is )?expired|refresh_token_reused)\b/i.test(text)) return 'auth'
  if (/\b(?:model[_ ]not[_ ]found|unknown model|invalid model|model[^\n]{0,60}(?:not found|does not exist|not available|not supported|not accessible))\b/i.test(text)) return 'model'
  if (/\b(?:(?:thread|session|conversation)[^\n]{0,60}(?:not found|does not exist|missing)|no (?:conversation|session|thread) found)\b/i.test(text)) return 'session'
  if (/\b(?:403|forbidden|permission_denied|access denied)\b/i.test(text)) return 'access'
  if (/\b(?:429|rate_limit(?:_error|_exceeded)?|rate limit(?:ed| exceeded)?|too many requests|resource_exhausted)\b/i.test(text)) return 'rate'
  if (/\b(?:ENOENT|command not found|missing .{0,20}binary)\b/i.test(text)) return 'installation'
  if (/\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|TimeoutError|timed out|timeout)\b/i.test(text)) return 'timeout'
  if (/\b(?:500|502|503|504|overloaded_error|service unavailable|server error|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network error|connection (?:closed|reset|failed))\b/i.test(text)) return 'connection'
  return 'unknown'
}

export class ProviderError extends InputError {
  constructor(provider, kind = 'unknown', { workStarted = true } = {}) {
    super()
    this.provider = provider
    this.kind = kind
    this.workStarted = workStarted
    this.message = this.describe()
  }
  describe(account) {
    const name = labels[this.provider] || 'The provider'
    const slot = typeof account === 'string' && /^[\w .()-]{1,40}$/.test(account) ? ' (' + account + ' account)' : ''
    const login = this.provider === 'codex'
      ? 'Open /accounts in private chat, sign out of the affected account if needed, then sign in again.'
      : 'Reconnect this provider on the host, then retry. Open /provider to choose another assistant.'
    const details = {
      auth: 'could not authenticate. ' + login,
      quota: 'has exhausted its available quota. Check ' + (this.provider === 'codex' ? '/accounts' : 'the provider account') + ' or wait for capacity to reset.',
      model: 'rejected the selected model. Choose an available model with /model.',
      session: 'could not find the saved conversation. Use /fresh to start a new provider thread. The previous provider context will not carry over.',
      access: 'denied access to this request. Check the provider account permissions and /model.',
      rate: 'is rate limiting requests. Wait briefly, then retry. This does not confirm that the account quota is exhausted.',
      installation: 'could not start because its CLI is missing. Check the host installation and /provider.',
      timeout: 'did not finish before the timeout. Check /health and retry when the provider responds.',
      connection: 'could not complete the connection to its service. Check /health and the provider status before retrying.',
      unknown: 'could not finish, and the cause could not be identified. Check /health, the host provider login and /model.',
    }
    return name + slot + ' ' + (details[this.kind] || details.unknown) +
      (this.provider === 'codex'
        ? this.workStarted ? ' Changes may be partial. Check your files before continuing.' : ' No work started.'
        : ' No completed answer was returned.')
  }
}

// Drain stderr without logging it or retaining an unbounded diagnostic stream.
export function captureFailure(child) {
  let diagnostic = ''
  child.stderr?.on('data', chunk => { diagnostic = (diagnostic + chunk.toString()).slice(-8192) })
  return () => diagnostic
}

export class CapacityError extends ProviderError {
  constructor(safeToRetry = false) {
    super('codex', 'quota', { workStarted: !safeToRetry })
    this.safeToRetry = safeToRetry
  }
}
