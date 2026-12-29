import { deliveryQueue } from './delivery.js'
import { randomBytes } from 'node:crypto'
import { resolve, relative, isAbsolute, sep } from 'node:path'
import { realpathSync } from 'node:fs'
import { identify, route, effective, nativeProvider } from '../storage/sessions.js'
import { btn, splitChoices } from '../telegram/ui.js'
import { assigned, settings } from '../projects/team.js'
import { showPlan } from './planning.js'
import { InputError, CapacityError, ProviderError } from './errors.js'
import { taskFooter } from '../telegram/telegram.js'
import pkg from '../../package.json' with { type: 'json' }
const nonce = () => randomBytes(8).toString('hex')

// Count reported tokens across every room on the same project, regardless of provider.
export function budget(store, profile, project = 'default', now = Date.now()) {
  const key = 'budget/' + profile + '/' + project
  const day = new Date(now).toISOString().slice(0, 10)
  const saved = store.read(key)
  const used = saved.day === day ? saved.used || 0 : 0
  const limit = saved.limit || 0
  return {
    used,
    limit,
    reached: limit > 0 && used >= limit,
    set(value) {
      store.write(key, { day, used, limit: value })
    },
    add(count) {
      store.write(key, { day, used: used + count, limit })
    },
  }
}

// Fence uncooperative providers on cancellation, including late callbacks.
function abortable(work, signal) {
  let abort
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  return Promise.race([work, cancelled]).finally(() =>
    signal.removeEventListener('abort', abort),
  )
}

// Serialize shared sessions/workspaces; independent projects may share a login.
export function taskQueue({ store, run, send, svc, progress, belongs }) {
  const deliveries = deliveryQueue({ store, send, belongs })
  const update = store.read('host-update')
  if (update.status === 'pending' && update.version === pkg.version && belongs(update)) {
    if (!deliveries.items.some(item => item.updateId === update.commit))
      deliveries.add({ ...update, updateId: update.commit,
        answer: '**Update installed**\nVersion ' + pkg.version + ' is running. The update waited for completed replies before restarting.',
      })
    store.write('host-update', { ...update, status: 'announced' })
  }
  const recovered = store.read('jobs').queue || []
  const jobs = recovered.filter((j) => {
    if (!j || j.started || j.check || !belongs(j)) return false
    const session = store.read(j.room).list?.[j.n - 1]
    return session && (!j.uid || session.uid === j.uid)
  })
  const persist = () => store.write('jobs', { queue: jobs })
  function preserve(job) {
    if (!job.direct || job.check || job.approved || typeof job.room !== 'string') return
    const session = store.read(job.room).list?.[job.n - 1]
    if (!session || (job.uid && session.uid !== job.uid)) return
    let continuation = jobs.find(j => !j.started && j.continuing && j.room === job.room && j.n === job.n)
    if (!continuation) {
      continuation = { ...job, held: true, continuing: true, resumeToken: nonce() }
      for (const key of ['started', 'jobId', 'cardId', 'startedAt', 'lastActiveAt', 'tokens']) delete continuation[key]
      const index = jobs.findIndex(j => !j.started && j.room === job.room && j.n === job.n)
      jobs.splice(index < 0 ? jobs.length : index, 0, continuation)
    }
    continuation.resumeToken ||= nonce()
    if (job.cardId) continuation.pausedCard = { editId: job.cardId, message: job.message }
    for (const waiting of jobs) if (!waiting.started && waiting.room === job.room && waiting.n === job.n) waiting.held = true
    return continuation
  }
  for (const job of recovered) {
    if (!job?.started || !belongs(job) || deliveries.items.some(item => item.jobId && item.jobId === job.jobId)) continue
    const continuation = preserve(job)
    deliveries.add({ ...job, editId: job.cardId,
      answer: continuation
        ? '**Paused for a host restart**\nYour request is saved. Check any partial changes, then tap Resume to continue.'
        : '**Interrupted by a host restart**\nCheck partial changes before starting this task again.',
      keys: continuation ? [[btn('Resume', '/resume ' + continuation.resumeToken)]] : undefined,
      ...(continuation ? { control: continuation.resumeToken } : {}),
      footer: job.startedAt ? taskFooter(Math.max(0, (job.lastActiveAt || job.startedAt) - job.startedAt), job.tokens) : '',
    })
  }
  for (const job of jobs) if (!job.held) job.recovered = true
  persist()
  void deliveries.flush()
  const active = new Map()
  let scheduling, reschedule = false
  let paused = false
  const executionSession = (job, session) => job.autoAccount
    ? { ...session, account: job.autoAccount } : session
  function resources(job) {
    const session = store.read(job.room).list?.[job.n - 1]
    const selected = session && executionSession(job, session)
    const target = selected && route(job.team ? assigned(selected, job.team) : selected, svc)
    return {
      account: target?.account || 'main',
      thread: target?.id,
      key: target?.key,
      workspace: session?.workspace || svc?.workspace,
    }
  }
  function conflicts(a, b) {
    if (a.room === b.room && a.n === b.n) return true
    const x = resources(a),
      y = resources(b)
    if (x.thread && x.thread === y.thread && x.key === y.key) return true
    if (!x.workspace || !y.workspace) return true
    return overlaps(x.workspace, y.workspace)
  }
  function overlaps(a, b) {
    if (!a || !b) return true
    const canonical = path => {
      try { return realpathSync.native(path) } catch { return resolve(path) }
    }
    const nested = (a, b) => {
      const path = relative(canonical(a), canonical(b))
      return !path || (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path))
    }
    return nested(a, b) || nested(b, a)
  }
  const local = (room, n) => jobs.filter((j) => j.room === room && (n == null || j.n === n))
  function ready(job) {
    try {
      return runnable(job)
    } catch {
      return false
    }
  }
  function runnable(job) {
    if (job.held || job.recovered || !belongs(job)) return false
    const session = store.read(job.room).list[job.n - 1]
    if (!session || (job.uid && session.uid !== job.uid)) return false
    // Only the live, confirmed job has a runner. A restart cannot replay it.
    if (job.check) return job.direct && typeof job.execute === 'function'
    const target = route(job.team ? assigned(session, job.team) : session, svc)
    if (job.approved && session.plan?.token !== job.approved.token) return false
    if (job.key && job.key !== target.key) return false
    if (
      nativeProvider(target.provider) &&
      !svc?.native?.[target.provider]?.models.includes(
        job.team?.roles?.developer?.model || target.selectedModel,
      )
    )
      return false
    if (
      target.provider === 'opencode' &&
      !target.selectedModel &&
      !job.team?.roles?.developer?.model
    )
      return false
    return (
      !svc?.available ||
      (target.provider !== 'codex' &&
        ((job.flow || target.workflow) !== 'reviewed' ||
          (job.team?.roles?.reviewer?.provider || 'codex') !== 'codex')) ||
      svc.available(target.account)
    )
  }
  const canRoute = (job, session, target) => job.direct && !job.check && !job.approved && !job.compact &&
    !session.snapshot && target.provider === 'codex' && (job.flow || target.workflow) === 'solo'
  function pump() {
    void deliveries.flush()
    if (paused) return
    if (svc?.autoRouting?.()) return pumpAutomatic()
    const started = []
    for (const job of jobs) {
      if (active.size >= 5) break
      if (active.has(job) || job.started || !ready(job)) continue
      if ([...active.keys()].some((other) => conflicts(job, other))) continue
      started.push(execute(job))
    }
    return Promise.allSettled(started)
  }
  function pumpAutomatic() {
    reschedule = true
    if (scheduling) return scheduling
    const started = []
    const scan = async () => {
      do {
        reschedule = false
        for (const job of jobs.slice()) {
          if (paused || active.size >= 5) break
          if (!jobs.includes(job) || active.has(job) || job.started || !ready(job)) continue
          delete job.autoAccount
          if ([...active.keys()].some(other => conflicts(job, other))) continue
          const session = store.read(job.room).list[job.n - 1]
          const target = route(job.team ? assigned(session, job.team) : session, svc)
          if (canRoute(job, session, target)) {
            const account = await svc.chooseAccount(target.account)
            // Stop/sign-out can remove a request while its quota lookup is pending.
            if (!jobs.includes(job) || paused || !ready(job)) continue
            const latest = store.read(job.room).list[job.n - 1]
            const currentTarget = route(job.team ? assigned(latest, job.team) : latest, svc)
            if (currentTarget.key !== target.key || currentTarget.selectedModel !== target.selectedModel) {
              reschedule = true
              continue
            }
            if (!account) {
              jobs.splice(jobs.indexOf(job), 1)
              persist()
              void Promise.resolve(send(job.message,
                'No connected Codex login has confirmed remaining capacity. Check /accounts and retry after a reset. This request did not run.',
              )).catch(() => {})
              continue
            }
            if (svc.available && !svc.available(account)) continue
            job.autoAccount = account
          }
          if ([...active.keys()].some(other => conflicts(job, other))) continue
          started.push(execute(job))
        }
      } while (reschedule && !paused)
    }
    // Keep scheduling separate from execution so completions can start waiting jobs.
    scheduling = scan().finally(() => { scheduling = undefined })
    return scheduling.then(() => Promise.allSettled(started))
  }
  async function execute(job) {
    const { room, n, message } = job
    const controller = new AbortController()
    const current = { ...job, controller, token: nonce() }
    active.set(job, current)
    const state = store.read(room)
    const session = state.list[n - 1]
    let savedSession = structuredClone(session)
    const saveWorking = () => {
      const latest = store.read(room).list[n - 1]
      if (latest?.uid !== session.uid) throw Error('Session changed')
      for (const key of new Set([...Object.keys(savedSession), ...Object.keys(session)])) {
        if (JSON.stringify(savedSession[key]) === JSON.stringify(session[key])) continue
        if (key === 'threads') latest.threads = { ...latest.threads, ...session.threads }
        else if (key in session) latest[key] = session[key]
        else delete latest[key]
      }
      store.saveSession(room, n, latest)
      savedSession = structuredClone(session)
    }
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1800000)])
    let display
    try {
      if (!session || job.started || (job.uid && job.uid !== session.uid)) {
        paused = true
        return
      }
      if (!job.check && budget(store, job.profile, session.project).reached) {
        await send(
          message,
          'Project budget reached. Check /budget in private chat. This request did not run.',
        )
        return
      }
      job.started = true
      job.startedAt = Date.now()
      job.jobId ||= nonce()
      persist()
      display = progress?.(
        message,
        n,
        job.compact,
        session.name,
        '/stop ' + current.token,
        job.check,
        !job.check && !job.approved ? '/pause ' + current.token : undefined,
        id => { job.cardId = id; job.lastActiveAt = Date.now(); persist() },
      )
      let answer, buttons, checked
      const started = Date.now()
      let outcome = 'Completed',
        tokens = null
      const assignment = job.team?.roles?.developer
      const provider = assignment?.provider || session.provider || 'codex'
      function usage(count) {
        if (signal.aborted) return
        if (Number.isFinite(count) && count >= 0) {
          tokens = (tokens ?? 0) + count
          job.tokens = tokens
          job.lastActiveAt = Date.now()
          persist()
          budget(store, job.profile, session.project, started).add(count)
        }
        display?.usage?.(count)
      }
      if (job.check) {
        try {
          const result = await abortable(
            job.execute(
              session,
              signal,
              (...args) => { if (!signal.aborted) display?.update?.(...args) },
              usage,
              () => budget(store, job.profile, session.project).reached,
            ),
            signal,
          )
          answer = result.answer
          outcome = result.outcome
          checked = result.checked
          buttons = [[btn('Changes', '/changes'), btn('History', '/history')]]
        } catch (error) {
          outcome = signal.aborted ? 'Stopped' : 'Failed'
          answer =
            error instanceof InputError
              ? error.message
              : 'Could not complete checks. Verify the worktree and project script.'
        }
        return await finish(job.checkAgent || 'local')
      }
      try {
        identify(session)
        const attempted = new Set()
        while (true) {
          signal.throwIfAborted()
          const selected = executionSession(job, session)
          const target = route(job.team ? assigned(selected, job.team) : selected, svc)
          const login = svc?.select?.(target.account) || svc
          const transfer =
            session.lastKey && session.lastKey !== target.key ? session.handoff : undefined
          if (job.approved) {
            const project = session.project || 'default'
            if (
              settings(store, job.profile, project).revision !== job.team.revision ||
              session.workspace !== session.plan.workspace ||
              JSON.stringify(job.notes) !==
                JSON.stringify(store.read('notes/' + room + '/' + project).notes || [])
            )
              throw new InputError(
                'The plan settings changed while waiting. Open /proposal and revise before running.',
              )
            if (job.approved.expires <= Date.now())
              throw new InputError(
                'Approval expired before execution. Revise the plan with /proposal.',
              )
            delete session.plan
            saveWorking()
          }
          if (job.direct && target.provider === 'codex') {
            const previousAccount = session.lastAccountUsed || session.account || 'main'
            if (previousAccount !== target.account) {
              void Promise.resolve().then(() => send(message,
                'Switched to ' + (svc?.accountLabel?.(target.account) || target.account) + ' account.',
              )).catch(() => {})
            }
            session.lastAccountUsed = target.account
            saveWorking()
          }
          const developer = job.team?.roles.developer
          attempted.add(target.account)
          let result
          try {
            result = await abortable(
              run({
                ...job,
                signal,
                ...target,
                workflow: job.flow || target.workflow,
                workspace: session.workspace,
                model: developer?.model || target.selectedModel,
                codexModel: effective(selected, svc).model,
                openModel: svc?.openModel,
                effort:
                  !developer && target.provider === 'codex'
                    ? effective(selected, svc).effort
                    : undefined,
                home: login?.home(),
                progress: (...args) => { if (!signal.aborted) display?.update?.(...args) },
                usage,
                context: {
                  ...job.context,
                  ...(job.notes?.length ? { projectNotes: job.notes } : {}),
                  ...(job.preparing && session.handoff ? { lastTurn: session.handoff } : {}),
                  desktop: session.snapshot,
                  ...(transfer ? { previousTurn: transfer } : {}),
                },
                save(id) {
                  if (signal.aborted) return
                  session.threads[target.key] = id
                  if (target.key === 'codex:main') session.id = id
                  saveWorking()
                },
              }),
              signal,
            )
          } catch (error) {
            signal.throwIfAborted()
            if (error instanceof ProviderError && target.provider === 'codex')
              error.message = error.describe(job.direct ? svc?.accountLabel?.(target.account) || target.account : undefined)
            if (!(error instanceof CapacityError) || target.provider !== 'codex') throw error
            svc?.markExhausted?.(target.account)
            if (!svc?.autoRouting?.() || !canRoute(job, session, target))
              throw new InputError(error.message + ' No automatic account switch was attempted.')
            if (!error.safeToRetry) {
              throw new InputError(error.message + ' Automatic routing will check another account on your next request.')
            }
            const account = await abortable(svc.chooseAccount(target.account, { exclude: [...attempted] }), signal)
            signal.throwIfAborted()
            if (!account || attempted.has(account) || (svc.available && !svc.available(account)))
              throw new InputError('No connected Codex account has confirmed capacity for this request. No work started. Check /accounts or try after a reset.')
            job.autoAccount = account
            persist()
            continue
          }
          if (!signal.aborted && result?.readOnly) {
            const { request, files, context, ownVoice, team, notes } = job
            delete session.findings
            if (result.proposal) {
              const reviewer = team.roles.reviewer || {
                provider: target.provider === 'codex' ? 'opencode' : 'codex',
                model: target.provider === 'codex' ? svc.openModel : effective(session, svc).model,
              }
              const devModel = developer?.model || target.selectedModel
              session.plan = {
                ...result.proposal,
                project: session.project || 'default',
                token: nonce(),
                expires: Date.now() + 1800000,
                next:
                  target.provider +
                  ' / ' +
                  devModel +
                  (team.review
                    ? ' • Review by ' +
                      [reviewer, team.roles.reviewer2]
                        .filter(Boolean)
                        .map((r) => r.provider + ' / ' + r.model)
                        .join(' + ')
                    : ''),
                feedback: job.feedback,
                source: { request, files, context, ownVoice, team, notes },
                key: target.key,
                uid: session.uid,
                workspace: session.workspace,
              }
              ;[answer, buttons] = showPlan(session.plan)
            } else {
              answer = result.text
              if (result.findings) {
                const token = nonce()
                session.findings = {
                  token,
                  expires: Date.now() + 1800000,
                  findings: result.findings,
                  source: { request, files, context, ownVoice, team, notes },
                }
                buttons = [[btn('Draft a plan', '/draft ' + token)]]
              }
            }
            saveWorking()
            store.log(room, n, job.request + '\n' + answer)
          } else if (!signal.aborted) {
            delete session.findings
            answer = result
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
            saveWorking()
            store.log(room, n, job.request + '\n' + answer)
          }
          break
        }
      } catch (error) {
        outcome = signal.aborted ? 'Stopped' : 'Failed'
        answer =
          error instanceof InputError
            ? error.message
            : (job.team?.roles.developer?.provider || session.provider) === 'opencode'
              ? 'OpenCode failed. Check the host login and model. For a thread left on another host, use /fresh.'
              : 'Task failed or timed out. Check /usage and /health before retrying. Changes may be partial.'
      }
      await finish(provider)
      async function finish(provider) {
        const timedOut = signal.aborted && signal.reason?.name === 'TimeoutError'
        const record = {
          ...(checked && !signal.aborted ? { checked } : {}),
          started,
          duration: Date.now() - started,
          provider,
          outcome: current.restarting ? 'Interrupted' : current.pausing ? 'Paused' : timedOut ? 'Failed' : signal.aborted ? 'Stopped' : outcome,
          tokens,
          workflow: job.compact ? 'compact' : job.flow || 'solo',
        }
        const latest = store.read(room).list[n - 1]
        if (latest?.uid === session.uid) {
          latest.runs = [record, ...(latest.runs || [])].slice(0, 12)
          store.saveSession(room, n, latest)
        }
        // job.continuing is persisted input context. Only this cancelled attempt
        // can be replaced by another attempt; a resumed worker has its own outcome.
        const pausedTask = current.pausing && !current.replaced
        const finalAnswer = current.restarting
          ? pausedTask
            ? '**Paused for a host restart**\nYour request is saved. Check any partial changes, then tap Resume to continue.'
            : '**Interrupted by a host restart**\nCheck partial changes before starting this task again.'
          : pausedTask
          ? '**Paused**\nThe task is saved. Change settings or resume when ready.'
          : signal.aborted && current.replaced ? '**Continuing with updated settings**'
          : timedOut ? '**Timed out**\n' + (job.check
            ? 'The project checks exceeded the task time limit. Check partial results before running them again.'
            : new ProviderError(provider, 'timeout').describe(job.direct && provider === 'codex'
              ? svc?.accountLabel?.(session.lastAccountUsed || session.account || 'main') || session.lastAccountUsed || session.account || 'main'
              : undefined))
          : signal.aborted ? '**Stopped**\nCheck your files for partial changes.' : answer
        const finalButtons = pausedTask ? [[btn('Resume', '/resume ' + current.resumeToken)]]
          : signal.aborted ? undefined : buttons
        await Promise.resolve()
        const prepared = display?.prepare?.(finalAnswer, finalButtons) ||
          { answer: finalAnswer, keys: finalButtons, editId: job.cardId }
        if (pausedTask) {
          const continuation = jobs.find(j => j.resumeToken === current.resumeToken)
          if (continuation && prepared.editId) continuation.pausedCard = { editId: prepared.editId, message }
        }
        const receipt = deliveries.add({ room, n, jobId: job.jobId, uid: session.uid, profile: job.profile,
          direct: job.direct, message, ...(pausedTask ? { control: current.resumeToken } : {}), ...prepared })
        // Save the delivery before removing work, so a failed send never loses the result.
        const index = jobs.indexOf(job)
        if (index >= 0) jobs.splice(index, 1)
        active.delete(job)
        persist()
        const delivery = deliveries.deliver(receipt, display && !display.prepare ? () => {
          if (pausedTask && display.pause) return display.pause('/resume ' + current.resumeToken)
          if (signal.aborted && !timedOut && display.stop) return display.stop()
          return display.finish?.(finalAnswer, finalButtons)
        } : undefined)
        if (!paused) void pump()
        await delivery
      }
    } catch {
      console.error('Task or delivery failed.')
    } finally {
      const index = jobs.indexOf(job)
      if (index >= 0) jobs.splice(index, 1)
      active.delete(job)
      persist()
      void (svc?.monitor?.() || svc?.check?.())?.catch(() => {})
      if (!paused) void pump()
    }
  }
  function clear(match) {
    for (let i = jobs.length - 1; i >= 0; i--) {
      const job = jobs[i]
      if (active.has(job) || !match(job)) continue
      jobs.splice(i, 1)
      if (job.resumeToken) deliveries.cancel(item => item.control === job.resumeToken)
      if (job.pausedCard) {
        const receipt = deliveries.add({ room: job.room, n: job.n, uid: job.uid, profile: job.profile,
          direct: job.direct, ...job.pausedCard, answer: '**Stopped**\nThe paused request was cleared.' })
        void deliveries.deliver(receipt)
      }
    }
    if (!jobs.length) paused = false
    persist()
  }

  return {
    get deliveries() { return deliveries.items },
    retryDeliveries: () => deliveries.flush(true),
    close: () => deliveries.close(),
    shutdown() {
      paused = true
      for (const [job, current] of active) {
        if (current.controller.signal.aborted) continue
        const continuation = preserve(job)
        current.restarting = true
        current.pausing = Boolean(continuation)
        current.resumeToken = continuation?.resumeToken
        persist()
        current.controller.abort()
      }
      deliveries.close()
    },
    get jobs() {
      return jobs.slice()
    },
    get current() {
      return active.values().next().value
    },
    get paused() {
      return jobs.some(j => j.recovered)
    },
    local,
    blocked: (job) => !job.held && !job.recovered && !ready(job),
    workspaceBusy: workspace => jobs.some(job => overlaps(workspace, resources(job).workspace)),
    clear,
    pump,
    status(room, n) {
      const pending = local(room, n)
      if (!pending.length) return 'Ready'
      if (pending.every(j => j.held || j.recovered || active.get(j)?.pausing)) return 'Paused'
      if (pending.every((j) => !active.has(j) && !ready(j))) return 'Blocked'
      return [...active.values()].some((j) => j.room === room && j.n === n)
        ? 'Running'
        : 'Queued'
    },
    enqueue(job) {
      const before = job.steering ? jobs.findIndex(j => j.room === job.room && j.n === job.n && !active.has(j)) : -1
      if (before >= 0) jobs.splice(before, 0, job)
      else jobs.push(job)
      persist()
    },
    running(room, n) {
      return [...active.values()].find((j) => j.room === room && j.n === n)
    },
    pause(room, n, token) {
      const entry = [...active].find(([, j]) => j.room === room && (token ? j.token === token : j.n === n))
      const selected = entry?.[1].n || n
      if (token && !entry) return false
      if (entry?.[1].controller.signal.aborted && !entry[1].pausing) return false
      const pending = local(room, selected)
      if (!pending.length || pending.some(j => j.check || j.approved)) return false
      if (entry && !entry[1].pausing) {
        const [job, current] = entry
        const continuation = { ...job, held: true, continuing: true, resumeToken: nonce() }
        delete continuation.started
        delete continuation.jobId
        delete continuation.cardId
        current.pausing = true
        current.resumeToken = continuation.resumeToken
        jobs.splice(jobs.indexOf(job) + 1, 0, continuation)
        current.controller.abort()
      }
      for (const job of local(room, selected)) if (!active.has(job)) job.held = true
      const saved = local(room, selected).find(j => j.held)
      saved.resumeToken ||= nonce()
      persist()
      return saved.resumeToken
    },
    resumeSession(room, n, token) {
      const target = token ? jobs.find(j => j.room === room && j.resumeToken === token)?.n : n
      if (!target) return false
      const waiting = local(room, target).filter(j => j.held)
      if (!waiting.length) return false
      for (const current of active.values()) if (current.room === room && current.n === target && current.pausing) current.replaced = true
      for (const job of waiting) {
        if (job.resumeToken) deliveries.cancel(item => item.control === job.resumeToken)
        if (job.pausedCard) {
          const receipt = deliveries.add({ room, n: target, uid: job.uid, profile: job.profile,
            direct: job.direct, ...job.pausedCard, answer: '**Continuing**\nThe saved task has been resumed.' })
          void deliveries.deliver(receipt)
        }
        delete job.pausedCard
        delete job.held
        delete job.resumeToken
        delete job.recovered
      }
      persist()
      if (!paused) void pump()
      return true
    },
    rebind(room, n, flow) {
      for (const job of local(room, n)) {
        if (active.has(job)) continue
        const session = store.read(room).list[n - 1]
        job.key = route(job.team ? assigned(session, job.team) : session, svc).key
        delete job.autoAccount
        if (flow) job.flow = flow
      }
      persist()
    },
    cancel(match) {
      deliveries.cancel(match)
      clear(match)
      for (const [job, current] of active) if (match(job)) { current.pausing = false; current.controller.abort() }
    },
    emergency(account) {
      const matches = (j) => !account || resources(j).account === account
      clear(matches)
      for (const [job, current] of active) if (matches(job)) { current.pausing = false; current.controller.abort() }
    },
    stop(room, n, token, preserveWaiting = false) {
      const current = [...active.values()].find(
        (j) => j.room === room && (token ? token === j.token : j.n === n),
      )
      if (!current) return false
      clear((j) => j.room === room && j.n === current.n && (!preserveWaiting || j.steering))
      current.pausing = false
      current.controller.abort()
      return true
    },
    resume() {
      const waiting = jobs.filter(j => j.recovered)
      if (!waiting.length || waiting.some(j => !j.held && !ready({ ...j, recovered: false }))) return false
      for (const job of waiting) delete job.recovered
      paused = false
      persist()
      void pump()
      return true
    },
  }
}
