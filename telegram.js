import { btn, render, strong } from './ui.js'

export function telegram(api) {
  async function send(m, value, keys, editId = m.editId) {
    const pages = render(value)
    let first
    for (const [index, page] of pages.entries()) {
      const data = {
        chat_id: m.chat.id,
        link_preview_options: { is_disabled: true },
        ...page,
        reply_markup: keys && index === pages.length - 1 ? { inline_keyboard: keys } : undefined,
      }
      const post = () =>
        api('sendMessage', {
          ...data,
          message_thread_id: m.is_topic_message ? m.message_thread_id : undefined,
          reply_parameters:
            m.message_id && !m.editId
              ? { message_id: m.message_id, allow_sending_without_reply: true }
              : undefined,
        })
      const result = editId
        ? await api('editMessageText', { ...data, message_id: editId }).catch((e) => {
            if (e.unchanged) return { message_id: editId }
            return post()
          })
        : await post()
      first ??= result.message_id
      editId = undefined
      if (index < pages.length - 1) await new Promise((r) => setTimeout(r, 1200))
    }
    return first
  }
  function progress(m, n, compact, name, stop = '/stop') {
    const start = Date.now()
    const trail = []
    let label = compact ? 'Compacting conversation' : 'Working'
    const update = (kind) => {
      const next = {
        review: 'Independent review',
        command_execution: 'Running a command',
        file_change: 'Editing files',
        mcp_tool_call: 'Using a tool',
        web_search: 'Searching the web',
        reasoning: 'Thinking',
        agent_message: 'Writing a reply',
        command_done: 'Command completed',
        command_failed: 'Command failed',
        files_done: 'Updated files',
      }[kind]
      if (next && next !== label) {
        label = next
        trail.push(next)
      }
    }
    const activity = () =>
      trail.length
        ? '\n\n' +
          trail
            .slice(-6)
            .map((x) => '>>> ' + x)
            .join('\n')
        : ''
    const show = (id) =>
      send(
        m,
        strong(label) +
          '   ' +
          Math.floor((Date.now() - start) / 1000) +
          's\n' +
          (name || 'Current conversation') +
          activity(),
        [[btn('Stop', stop, 'danger')]],
        id,
      )
    let pending = show().catch(() => undefined)
    let editing = false
    const timer = setInterval(() => {
      if (editing) return
      editing = true
      pending = pending
        .then((id) => show(id).catch(() => id))
        .finally(() => {
          editing = false
        })
    }, 4000)
    const finish = async (answer, keys) => {
      clearInterval(timer)
      const summary = trail.length >= 3 ? activity() + '\n\n' : ''
      return send(m, summary.trimStart() + answer, keys, await pending)
    }
    return {
      update,
      finish,
      stop: () => {
        trail.length = 0
        return finish('**Stopped**\nCheck your files for partial changes.')
      },
    }
  }
  return { send, progress }
}

export function callbackMessage(q, owner, bot) {
  if (
    q.from?.id !== owner ||
    q.from.is_bot ||
    q.message?.from?.id !== bot ||
    !/^\/(?:accounts|account|provider|workflow|use|sessions|archived|restore|confirm|model|effort|menu|help|new|settings|usage|health|queue|stop|rename|archive|delete|compact|search|desktop|pick|dismiss|login|prompt|keep)(?: [\w.-]+)?$/.test(
      q.data,
    )
  )
    return
  const { chat, message_id, message_thread_id, is_topic_message } = q.message
  const action = /^\/(pick|stop|compact|login|dismiss)\b/.test(q.data)
  return {
    chat,
    message_id,
    message_thread_id,
    is_topic_message,
    from: q.from,
    text: q.data,
    editId: action ? undefined : message_id,
    callback: true,
  }
}
