import { permissions, bounded } from './permissions.js'
import { access } from './ui.js'
import { randomBytes } from 'node:crypto'
import { btn, back, panel, splitChoices, strong } from './ui.js'
const nonce = () => randomBytes(8).toString('hex')
import { identify, upgrade, route } from './sessions.js'
import { DatabaseSync } from 'node:sqlite'
import { manage, commands, help, title } from './commands.js'

export class InputError extends Error {}
export function sessions(path) {
  const db = new DatabaseSync(path)
  db.exec(
    'CREATE TABLE IF NOT EXISTS rooms (room TEXT PRIMARY KEY, state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS history(room TEXT,n INTEGER,body TEXT)',
  )
  upgrade(db)
  const get = db.prepare('SELECT state FROM rooms WHERE room=?')
  const put = db.prepare('INSERT OR REPLACE INTO rooms VALUES (?,?)')
  return {
    read: (room) => JSON.parse(get.get(room)?.state ?? '{"active":0,"list":[]}'),
    write: (room, state) => {
      state.list?.forEach(identify)
      return put.run(room, JSON.stringify(state))
    },
    log: (room, n, text) =>
      db.prepare('INSERT INTO history VALUES (?,?,?)').run(room, n, text.toLowerCase()),
    search: (room, q) =>
      new Set(
        db
          .prepare('SELECT DISTINCT n FROM history WHERE room=? AND instr(body,?)>0')
          .all(room, q)
          .map((x) => x.n),
      ),
    erase: (room, n) => db.prepare('DELETE FROM history WHERE room=? AND n=?').run(room, n),
    close: () => db.close(),
  }
}

const content = (m) => m?.text || m?.caption || ''
function media(m) {
  if (m?.photo?.length) return [m.photo.at(-1), 'jpg']
  if (m?.voice) return [m.voice, 'ogg']
  const doc = m?.document
  if (!doc) return
  if (['image/jpeg', 'image/png', 'image/webp'].includes(doc.mime_type))
    return [doc, doc.mime_type.split('/')[1]]
  const ext = doc.file_name?.split('.').pop().toLowerCase()
  return [
    doc,
    /^(txt|csv|json|log|md|xml|html|css|js|ts|py|yaml|yml|sql|pdf|docx|xlsx)$/.test(ext)
      ? ext
      : 'unsupported',
  ]
}

export function bridge({ owner, group, me, store, run, send, mode, svc, progress, download }) {
  let linked = group || store.read('binding').id
  const mention = new RegExp('(^|\\s)@' + me.username + '\\b', 'ig')
  const jobs = store.read('jobs').queue || []
  const persist = () => store.write('jobs', { queue: jobs })
  const gate = permissions(mode, btn, back, access)
  const locks = new Set()
  let current,
    paused = jobs.length > 0
  const profile = () => (svc ? svc.namespace?.() || svc.profile() : 'test')
  const belongs = (job) =>
    job.profile === profile() && (job.direct || job.message.chat.id === linked)
  const local = (room) => jobs.filter((j) => j.room === room)
  async function pump() {
    if (current || paused || !jobs.length) return
    const job = jobs[0]
    if (!belongs(job)) {
      paused = true
      return
    }
    const { room, n, message } = job
    const controller = new AbortController()
    current = { ...job, controller, token: nonce() }
    const state = store.read(room)
    const session = state.list[n - 1]
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1800000)])
    let display
    try {
      if (!session || job.started || (job.uid && job.uid !== session.uid)) {
        paused = true
        return
      }
      job.started = true
      persist()
      display = progress?.(message, n, job.compact, session.name, '/stop ' + current.token)
      let answer, buttons
      try {
        identify(session)
        const target = route(session, svc)
        const login = svc?.select?.(target.account) || svc
        if (
          svc?.available &&
          (target.provider === 'codex' || target.workflow === 'reviewed') &&
          !svc.available(target.account)
        )
          throw new InputError('The selected Codex login is unavailable. Open /accounts.')
        if (job.key && job.key !== target.key)
          throw new InputError('Provider changed. Select the original provider and resend.')
        const transfer =
          session.lastKey && session.lastKey !== target.key ? session.handoff : undefined
        answer = await run({
          ...job,
          signal,
          ...target,
          workflow: job.flow || target.workflow,
          model: target.provider === 'opencode' ? target.openModel : session.model || login?.model,
          codexModel: session.model || login?.model,
          openModel: svc?.openModel,
          effort: target.provider === 'codex' ? session.effort : undefined,
          home: login?.home(),
          progress: display?.update,
          context: {
            ...job.context,
            desktop: session.snapshot,
            ...(transfer ? { previousTurn: transfer } : {}),
          },
          save(id) {
            session.threads[target.key] = id
            if (target.key === 'codex:main') session.id = id
            store.write(room, state)
          },
        })
        if (!controller.signal.aborted) {
          const parsed = splitChoices(answer)
          answer = parsed.text
          delete session.choice
          if (parsed.options) {
            const token = nonce()
            session.choice = { token, options: parsed.options, expires: Date.now() + 1800000 }
            buttons = parsed.options.map((label, i) => [btn(label, '/pick ' + token + '.' + i)])
          }
          if (!job.compact) {
            session.lastKey = target.key
            session.handoff = { request: job.request.slice(0, 2000), answer: answer.slice(0, 4000) }
          }
          delete session.snapshot
          store.write(room, state)
          store.log(room, n, job.request + '\n' + answer)
        }
      } catch (error) {
        answer =
          error instanceof InputError
            ? error.message
            : 'Task failed or timed out. Check /usage and /health before retrying. Changes may be partial.'
      }
      if (controller.signal.aborted) await display?.stop()
      else if (display) await display.finish(answer, buttons)
      else await send(message, answer, buttons)
    } catch {
      console.error('Task or delivery failed.')
    } finally {
      if (!paused) {
        jobs.shift()
        persist()
      }
      current = null
      void (svc?.monitor?.() || svc?.check?.())?.catch(() => {})
      if (!paused) void pump()
    }
  }
  function clear(match) {
    for (let i = jobs.length - 1; i >= 0; i--)
      if (!(i === 0 && current) && match(jobs[i])) jobs.splice(i, 1)
    if (!jobs.length) paused = false
    persist()
  }
  async function handle(m) {
    const direct = m.chat.type === 'private'
    if (m.from?.id !== owner || m.sender_chat || m.from.is_bot || (direct && m.chat.id !== owner))
      return
    const text = content(m).trim()
    const reply = (value, keys) => send(m, value, keys)
    const command = text.match(/^\/(\w+)(?:@(\w+))?(?:\s+([\s\S]*))?$/)
    if (command?.[2] && command[2].toLowerCase() !== me.username.toLowerCase()) return
    let cmd = command?.[1]?.toLowerCase()
    let arg = command?.[3]?.trim() || ''
    const stripped = text.replace(mention, '$1').trim()
    if (direct && cmd === 'disconnect' && !group) {
      if (current && !current.direct) current.controller.abort()
      clear((j) => !j.direct)
      linked = undefined
      store.write('binding', {})
      return reply('Group disconnected. Sessions remain saved.')
    }
    if (cmd === 'connect' && ['group', 'supergroup'].includes(m.chat.type)) {
      if (linked && linked !== m.chat.id) return reply('Another group is already linked.')
      linked = m.chat.id
      store.write('binding', { id: linked })
      return reply('Group connected. Only the owner can send requests.')
    }
    if (
      !direct &&
      (m.chat.id !== linked ||
        (!command && stripped === text && m.reply_to_message?.from?.id !== me.id))
    )
      return
    // Long polling can return hours-old requests after the host wakes up.
    if (
      !m.callback &&
      m.date &&
      Date.now() / 1000 - m.date > 1800 &&
      !['menu', 'help', 'status', 'health', 'sessions', 'usage', 'start'].includes(cmd)
    ) {
      if (direct || linked === m.chat.id) {
        store.write('held/' + m.chat.id + '/' + m.message_id, {
          messageId: m.message_id,
          date: m.date,
        })
        return reply(
          'I was offline when this arrived. Please resend it if you still want me to act. Nothing was run.',
        )
      }
    }
    if (cmd === 'help' && !svc?.onboarding) return reply(help, [back])
    if (cmd === 'health')
      return reply(
        '**Host health**\n\n' +
          (await svc.health()) +
          '\nJobs   ' +
          jobs.length +
          (paused ? ' (paused)' : ''),
        [[btn('Refresh', '/health')], back],
      )
    if (direct && !['grant', 'access'].includes(cmd)) gate.cancel()
    if (cmd === 'balance') cmd = 'accounts'
    if (cmd === 'tune') cmd = 'alerts'
    if (
      !direct &&
      ['inspect', 'setup', 'agents', 'signin', 'signout', 'browser', 'device', 'alerts'].includes(
        cmd,
      )
    )
      return reply('Manage accounts in private chat.')
    if (svc?.onboarding) {
      m.sessionTag = () => {
        if (!profile()) return 'none'
        const active = store.read(
          profile() + '/' + m.chat.id + '/' + (m.is_topic_message ? m.message_thread_id : 0),
        )
        return active.list[active.active - 1]?.uid?.slice(0, 12) || 'none'
      }
    }
    if (direct && svc?.onboarding) {
      const setupReply = svc.onboarding(cmd, arg, reply, m.text?.trim())
      if (setupReply !== undefined) return setupReply
      if (cmd === 'browser' || cmd === 'device') {
        const method = cmd
        cmd = arg === 'main' ? 'login' : 'addaccount'
        arg = cmd === 'login' ? method : arg + ' ' + method
      }
    }
    if (cmd === 'addaccount' || (cmd === 'logout' && arg)) {
      if (!direct) return reply('Manage accounts in private chat.')
      if (current || jobs.length || locks.size || svc.busy())
        return reply('Wait for queued work or login to finish.')
      return cmd === 'addaccount' ? svc.add(arg, reply) : svc.logout(arg, reply)
    }
    if (cmd === 'login' || cmd === 'logout') {
      if (!direct) return reply('Use this in a private message.')
      if (svc?.busy?.() || current || locks.size || (jobs.length && !paused))
        return reply('Wait for queued work to finish.')
      if (cmd === 'login' && arg && !['browser', 'device'].includes(arg))
        return reply('Use /login browser on the bot PC or /login device for a device code.')
      const method = arg || (process.platform === 'win32' ? 'browser' : 'device')
      return svc.switchAccount(cmd === 'login', reply, method)
    }
    if (svc?.busy()) return reply('Sign-in change in progress.')
    if (cmd === 'agents') cmd = 'provider'
    if (cmd === 'provider' && !['codex', 'opencode', 'claude', 'gemini'].includes(arg))
      return reply(
        '**Choose an agent**\n\nCodex uses your selected account. OpenCode, Claude and Gemini use the host OpenCode login for text and inspection. Provider charges may apply. Switching shares a short excerpt of the last turn.',
        [
          [btn('Codex', '/provider codex'), btn('OpenCode', '/provider opencode')],
          [btn('Claude', '/provider claude'), btn('Gemini', '/provider gemini')],
          back,
        ],
      )
    if (
      cmd === 'provider' &&
      arg !== 'codex' &&
      !(arg === 'opencode' ? svc?.openModel : svc?.modelsByAgent?.[arg])
    )
      return reply(
        'Set ' +
          (arg === 'opencode' ? 'OPENCODE_MODEL' : arg.toUpperCase() + '_OPENCODE_MODEL') +
          ' to an authorized provider/model on the host. No agent was changed.',
        [back],
      )
    if (
      !profile() ||
      (svc?.namespace &&
        !svc.profile() &&
        !Object.values(svc.modelsByAgent || { open: svc.openModel }).some(Boolean) &&
        !svc.anyLogin())
    ) {
      if (direct && svc?.onboarding) {
        if (cmd === 'accounts') return svc.dashboard(undefined, reply)
        return svc.onboarding('setup', '', reply)
      }
      return reply(
        '**Connect Codex**\n\nSign in from a private chat. Choose Browser if you are at the host computer.',
        direct
          ? [[btn('Browser', '/login browser', 'primary'), btn('Device code', '/login device')]]
          : undefined,
      )
    }
    const room = profile() + '/' + m.chat.id + '/' + (m.is_topic_message ? m.message_thread_id : 0)
    const state = store.read(room)
    const session = state.list[state.active - 1]
    m.sessionTag = () => state.list[state.active - 1]?.uid?.slice(0, 12) || 'none'
    if (m.callback && m.expectedSession !== undefined && m.expectedSession !== m.sessionTag())
      return reply('This button belongs to another chat. Open /menu for the current one.', [back])
    const pending = local(room)
    const project = 'default'
    const view = state.views?.[project]
    if (cmd === 'grant')
      return gate.decide({
        arg,
        direct,
        callback: m.callback,
        session,
        room,
        reply,
        busy: pending.length || locks.has(room),
      })
    if (cmd === 'access')
      return gate.menu({
        direct,
        session,
        reply,
        arg,
        busy: pending.length || locks.has(room),
        save: () => store.write(room, state),
        callback: m.callback,
        inspect: session?.provider === 'opencode',
      })
    if (cmd === 'mode') {
      if (!['simple', 'advanced'].includes(arg))
        return reply(
          'Choose a mode for this chat. Simple sends normal messages directly to your agent. Advanced restores saved workflows.',
          [[btn('Simple', '/mode simple'), btn('Advanced', '/mode advanced')], back],
        )
      if (pending.length || locks.has(room) || session?.plan)
        return reply('Finish the current work or resolve your pending plan first.', [back])
      state.views = { ...state.views, [project]: arg }
      store.write(room, state)
      if (direct) await svc?.setCommands?.(arg)
      return reply(...panel({ state, svc, mode, direct }))
    }
    if (cmd === 'help')
      return reply(
        view === 'advanced' || arg === 'all'
          ? help
          : '**Quick guide**\n\n/new · /sessions · /use 2\n/provider · /model · /effort\n/accounts · /usage · /access\n/stop · /download · /setup\n\nSend text, a photo or a document. Use /mode to change how tasks run.',
        [[btn('All commands', '/help all')], back],
      )

    if (cmd === 'inspect') return svc.inspect(arg, reply)
    if (cmd === 'accounts' || cmd === 'account' || cmd === 'provider' || cmd === 'workflow') {
      if (cmd === 'accounts' && !svc?.dashboard) return reply('Accounts unavailable.')
      if (!direct && ['account', 'accounts'].includes(cmd))
        return reply('Manage accounts in private chat.')
      if (cmd === 'accounts' || (cmd === 'account' && !arg))
        return svc.dashboard((session || state).account || 'main', reply)
      if (cmd === 'provider' && !session) {
        if (arg === 'codex' && svc?.available && !svc.available(state.account || 'main'))
          return reply('Connect a Codex account in private chat.', [back])
        state.provider = arg === 'codex' ? 'codex' : 'opencode'
        state.agent = ['claude', 'gemini'].includes(arg) ? arg : undefined
        store.write(room, state)
        return reply('New conversations here will use ' + arg + '.', [
          [btn('New chat', '/new')],
          back,
        ])
      }
      if (cmd === 'account' && !session) {
        if (!svc.available(arg)) return reply('Choose a signed-in account.', [back])
        state.provider = 'codex'
        delete state.agent
        state.account = arg
        delete state.model
        delete state.effort
        store.write(room, state)
        return reply('New conversations here will use ' + arg + '.', [
          [btn('New chat', '/new')],
          back,
        ])
      }
      if (!session)
        return reply('Start or select a new conversation first.', [
          [btn('New chat', '/new'), btn('Sessions', '/sessions')],
        ])
      if (locks.has(room) || pending.length)
        return reply('Wait for the current task to finish.', [back])
      if (cmd === 'account') {
        if (!svc.available(arg)) return reply('Choose a signed-in account.', [back])
        if ((session.account || 'main') === arg && (session.provider || 'codex') === 'codex')
          return reply(...panel({ state, svc, mode, direct }))
        delete session.agent
        session.account = arg
        session.provider = 'codex'
        delete session.model
        delete session.effort
      }
      if (cmd === 'provider') {
        if (arg !== 'codex' && session.snapshot)
          return reply('Finish the pending desktop import with Codex first.', [back])
        if (arg === 'codex' && svc?.available && !svc.available(session.account || 'main'))
          return reply('Connect a Codex account in private chat.', [back])
        session.provider = arg === 'codex' ? 'codex' : 'opencode'
        session.agent = ['claude', 'gemini'].includes(arg) ? arg : undefined
      }
      if (cmd === 'workflow') {
        if (!['solo', 'reviewed'].includes(arg))
          return reply(
            '**Workflow**\n\nSolo uses one agent. Reviewed shares requests, answers and available source excerpts with the other provider for a second opinion. Provider charges may apply.',
            [[btn('Solo', '/workflow solo'), btn('Reviewed', '/workflow reviewed')], back],
          )
        if (arg === 'reviewed' && !svc.openModel)
          return reply('Set OPENCODE_MODEL on the host first.', [back])
        session.workflow = arg
        state.views = { ...state.views, [project]: 'advanced' }
      }
      delete session.choice
      store.write(room, state)
      return reply(...panel({ state, svc, mode, direct }))
    }
    if (cmd === 'download') {
      if (!direct) return reply('Files can only be downloaded in DM.')
      try {
        return await download(arg)
      } catch {
        return reply('Use /download filename for a file in the outbox, up to 12 MiB.')
      }
    }
    if (cmd === 'usage' && (session || state).provider === 'opencode')
      return reply(
        '**OpenCode**\n' +
          route(session || state, svc).openModel +
          '\nQuota information is managed by its provider.',
        [back],
      )
    if (cmd === 'usage' && svc?.showUsage)
      return svc.showUsage((session || state).account, reply, direct)
    if (cmd === 'usage')
      return reply(
        '**Codex usage**\n\n' +
          (await (svc.select?.(session?.account) || svc).check())
            .replaceAll(' · ', '  ')
            .replaceAll('resets ', '\nResets ')
            .replaceAll(/\n(?=\d+[hdm] )/g, '\n\n'),
        [[btn('Refresh', '/usage')], back],
      )
    const inputKey = 'input/' + room
    const input = store.read(inputKey)
    if (input.action && (cmd || text)) {
      store.write(inputKey, {})
      if (!cmd && Date.now() < input.expires && state.active === input.active) {
        cmd = input.action
        arg = stripped
      }
    }
    if (['start', 'menu', 'status'].includes(cmd))
      return reply(...panel({ state, svc, mode, direct, paused, busy: pending.length }))
    if (cmd === 'keep') {
      if (!pending.length) {
        delete state.pending
        store.write(room, state)
      }
      return reply(...panel({ state, svc, mode, direct }))
    }
    if (cmd === 'settings')
      return reply(
        '**Session settings**\n\n' +
          (session ? strong(session.name) : 'Start a chat to manage it.'),
        [
          ...(session
            ? [
                [btn('Rename', '/rename'), btn('Archive', '/archive')],
                [btn('Compact', '/compact'), btn('Delete', '/delete', 'danger')],
              ]
            : []),
          [btn('Search', '/search'), btn('Archived', '/archived')],
          ...(direct ? [[btn('Import desktop snapshot', '/desktop')]] : []),
          back,
        ],
      )
    if ((cmd === 'rename' || cmd === 'search') && !arg) {
      if (pending.length || locks.has(room))
        return reply('Busy. Wait for the current task to finish.', [back])
      if (cmd === 'rename' && !session)
        return reply('Choose a conversation first.', [[btn('Sessions', '/sessions')]])
      store.write(inputKey, { action: cmd, active: state.active, expires: Date.now() + 120000 })
      return reply(
        cmd === 'rename'
          ? '**Rename chat**\n\nSend the new name within two minutes.'
          : '**Find a chat**\n\nSend a title or a few words from the conversation within two minutes.',
        [[btn('Cancel', '/menu')]],
      )
    }
    if (cmd === 'pick') {
      const [token, index] = arg.split('.')
      const choice = session?.choice
      if (
        !choice ||
        !m.callback ||
        choice.token !== token ||
        !/^\d$/.test(index) ||
        !choice.options[index] ||
        Date.now() > choice.expires ||
        pending.length ||
        locks.has(room) ||
        paused ||
        jobs.length >= 20
      )
        return reply('This choice is no longer available. Check the current conversation.', [back])
      cmd = 'ask'
      arg = 'I chose option ' + (Number(index) + 1) + ': ' + choice.options[index]
    }
    if (cmd === 'stop' || cmd === 'cancel') {
      if (current?.room !== room || (arg && arg !== current.token))
        return reply('Nothing running here.')
      current.controller.abort()
      return reply('Stop requested. Check for partial changes. Pending requests will continue.')
    }
    if (cmd === 'queue') {
      if (arg === 'clear') {
        clear((j) => j.room === room || (direct && paused && j.profile === profile()))
        return reply('Waiting requests cleared.', [back])
      }
      if (arg === 'resume' && paused && direct) {
        if (!jobs.every(belongs))
          return reply('Sign in with the original account or reconnect the group.')
        if (jobs[0]?.started) jobs.shift()
        paused = false
        persist()
        void pump()
        return reply('Resumed. Interrupted work was skipped to avoid duplicate changes.')
      }
      return reply(
        '**Task queue**\n\n' +
          (paused
            ? 'Paused after restart. DM /queue resume to skip interrupted work and run waiting jobs.\n'
            : '') +
          (pending
            .map(
              (j) =>
                (j.started ? 'Running   ' : 'Waiting   ') +
                strong(state.list[j.n - 1]?.name || 'Conversation') +
                '\n' +
                (title(j.request) || 'Attachment'),
            )
            .join('\n\n') || 'The queue is empty.'),
        [
          ...(pending.some((j) => !j.started) ? [[btn('Clear waiting', '/queue clear')]] : []),
          ...(paused && direct ? [[btn('Resume queue', '/queue resume')]] : []),
          back,
        ],
      )
    }
    if (locks.has(room)) return reply('Busy updating session settings.')
    if (commands.has(cmd)) {
      locks.add(room)
      try {
        return await manage({
          cmd,
          arg,
          state,
          room,
          store,
          reply,
          svc,
          direct,
          mode,
          blocked: pending.length > 0,
        })
      } finally {
        locks.delete(room)
      }
    }
    const compact = cmd === 'compact'
    if (cmd && cmd !== 'ask' && !compact) return reply(help, [back])
    if (compact && session?.provider === 'opencode')
      return reply('Compaction is available for Codex threads.', [back])
    if (compact && (!session || !route(session, svc).id))
      return reply('Send a request in a session first.')
    const request = compact ? '/compact' : cmd ? arg : stripped
    const quoted = m.quote?.text ? undefined : m.reply_to_message
    const files = compact ? [] : [media(quoted), media(m)].filter(Boolean)
    if (files.some(([, ext]) => ext === 'unsupported'))
      return reply('Send text, code, CSV, PDF, DOCX, XLSX or images.')
    if (!request && !files.length && !content(quoted) && !m.quote?.text) return reply(help)
    if (paused) return reply('Queue paused. DM /queue for recovery.')
    if (jobs.length >= 20) return reply('Queue full. Try later.')
    if (!session) {
      state.active = state.list.push({
        name: title(request) || 'Media',
        account: state.account,
        agent: state.agent,
        provider:
          state.provider ||
          (!state.account && svc?.openModel && !svc.profile() ? 'opencode' : 'codex'),
        model: state.model,
        effort: state.effort,
      })
      store.write(room, state)
    }
    if (session && !pending.length) {
      delete session.choice
      if (session.name === 'New conversation' && request) session.name = title(request)
      store.write(room, state)
    }
    const message = {
      chat: m.chat,
      message_id: m.message_id,
      is_topic_message: m.is_topic_message,
      message_thread_id: m.message_thread_id,
    }
    const selected = state.list[state.active - 1]
    identify(selected)
    if (route(selected, svc).provider === 'opencode' && !route(selected, svc).openModel)
      return reply('This agent is unavailable. Choose another with /provider.', [back])
    const job = {
      uid: selected.uid,
      key: route(selected, svc).key,
      flow: view === 'simple' ? 'solo' : undefined,
      profile: profile(),
      room,
      n: state.active,
      message,
      request,
      compact,
      ownVoice: Boolean(m.voice),
      direct,
      files,
      context: { reply: content(quoted), selection: m.quote?.text },
    }
    const submit = (permission) => {
      if (paused || jobs.length >= 20) return reply('Queue unavailable. Please resend later.')
      jobs.push({ ...job, permission })
      persist()
      if (current)
        return reply('**Added to the queue**\nPosition ' + (jobs.length - 1), [
          [btn('View queue', '/queue')],
        ])
      return pump()
    }
    if (direct && selected.permission === 'ask' && !compact && selected.provider !== 'opencode') {
      if (pending.length) return reply('Finish the current task before requesting approval.')
      return gate.ask(job, selected, reply, submit)
    }
    return submit(mode ? bounded(mode, selected.permission) : undefined)
  }
  return handle
}
