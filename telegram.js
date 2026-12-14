export function telegram(api) {
  async function send(m, value, keys, editId) {
    const params = { chat_id: m.chat.id, link_preview_options: { is_disabled: true } }
    const chars = Array.from(value)
    let first
    while (chars.length) {
      const text = chars.splice(0, 1950).join('')
      if (!text.trim()) continue
      const data = { ...params, text, reply_markup: keys ? { inline_keyboard: keys } : undefined }
      const post = () =>
        api('sendMessage', {
          ...data,
          message_thread_id: m.is_topic_message ? m.message_thread_id : undefined,
          reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
        })
      const result = editId
        ? await api('editMessageText', { ...data, message_id: editId }).catch(post)
        : await post()
      first ??= result.message_id
      editId = undefined
      keys = undefined
      if (chars.length) await new Promise((resolve) => setTimeout(resolve, 1200))
    }
    return first
  }
  function progress(m, n, compact) {
    const start = Date.now()
    let label = compact ? 'Compacting context' : 'Working'
    let pending = send(m, 'Session ' + n + ' · ' + label).catch(() => undefined)
    const update = (kind) => {
      label =
        {
          command_execution: 'Running a command',
          file_change: 'Editing files',
          mcp_tool_call: 'Using a tool',
          web_search: 'Searching',
          reasoning: 'Thinking',
          agent_message: 'Preparing reply',
        }[kind] || 'Working'
    }
    const timer = setInterval(() => {
      pending = pending.then(async (id) => {
        if (id)
          await api('editMessageText', {
            chat_id: m.chat.id,
            message_id: id,
            text:
              'Session ' +
              n +
              ' · ' +
              label +
              ' · ' +
              Math.floor((Date.now() - start) / 1000) +
              's\n/stop to interrupt',
          }).catch(() => {})
        return id
      })
    }, 6000)
    const finish = async (answer) => {
      clearInterval(timer)
      return send(m, answer, undefined, await pending)
    }
    return { update, finish, stop: () => finish('Stopped. Check for partial changes.') }
  }
  return { send, progress }
}

export function callbackMessage(q, owner, bot) {
  if (
    q.from?.id !== owner ||
    q.from.is_bot ||
    q.message?.from?.id !== bot ||
    !/^\/(use|sessions|archived|restore|confirm|model|effort)( [\w.-]+)?$/.test(q.data)
  )
    return
  const { chat, message_id, message_thread_id, is_topic_message } = q.message
  return { chat, message_id, message_thread_id, is_topic_message, from: q.from, text: q.data }
}
