import { topicSessions } from '../telegram/topics.js'
import { permissions, bounded } from './permissions.js'
import { projectChecks } from '../projects/checks.js'
import { releaseMenu } from '../projects/release.js'
import { access } from '../telegram/ui.js'
import { teamMenu, settings, assigned, projectOf, planning } from '../projects/team.js'
import { memoryCommand, showPlan } from './planning.js'
import { groups } from '../telegram/groups.js'
import { projectCommand, createSession, changeSummary } from '../projects/projects.js'
import { btn, back, panel, morePanel, strong } from '../telegram/ui.js'
import { identify, route, providerLabel, nativeProvider } from '../storage/sessions.js'
import { taskQueue, budget } from './task-queue.js'
export { InputError } from './errors.js'
export { sessions } from '../storage/storage.js'
import { manage, commands, help, title } from '../telegram/commands.js'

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
  const links = groups(store, group)
  const mention = new RegExp('(^|\\s)@' + me.username + '\\b', 'ig')
  const gate = permissions(mode, btn, back, access)
  const checks = projectChecks(mode)
  const release = releaseMenu(mode)
  const locks = new Set()
  const settingTickets = new Map()
  const profile = () => (svc ? svc.namespace?.() || svc.profile?.() : 'test')
  const queue = taskQueue({
    store,
    run,
    send,
    svc,
    progress,
    belongs: (job) =>
      job.profile === profile() && (job.direct || links.ids.has(job.message.chat.id)),
  })
  const baseStore = store
  let shuttingDown = false
  async function handle(m) {
    if (shuttingDown) return
    const topics = topicSessions(baseStore, profile(), owner)
    const scopedRoom = topics.scope(m)
    const store = scopedRoom.store
    const direct = m.chat.type === 'private'
    if (m.from?.id !== owner || m.sender_chat || m.from.is_bot || (direct && m.chat.id !== owner))
      return
    const text = content(m).trim()
    const reply = (value, keys) => send(m, value, keys)
    const command = text.match(/^\/(\w+)(?:@(\w+))?(?:\s+([\s\S]*))?$/)
    if (command?.[2] && command[2].toLowerCase() !== me.username.toLowerCase()) return
    let cmd = command?.[1]?.toLowerCase()
    let arg = command?.[3]?.trim() || ''
    if (cmd === 'projects') cmd = 'project'
    if (direct && cmd !== 'release') release.cancel()
    if (cmd === 'topic') {
      if (!m.is_topic_message || direct || !links.ids.has(m.chat.id)) return
      cmd = 'project'
    }
    const stripped = text.replace(mention, '$1').trim()
    // Long polling can return hours-old requests after the host wakes up.
    if (
      !m.callback &&
      m.date &&
      Date.now() / 1000 - m.date > 1800 &&
      !['menu', 'help', 'status', 'health', 'sessions', 'usage', 'start'].includes(cmd)
    ) {
      if (
        direct ||
        (links.ids.has(m.chat.id) &&
          (command || stripped !== text || m.reply_to_message?.from?.id === me.id))
      ) {
        store.write('held/' + m.chat.id + '/' + m.message_id, {
          messageId: m.message_id,
          date: m.date,
        })
        return reply(
          'I was offline when this arrived. Please resend it if you still want me to act. Nothing was run.',
        )
      }
      return
    }
    if (direct && ['groups', 'allowgroup', 'disconnect'].includes(cmd))
      return links.manage(cmd, arg, reply, queue)
    if (!direct && cmd === 'link' && !links.ids.has(m.chat.id)) return reply('Send /connect in this group first, then /link in the project topic.')
    if (cmd === 'connect' && ['group', 'supergroup'].includes(m.chat.type))
      return links.connect(m.chat, reply)
    if (
      !direct &&
      (!links.ids.has(m.chat.id) ||
        (!command && stripped === text && m.reply_to_message?.from?.id !== me.id && !topics.target(m)))
    )
      return
    // Emergency controls precede authentication, onboarding and settings locks.
    if (['stop', 'cancel', 'pause', 'resume', 'stopall', 'logout', 'signout'].includes(cmd)) {
      if (['logout', 'signout', 'stopall'].includes(cmd) && !direct)
        return reply('Manage accounts and all tasks in private chat.')
      if (cmd === 'logout' || cmd === 'signout') {
        queue.emergency(arg || 'main')
        gate.cancel()
        checks.cancel()
        release.cancel()
        return svc?.logout
          ? svc.logout(arg || 'main', reply)
          : svc.switchAccount(false, reply)
      }
      if (cmd === 'stopall') {
        queue.emergency()
        gate.cancel()
        checks.cancel()
        release.cancel()
        return reply(
          'Stopped all tasks and cleared waiting requests. Check for partial changes.',
        )
      }
      const emergencyRoom = scopedRoom.room
      const selected = store.read(emergencyRoom).active
      if (m.callback) m.editId = m.message_id
      if (cmd === 'pause') {
        const held = queue.pause(emergencyRoom, selected, arg)
        return reply(held ? 'Paused. Change reasoning or model, then tap Resume.' : 'Nothing resumable here. Approved workflows and checks can be stopped with /stop.',
          held ? [[btn('Resume', '/resume ' + held), btn('Sessions', '/sessions')]] : [back])
      }
      if (cmd === 'resume') {
        const resumed = queue.resumeSession(emergencyRoom, selected, arg)
        return reply(resumed ? 'Continuing the saved task with this conversation’s current settings.' : 'No paused task here. Use /queue to inspect waiting work.')
      }
      if (!arg) {
        gate.cancel(store.read(emergencyRoom).list?.[selected - 1]?.uid)
        checks.cancel()
        release.cancel()
      }
      const stopped = queue.stop(emergencyRoom, selected, arg)
      if (!arg) queue.clear((j) => j.room === emergencyRoom && j.n === selected)
      return reply(
        stopped
          ? 'Stopped this task and cleared its waiting requests. Check for partial changes.'
          : arg
            ? 'That task is no longer running.'
            : 'Nothing running here. Waiting requests cleared.',
      )
    }
    if (cmd === 'help' && !svc?.onboarding) return reply(help, [back])
    if (cmd === 'health')
      return reply(
        '**Host health**\n\n' +
          (await svc.health()) +
          '\nJobs   ' +
          queue.jobs.length +
          (queue.paused ? ' (paused)' : ''),
        [[btn('Refresh', '/health')], back],
      )
    if (direct && !['grant', 'access'].includes(cmd)) {
      const selected = store.read(scopedRoom.room)
      const uid = selected.list?.[selected.active - 1]?.uid
      if (uid) gate.cancel(uid)
    }
    if (direct && cmd !== 'checks') checks.cancel()
    if (cmd === 'balance') cmd = 'accounts'
    if (cmd === 'tune') cmd = 'alerts'
    if (
      !direct &&
      ['inspect', 'setup', 'agents', 'signin', 'signout', 'browser', 'device', 'alerts', 'routing'].includes(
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
    if (cmd === 'addaccount') {
      if (!direct) return reply('Manage accounts in private chat.')
      return svc.add(arg, reply)
    }
    if (cmd === 'login') {
      if (!direct) return reply('Use this in a private message.')
      if (arg && !['browser', 'device'].includes(arg))
        return reply('Use /login browser on the bot PC or /login device for a device code.')
      const method = arg || (process.platform === 'win32' ? 'browser' : 'device')
      return svc.switchAccount(true, reply, method)
    }
    // Other accounts remain usable during a sign-in change.
    if (cmd === 'agents') cmd = 'provider'
    const alias =
      cmd === 'provider' && ['claude-open', 'gemini-open'].includes(arg)
        ? arg.split('-')[0]
        : undefined
    if (cmd === 'provider' && !alias && !['codex', 'opencode', 'claude', 'gemini'].includes(arg))
      return reply(
        '**Choose an agent**\n\nUse Codex for edits and attachments. Other agents can inspect code. Switching shares a short excerpt of the last turn. Provider charges may apply.',
        [
          [btn('Codex', '/provider codex'), btn('OpenCode', '/provider opencode')],
          ...['claude', 'gemini'].map((p) => [
            btn(
              svc?.native?.[p]
                ? providerLabel(p, svc)
                : (p === 'claude' ? 'Claude' : 'Gemini') +
                    (svc?.modelsByAgent?.[p] ? ' via OpenCode' : ' · setup'),
              '/provider ' + p,
            ),
          ]),
          ...['claude', 'gemini']
            .filter((p) => svc?.native?.[p] && svc?.modelsByAgent?.[p])
            .map((p) => [
              btn(
                (p === 'claude' ? 'Claude' : 'Gemini') + ' via OpenCode',
                '/provider ' + p + '-open',
              ),
            ]),
          back,
        ],
      )
    if (
      cmd === 'provider' &&
      arg !== 'codex' &&
      !svc?.native?.[arg] &&
      !(arg === 'opencode' ? svc?.openModel : svc?.modelsByAgent?.[alias || arg])
    )
      return reply(
        (arg === 'opencode' || alias
          ? 'Set '
          : 'Install and sign in to ' + providerLabel(arg, svc) + ' on the host, or set ') +
          (arg === 'opencode'
            ? 'OPENCODE_MODEL'
            : (alias || arg).toUpperCase() + '_OPENCODE_MODEL') +
          ' to an authorized provider/model on the host. No agent was changed.',
        [back],
      )
    if (
      !profile() ||
      (svc?.namespace &&
        !svc.profile() &&
        !Object.values(svc.modelsByAgent || { open: svc.openModel }).some(Boolean) &&
        !Object.keys(svc.native || {}).length &&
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
    const room = scopedRoom.room
    const state = store.read(room)
    const session = state.list[state.active - 1]
    m.sessionTag = () => state.list[state.active - 1]?.uid?.slice(0, 12) || 'none'
    if (m.callback && m.expectedSession !== undefined && m.expectedSession !== m.sessionTag())
      return reply('This button belongs to another chat. Open /menu for the current one.', [back])
    if (cmd === 'link') {
      if (direct || !m.is_topic_message) return reply('Use /link inside the project topic you want to connect.')
      if (!arg) {
        const sessions = baseStore.read(profile() + '/' + owner + '/0').list || []
        return reply('Choose the saved conversation for this topic. Future replies here will use that conversation and its context.',
          sessions.flatMap((s, i) => s && !s.archived ? [[btn(s.name, '/link ' + (i + 1))]] : []))
      }
      const linked = /^\d+$/.test(arg) && topics.bind(m, Number(arg))
      return reply(linked ? 'Linked to ' + strong(linked.name) + '. Send a task here to continue that conversation.' : 'Conversation unavailable. Open /link again.')
    }
    if (cmd === 'topics') {
      if (!direct) return reply('Open /topics in private chat.')
      const rows = [...links.ids].flatMap((id) =>
        store.topics(profile(), id).map((row) => ({ ...row, group: id })),
      )
      return reply(
        '**Topic projects**\n\n' +
          Object.entries(topics.entries()).filter(([key]) => links.ids.has(Number(key.split('/').at(-2)))).map(([key, link]) => strong(link.name) + ' · topic ' + key.split('/').at(-1)).join('\n') + '\n' +
          (rows
            ?.map((t) => 'Topic ' + t.id + '   ' + strong(t.project) + '   (' + t.group + ')')
            .join('\n') || 'Send /connect then /link in each project topic to attach a saved conversation.'),
        [back],
      )
    }
    if (cmd === 'diff' && !direct) return reply('Open /diff in a private worktree chat.')
    if (cmd === 'changes' || cmd === 'diff')
      return reply(await changeSummary(session, cmd === 'diff'), [
        ...(direct && session?.baseCommit && cmd === 'changes'
          ? [[btn('Preview diff', '/diff')]]
          : []),
        back,
      ])
    if (cmd === 'history') {
      const rows = session?.runs || []
      return reply(
        '**Recent tasks**\n\n' +
          (rows.length
            ? rows
                .map(
                  (r) =>
                    new Date(r.started).toISOString().slice(5, 16).replace('T', ' ') +
                    ' UTC\n' +
                    r.outcome +
                    ' · ' +
                    r.provider +
                    ' · ' +
                    r.workflow +
                    ' · ' +
                    Math.ceil(r.duration / 1000) +
                    's' +
                    (r.tokens == null ? '' : ' · ' + r.tokens + ' tokens'),
                )
                .join('\n\n')
            : 'No tasks recorded for this session yet.'),
        [back],
      )
    }
    const pending = queue.local(room, state.active)
    const project = projectOf(session, state)
    if (cmd === 'budget') {
      if (!direct) return reply('Manage project budgets in private chat.')
      const account = budget(store, profile(), project)
      if (arg) {
        if (arg !== 'off' && !/^[1-9]\d{0,11}$/.test(arg))
          return reply('Use /budget 100000 or /budget off.')
        account.set(arg === 'off' ? 0 : Number(arg))
      }
      const { limit, used } = budget(store, profile(), project)
      return reply(
        '**Daily budget · ' +
          project +
          '**\n\n' +
          used +
          ' reported tokens used\n' +
          (limit ? 'Limit ' + limit + ' tokens' : 'No limit') +
          '\nResets at midnight UTC. Tasks already running can exceed the limit. Unreported usage is excluded.\n\n/budget 100000 · /budget off',
        [back],
      )
    }
    const configuredTeam = settings(store, profile(), project)
    const view = state.views?.[project]
    if (cmd === 'release') {
      if (!direct) return reply('Prepare releases in private chat.')
      if (locks.has(room) || queue.workspaceBusy(session?.workspace) || session?.plan)
        return reply('Finish pending work before preparing a release.', [back])
      locks.add(room)
      try {
        return await release.open({
          session,
          room,
          project,
          view,
          reply,
          arg,
          callback: m.callback,
          svc,
          store,
        })
      } finally {
        locks.delete(room)
      }
    }
    if (cmd === 'checks')
      return checks.open({
        store,
        team: configuredTeam,
        session,
        direct,
        arg,
        reply,
        room,
        view:
          view ||
          (configuredTeam.revision || session?.workflow === 'reviewed' ? 'advanced' : 'simple'),
        queue,
        svc,
        message: m,
        profile: profile(),
        n: state.active,
        busy: locks.has(room),
      })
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
        inspect:
          ((view !== 'simple' && configuredTeam.roles.developer?.provider) ||
            session?.provider ||
            'codex') !== 'codex',
      })
    if (cmd === 'mode') {
      if (!['simple', 'advanced'].includes(arg))
        return reply(
          'Choose a mode for this project in this chat. Simple sends normal messages directly to your agent. Advanced restores saved workflows.',
          [[btn('Simple', '/mode simple'), btn('Advanced', '/mode advanced')], back],
        )
      if (locks.has(room) || session?.plan)
        return reply('Resolve your pending plan before changing modes.', [back])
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
    const team =
      view === 'simple' && !session?.plan
        ? { roles: {}, revision: configuredTeam.revision, flow: 'solo' }
        : configuredTeam
    const memoryKey = 'notes/' + room + '/' + project
    if (cmd === 'team' || cmd === 'cfg' || cmd === 'brief') {
      if (!direct) return reply('Configure the project team in private chat.')
      if (locks.has(room)) return reply('Settings are being updated.')
      locks.add(room)
      try {
        return await teamMenu({
          cmd,
          arg,
          store,
          profile: profile(),
          project,
          svc,
          reply,
          callback: m.callback,
          account: session?.account,
        })
      } finally {
        locks.delete(room)
      }
    }
    if (['remember', 'forget', 'memory'].includes(cmd))
      return memoryCommand({ store, key: memoryKey, cmd, arg, reply, project })
    const plan = cmd === 'draft' ? session?.findings : session?.plan
    let action, feedback
    if (cmd === 'proposal')
      return plan
        ? reply(...showPlan(plan))
        : reply('No pending plan. Use /plan followed by a task.')
    if (cmd === 'draft') {
      if (
        !m.callback ||
        !plan ||
        plan.token !== arg ||
        plan.expires <= Date.now() ||
        session.plan ||
        plan.source.team.revision !== team.revision
      )
        return reply('These findings are no longer current. Run /research again.')
      action = 'revise'
    }
    if (['approve', 'revise', 'reject'].includes(cmd)) {
      const [token, ...rest] = arg.split(/\s+/)
      if (
        !plan ||
        plan.token !== token ||
        plan.uid !== session.uid ||
        plan.project !== project ||
        plan.workspace !== session.workspace
      )
        return reply('Plan unavailable. Open /proposal in the original session.')
      if (pending.length || locks.has(room)) return reply('Wait for the current task to finish.')
      if (cmd === 'reject') {
        delete session.plan
        store.saveSession(room, state.active, session)
        return reply('Plan cancelled. No development started.', [back])
      }
      if (cmd === 'approve') {
        if (
          !m.callback ||
          plan.expires <= Date.now() ||
          plan.source.team.revision !== team.revision ||
          JSON.stringify(plan.source.notes) !== JSON.stringify(store.read(memoryKey).notes || [])
        )
          return reply(
            'Open /proposal. If the plan expired or settings or notes changed, revise before approving.',
          )
        action = 'approve'
      } else {
        feedback = rest.join(' ')
        if (!feedback) {
          store.write('revision/' + room, { uid: session.uid, token, expires: Date.now() + 300000 })
          return reply(
            'Send your revision instructions within five minutes. Use /proposal to go back.',
          )
        }
        action = 'revise'
      }
    }
    if (!cmd && plan && stripped) {
      const revision = store.read('revision/' + room)
      if (
        revision.token === plan.token &&
        revision.uid === session.uid &&
        revision.expires > Date.now()
      ) {
        action = 'revise'
        feedback = stripped
        store.write('revision/' + room, {})
      }
    }
    if (action) cmd = 'ask'
    if (
      plan &&
      ['provider', 'account', 'model', 'workflow', 'effort', 'compact', 'fresh'].includes(cmd)
    )
      return reply('Resolve the pending plan in /proposal first.')
    if (cmd === 'fresh') {
      const current = session && route(assigned(session, team), svc)
      if (!current || current.provider === 'codex')
        return reply('Select an inspection agent first.')
      if (pending.length || locks.has(room)) return reply('Wait for this task to finish.')
      if (arg !== 'confirm')
        return reply(
          'Start a fresh ' +
            providerLabel(current.provider, svc) +
            ' thread? The previous thread stays on its host. The next request includes the last turn when available.',
          [[btn('Start fresh', '/fresh confirm')], back],
        )
      delete session.threads?.[current.key]
      delete session.choice
      session.lastKey = 'handoff'
      store.write(room, state)
      return reply('Ready for a fresh ' + providerLabel(current.provider, svc) + ' thread.', [back])
    }
    if (team.roles.developer && ['provider', 'model', 'effort'].includes(cmd))
      return reply(
        'The project developer is set in /team ' +
          project +
          '. Choose Use default there to restore session controls.',
      )
    if (view !== 'simple' && team.flow && cmd === 'workflow')
      return reply(
        'The project workflow is ' +
          team.flow +
          '. Change it in /team ' +
          project +
          ' or select Session there.',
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
        state.provider = arg === 'codex' || svc?.native?.[arg] ? arg : 'opencode'
        state.agent = alias || (nativeProvider(arg) && !svc?.native?.[arg] ? arg : undefined)
        settingTickets.delete(room + '/' + state.active)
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
        settingTickets.delete(room + '/' + state.active)
        store.write(room, state)
        return reply('Switched to ' + (svc.accountLabel?.(arg) || arg) + ' account for new conversations here.', [
          [btn('New chat', '/new')],
          back,
        ])
      }
      if (!session)
        return reply('Start or select a new conversation first.', [
          [btn('New chat', '/new'), btn('Sessions', '/sessions')],
        ])
      if (locks.has(room)) return reply('Settings are being updated.', [back])
      if (cmd === 'account') {
        if (!svc.available(arg)) return reply('Choose a signed-in account.', [back])
        if ((session.account || 'main') === arg && (session.provider || 'codex') === 'codex')
          return reply(...panel({ state, svc, mode, direct }))
        delete session.agent
        session.account = arg
        session.lastAccountUsed = arg
        session.provider = 'codex'
        delete session.model
        delete session.effort
      }
      if (cmd === 'provider') {
        if (arg !== 'codex' && session.snapshot)
          return reply('Finish the pending desktop import with Codex first.', [back])
        if (arg === 'codex' && svc?.available && !svc.available(session.account || 'main'))
          return reply('Connect a Codex account in private chat.', [back])
        session.provider = arg === 'codex' || svc?.native?.[arg] ? arg : 'opencode'
        session.agent = alias || (nativeProvider(arg) && !svc?.native?.[arg] ? arg : undefined)
      }
      if (cmd === 'workflow') {
        if (!['solo', 'reviewed'].includes(arg))
          return reply(
            '**Workflow**\n\nSolo uses one agent. Reviewed shares the request, answer and available source excerpts with the reviewers in /team. Provider charges may apply.',
            [[btn('Solo', '/workflow solo'), btn('Reviewed', '/workflow reviewed')], back],
          )
        if (
          arg === 'reviewed' &&
          (session.provider || 'codex') === 'codex' &&
          !svc.openModel &&
          !team.roles.reviewer
        )
          return reply('Set OPENCODE_MODEL on the host first.', [back])
        session.workflow = arg
        state.views = { ...state.views, [project]: 'advanced' }
      }
      if (pending.some(j => j.check || j.approved))
        return reply('Stop the approved workflow before changing its execution settings.', [back])
      const resumeAfterChange = pending.length > 0 && !pending.some(j => j.held)
      if (pending.length) queue.pause(room, state.active)
      settingTickets.delete(room + '/' + state.active)
      delete session.choice
      store.write(room, state)
      queue.rebind(room, state.active, cmd === 'workflow' ? arg : undefined)
      if (resumeAfterChange) queue.resumeSession(room, state.active)
      const [text, buttons] = panel({ state, svc, mode, direct, taskStatus: queue.status(room, state.active) })
      return reply((cmd === 'account' && direct
        ? 'Switched to ' + (svc.accountLabel?.(arg) || arg) + ' account.\n\n' : '') + text, buttons)
    }
    if (cmd === 'download') {
      if (!direct) return reply('Files can only be downloaded in DM.')
      try {
        return await download(arg)
      } catch {
        return reply('Use /download filename for a file in the outbox, up to 12 MiB.')
      }
    }
    if (cmd === 'usage' && (assigned(session || state, team).provider || 'codex') !== 'codex')
      return reply(
        '**' +
          providerLabel(assigned(session || state, team).provider, svc) +
          '**\n' +
          (team.roles.developer?.model || route(session || state, svc).selectedModel) +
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
    if (cmd === 'tools') return reply(...morePanel({ state, direct, svc }))
    if (['start', 'menu', 'status'].includes(cmd))
      return reply(
        ...panel({ state, svc, mode, direct, team, taskStatus: queue.status(room, state.active) }),
      )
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
      if (locks.has(room)) return reply('Settings are being updated.', [back])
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
        queue.jobs.length >= 20
      )
        return reply('This choice is no longer available. Check the current conversation.', [back])
      cmd = 'ask'
      arg = 'I chose option ' + (Number(index) + 1) + ': ' + choice.options[index]
    }
    if (cmd === 'queue') {
      if (arg === 'retry' && direct) {
        await queue.retryDeliveries()
        return reply(queue.deliveries.length ? 'Some replies are still waiting for Telegram. Try again later.' : 'All saved replies delivered.', [back])
      }
      if (arg === 'clear') {
        queue.clear(
          (j) =>
            (j.room === room && j.n === state.active) || (direct && j.profile === profile()),
        )
        return reply('Waiting requests cleared.', [back])
      }
      if (arg === 'resume' && queue.paused && direct) {
        if (!queue.resume())
          return reply(
            'Check /accounts and reconnect missing logins or the original group. Waiting tasks are still saved.',
          )
        return reply('Resumed. Interrupted work was skipped to avoid duplicate changes.')
      }
      const visible = direct ? queue.jobs.filter((j) => j.profile === profile()) : pending
      return reply(
        '**Task queue**\n\n' +
          (direct && queue.deliveries.length ? queue.deliveries.length + ' completed replies waiting for delivery.\n\n' : '') +
          (queue.paused
            ? 'Paused after restart. DM /queue resume to skip interrupted work and run waiting jobs.\n'
            : '') +
          (visible
            .map(
              (j) =>
                (j.started
                  ? 'Running   '
                  : j.held || j.recovered
                    ? 'Paused   '
                    : queue.blocked(j)
                    ? 'Blocked · check account/settings   '
                    : 'Waiting   ') +
                strong(store.read(j.room).list[j.n - 1]?.name || 'Conversation') +
                '\n' +
                (title(j.request) || 'Attachment'),
            )
            .join('\n\n') || 'The queue is empty.'),
        [
          ...(direct && queue.deliveries.length ? [[btn('Retry replies', '/queue retry')]] : []),
          ...(visible.some((j) => !j.started)
            ? [[btn('Clear waiting', '/queue clear')]]
            : []),
          ...(queue.paused && direct && visible.length
            ? [[btn('Resume queue', '/queue resume')]]
            : []),
          ...(direct && visible.length
            ? [[btn('Stop all tasks', '/stopall', 'danger')]]
            : []),
          back,
        ],
      )
    }
    if (locks.has(room) && !['sessions', 'archived', 'search', 'model', 'effort'].includes(cmd)) return reply('Busy updating session settings.')
    if (cmd === 'project' || cmd === 'worktree') {
      locks.add(room)
      try {
        return await projectCommand({
          cmd,
          arg,
          state,
          room,
          store,
          svc,
          reply,
          direct,
          busy: queue.workspaceBusy,
        })
      } finally {
        locks.delete(room)
      }
    }
    if (commands.has(cmd)) {
      const settingsCommand = cmd === 'model' || cmd === 'effort'
      const settingKey = room + '/' + state.active
      const ticket = {}
      if (settingsCommand && arg) settingTickets.set(settingKey, ticket)
      const lock = cmd === 'desktop'
      if (lock) locks.add(room)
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
          blocked: (n) => queue.local(room, n).length > 0,
          taskStatus: (n) => queue.status(room, n),
          changeSetting: mutate => {
            if (settingTickets.get(settingKey) !== ticket) return reply('A newer settings change replaced this one.')
            const n = state.active
            const running = queue.running(room, n)
            if (queue.local(room, n).some(j => j.check || j.approved))
              return reply('Stop this approved workflow before changing its execution settings.', [back])
            const latest = store.read(room)
            const target = latest.list[n - 1] || latest
            if (session && target.uid !== session.uid) return reply('This conversation changed. Open its settings again.')
            const expected = session || state
            if (JSON.stringify([target.provider, target.account, target.agent]) !== JSON.stringify([expected.provider, expected.account, expected.agent])) return reply('The agent or account changed. Open settings again.')
            if (running) queue.pause(room, n)
            mutate(target)
            store.write(room, latest)
            if (running) queue.resumeSession(room, n)
            return reply(...panel({ state: latest, svc, mode, direct, taskStatus: queue.status(room, n) }))
          },
        })
      } finally {
        if (lock) locks.delete(room)
      }
    }
    const steering = cmd === 'steer' || (!cmd && Boolean(queue.running(room, state.active)))
    if (cmd === 'steer') cmd = 'ask'
    const override = ['plan', 'research', 'discovery', 'auto'].includes(cmd) ? cmd : undefined
    if (override) cmd = 'ask'
    const compact = cmd === 'compact'
    if (cmd && cmd !== 'ask' && !compact) return reply(help, [back])
    if (compact && session && (assigned(session, team).provider || 'codex') !== 'codex')
      return reply('Compaction is available for Codex threads.', [back])
    if (compact && (!session || !route(assigned(session, team), svc).id))
      return reply('Send a request in a session first.')
    if (plan && !action)
      return reply('Resolve the pending plan in /proposal or open /new for another task.')
    if (pending.some((j) => j.preparing || j.approved))
      return reply('Wait for this plan or implementation to finish.')
    if (pending.some(j => j.recovered)) return reply('This conversation has waiting work from before the restart. Open /queue to resume or clear it. Other conversations remain available.', [[btn('Queue', '/queue')]])
    const request = action ? plan.source.request : compact ? '/compact' : cmd ? arg : stripped
    const quoted = m.quote?.text ? undefined : m.reply_to_message
    const files = action
      ? plan.source.files
      : compact
        ? []
        : [media(quoted), media(m)].filter(Boolean)
    if (files.some(([, ext]) => ext === 'unsupported'))
      return reply('Send text, code, CSV, PDF, DOCX, XLSX or images.')
    if (!action && !request && !files.length && !content(quoted) && !m.quote?.text)
      return reply(help)
    if (queue.jobs.length >= 20) return reply('Queue full. Try later.')
    if (!session) {
      state.active = state.list.push(createSession(state, svc, { name: title(request) || 'Media' }))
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
    message.sessionTagValue = selected.uid.slice(0, 12)
    selected.workspace ||= svc?.workspace
    store.write(room, state)
    const activeTeam = team
    const target = route(assigned(selected, activeTeam), svc)
    const flow = compact
      ? 'solo'
      : action === 'approve'
        ? team.review
          ? 'reviewed'
          : 'solo'
        : action === 'revise'
          ? 'plan'
          : override || target.workflow
    const preparing = planning(flow) || flow === 'research'
    if (preparing && pending.length) return reply('Finish queued tasks before planning.')
    if (action === 'approve' && plan.key !== target.key)
      return reply('The selected login changed. Revise the plan first.')
    if (action === 'approve' && target.provider !== 'codex')
      return reply(
        providerLabel(target.provider, svc) +
          ' is inspection only. Select a Codex developer in /team and revise the plan.',
      )
    if (selected.snapshot && target.provider !== 'codex')
      return reply('Use a Codex developer for a pending desktop import.')
    if (
      flow === 'reviewed' &&
      !team.roles.reviewer &&
      target.provider === 'codex' &&
      !svc?.openModel
    )
      return reply('Configure a reviewer in /team first.')
    if (
      svc?.available &&
      (target.provider === 'codex' ||
        (flow === 'reviewed' && (team.roles.reviewer?.provider || 'codex') === 'codex')) &&
      !svc.available(target.account)
    )
      return reply('Choose a signed-in Codex login in /accounts.')
    if (
      nativeProvider(target.provider) &&
      !svc?.native?.[target.provider]?.models.includes(
        team.roles.developer?.model || target.selectedModel,
      )
    )
      return reply('Choose an installed agent and model in /provider or /team.', [back])
    if (target.provider === 'opencode' && !target.selectedModel && !team.roles.developer?.model)
      return reply('This agent is unavailable. Choose another with /provider.', [back])
    if (budget(store, profile(), selected.project).reached)
      return reply(
        'Project budget reached. Check /budget in private chat. This request did not run.',
        [back],
      )
    const job = {
      team: activeTeam,
      flow,
      preparing,
      notes: action === 'approve' ? plan.source.notes : store.read(memoryKey).notes || [],
      ...(action === 'approve'
        ? {
            approved: {
              plan: plan.plan,
              findings: plan.findings,
              feedback: plan.feedback,
              token: plan.token,
              expires: plan.expires,
            },
          }
        : {}),
      ...(action === 'revise'
        ? { previousPlan: { plan: plan.plan, findings: plan.findings }, feedback }
        : {}),
      uid: selected.uid,
      key: target.key,
      profile: profile(),
      room,
      n: state.active,
      message,
      request,
      compact,
      ownVoice: action ? plan.source.ownVoice : Boolean(m.voice),
      direct,
      files,
      context: action ? plan.source.context : { reply: content(quoted), selection: m.quote?.text },
    }
    const submit = (permission) => {
      if (steering) {
        const interrupted = queue.running(room, state.active)
        if (interrupted) {
          const previous =
            queue
              .local(room, state.active)
              .filter((j) => j.steering)
              .at(-1) || interrupted
          job.steering = true
          job.request =
            previous.request +
            '\n\nOwner update (continue the same task, incorporating this change):\n' +
            request
          job.context = { ...previous.context, ...job.context }
          job.files = [...(previous.files || []), ...job.files]
          queue.stop(room, state.active, undefined, true)
        }
      }
      if (queue.jobs.length >= 20)
        return reply('Queue unavailable. Please resend later.')
      queue.enqueue({ ...job, permission, ...(queue.local(room, state.active).some(j => j.held) ? { held: true } : {}) })
      if (queue.local(room, state.active).some(j => j.held)) {
        const token = queue.pause(room, state.active)
        return reply('Saved. This conversation is paused. Resume it when you are ready.',
          [[btn('Resume', '/resume ' + token), btn('View queue', '/queue')]])
      }

      const hadRunning = Boolean(queue.current)
      const execution = queue.pump()
      if (hadRunning) {
        void execution
        return reply(
          steering
            ? 'Update received. Restarting this turn with your correction and saved conversation.'
            : queue.status(room, state.active) === 'Running'
              ? 'Started in parallel.'
              : 'Queued for this account or workspace.',
          [[btn('View queue', '/queue')]],
        )
      }
      return execution
    }
    if (
      direct &&
      selected.permission === 'ask' &&
      !compact &&
      !preparing &&
      target.provider === 'codex'
    ) {
      if (pending.length) return reply('Finish the current task before requesting approval.')
      return gate.ask(job, selected, reply, submit)
    }
    return submit(mode ? bounded(mode, selected.permission) : undefined)
  }
  handle.shutdown = () => {
    shuttingDown = true
    gate.cancel()
    checks.cancel()
    release.cancel()
    queue.shutdown()
  }
  return handle
}
