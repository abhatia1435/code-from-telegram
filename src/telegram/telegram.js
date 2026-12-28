import { btn, render, strong } from './ui.js'

export function taskFooter(elapsed, tokens) {
  const seconds = Math.max(0, Math.floor(elapsed / 1000))
  const duration =
    seconds >= 60 ? Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's' : seconds + 's'
  const count =
    tokens == null
      ? 'tokens unavailable'
      : (tokens >= 1000 ? (tokens / 1000).toFixed(1) + 'K' : String(tokens)) + ' tokens'
  return duration + ' • ' + count
}

const scoped =
  /^\/(?:mode|access|grant|inspect|fresh|archive|rename|delete|compact|worktree|project|changes|diff|checks|release|tools|budget|history|queue|account|provider|workflow|model|effort|settings)\b/
function bindButtons(keys, tag) {
  if (!tag || !keys) return keys
  return keys.map((row) =>
    row.map((button) => {
      if (!scoped.test(button.callback_data)) return button
      const data = button.callback_data + '~' + tag
      return { ...button, callback_data: Buffer.byteLength(data) <= 64 ? data : '/menu' }
    }),
  )
}

export function telegram(api) {
  async function send(m, value, keys, editId = m.editId, footer = '', signal, onSent, delivery) {
    signal?.throwIfAborted()
    const pages = render(value)
    let first
    for (const [index, page] of pages.entries()) {
      signal?.throwIfAborted()
      editId = delivery?.messageIds?.[index] || editId
      const data = {
        chat_id: m.chat.id,
        link_preview_options: { is_disabled: true },
        ...page,
        text: page.text + (footer ? '\n\n' + footer : ''),
        reply_markup:
          keys && index === pages.length - 1
            ? { inline_keyboard: bindButtons(keys, m.sessionTag?.() || m.sessionTagValue) }
            : { inline_keyboard: [] },
      }
      const post = () =>
        api('sendMessage', {
          ...data,
          message_thread_id: m.is_topic_message ? m.message_thread_id : undefined,
          reply_parameters:
            m.message_id && !m.editId
              ? { message_id: m.message_id, allow_sending_without_reply: true }
              : undefined,
        }, signal)
      const result = editId
        ? await api('editMessageText', { ...data, message_id: editId }, signal).catch((e) => {
            if (e.unchanged) return { message_id: editId }
            if (!e.missing || signal?.aborted) throw e
            return post()
          })
        : await post()
      if (delivery) {
        delivery.messageIds ||= []
        delivery.messageIds[index] = result.message_id
      }
      onSent?.(result.message_id, index)
      first ??= result.message_id
      editId = undefined
      if (index < pages.length - 1) await new Promise((r) => setTimeout(r, 1200))
    }
    return first
  }
  function progress(m, n, compact, name, stop = '/stop', check, pause, onCard) {
    const start = Date.now()
    let tokens, card, terminal, finished = false
    const refresh = new AbortController()
    const trail = []
    let label = check ? 'Running ' + check : compact ? 'Compacting conversation' : 'Working'
    const update = (kind, text) => {
      if (finished) return
      const next =
        kind === 'commentary' && typeof text === 'string'
          ? text.replace(/\s+/g, ' ').trim().slice(0, 180)
          : {
              classifier: 'Choosing workflow',
              researcher: 'Researching',
              planner: 'Drafting plan',
              review: 'Independent review',
              reasoning: 'Thinking',
              agent_message: 'Writing a reply',
            }[kind]
      if (next && next !== label) {
        label = next
        trail.push(next)
        if (trail.length > 4) trail.shift()
      }
    }
    const activity = () =>
      trail.length
        ? '\n\n' +
          trail
            .slice(-4)
            .map((x) => '>>> ' + x)
            .join('\n')
        : ''
    const show = async () => {
      if (finished) return card
      const id = await send(
        m,
        strong(label) +
          '   ' +
          Math.floor((Date.now() - start) / 1000) +
          's\n' +
          (name || 'Current conversation') +
          activity(),
        [[...(pause ? [btn('Pause', pause)] : []), btn('Stop', stop, 'danger')]],
        card,
        '',
        AbortSignal.any([refresh.signal, AbortSignal.timeout(4000)]),
        id => {
          card = id
          onCard?.(id)
          // Reconcile a response that completed after terminal feedback.
          if (finished) {
            const sameCard = terminal?.editId === id
            const pages = render(sameCard ? terminal.answer : '**This turn has ended**\nOpen /menu for the current status.')
            // Repair only this known card. Re-sending a paginated answer would duplicate later pages.
            void api('editMessageText', {
              chat_id: m.chat.id,
              message_id: id,
              link_preview_options: { is_disabled: true },
              ...pages[0],
              text: pages[0].text + (sameCard && terminal.footer ? '\n\n' + terminal.footer : ''),
              reply_markup: { inline_keyboard: sameCard && pages.length === 1
                ? bindButtons(terminal.keys, m.sessionTag?.() || m.sessionTagValue) || [] : [] },
            }, AbortSignal.timeout(4000)).catch(() => {})
          }
        },
      )
      return id
    }
    let pending = show().catch(() => card)
    let editing = false
    const timer = setInterval(() => {
      if (editing || finished) return
      editing = true
      pending = pending
        .then(() => show().catch(() => card))
        .finally(() => {
          editing = false
        })
    }, 4000)
    const prepare = (answer, keys) => {
      finished = true
      clearInterval(timer)
      refresh.abort()
      const elapsed = Date.now() - start
      terminal = {
        editId: card,
        answer: (trail.length ? activity().trimStart() + '\n\n' : '') + answer,
        keys,
        footer: check && tokens === null ? Math.ceil(elapsed / 1000) + 's · Checks' : taskFooter(elapsed, tokens),
      }
      return { ...terminal, editId: card }
    }
    const finish = async (answer, keys) => {
      // Let an already-resolved initial post register its ID, without waiting on network.
      await Promise.resolve()
      const result = prepare(answer, keys)
      return send(m, result.answer, keys, result.editId, result.footer)
    }
    return {
      update,
      prepare,
      usage: (count) => {
        if (Number.isFinite(count) && count >= 0) tokens = (tokens ?? 0) + count
      },
      finish,
      pause: resume => {
        trail.length = 0
        return finish('**Paused**\nThe task is saved. Change settings or resume when ready.', [[btn('Resume', resume)]])
      },
      stop: () => {
        trail.length = 0
        return finish('**Stopped**\nCheck your files for partial changes.', undefined)
      },
    }
  }
  return { send, progress }
}

export function callbackMessage(q, owner, bot) {
  const [data, tag, ...rest] = String(q.data).split('~')
  if (rest.length || (tag !== undefined && !/^(?:none|[a-f0-9-]{12})$/.test(tag))) return
  if (
    q.from?.id !== owner ||
    q.from.is_bot ||
    q.message?.from?.id !== bot ||
    !/^\/(?:link|download|draft|team|cfg|proposal|approve|reject|revise|memory|groups|disconnect|allowgroup|topics|fresh|project|worktree|balance|tune|agents|mode|access|grant|setup|alerts|inspect|signin|signout|logout|browser|device|addaccount|accounts|account|routing|provider|workflow|use|sessions|archived|restore|confirm|model|effort|menu|help|new|settings|usage|health|changes|diff|checks|release|tools|budget|history|queue|stop|pause|resume|stopall|rename|archive|delete|compact|search|desktop|pick|dismiss|login|prompt|keep)(?: [\w.-]+)?$/.test(
      data,
    )
  )
    return
  const { chat, message_id, message_thread_id, is_topic_message } = q.message
  const action =
    /^\/(checks|download|draft|approve|revise|pick|stop|pause|resume|compact|grant|balance|tune|browser|device|login|dismiss)\b/.test(
      data,
    )
  return {
    chat,
    message_id,
    message_thread_id,
    is_topic_message,
    from: q.from,
    text: data,
    expectedSession: scoped.test(data) ? tag || 'expired' : undefined,
    editId: action ? undefined : message_id,
    callback: true,
  }
}
