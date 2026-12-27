// Provider interface: run({ ..., onEvent }) -> { text, threadId, tokens }.
// Events are thread, progress, usage and file-change. Usage is incremental;
// null in the final result means no usage was reported, not zero tokens.
export function providerOutput(onEvent = () => {}, { id, combine = false } = {}) {
  let threadId = id,
    tokens = null
  const messages = []
  return {
    thread(value) {
      if (!value || (threadId && threadId !== value)) throw Error('Unexpected provider session')
      threadId = value
      onEvent({ type: 'thread', id: value })
    },
    progress(kind) {
      if (['reasoning', 'agent_message'].includes(kind)) onEvent({ type: 'progress', kind })
    },
    message(text) {
      if (typeof text !== 'string' || !text.trim()) return
      // Only public assistant text reaches this method, never reasoning/tool payloads.
      if (messages.length) onEvent({ type: 'progress', kind: 'commentary', text: messages.at(-1) })
      messages.push(text)
    },
    usage(count) {
      if (!Number.isFinite(count) || count < 0) return
      tokens = (tokens ?? 0) + count
      onEvent({ type: 'usage', tokens: count })
    },
    changed(path) {
      if (typeof path === 'string' && path) onEvent({ type: 'file-change', path })
    },
    result() {
      const text = combine ? messages.join('\n') : messages.at(-1)
      if (!threadId || !text) throw Error('Incomplete provider answer')
      return { text, threadId, tokens }
    },
  }
}
