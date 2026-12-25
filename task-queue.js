import { randomBytes } from 'node:crypto'
import { identify, route, effective, providerLabel, nativeProvider } from './sessions.js'
import { btn, splitChoices } from './ui.js'
import { assigned, settings } from './team.js'
import { showPlan } from './planning.js'
import { InputError } from './errors.js'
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

// Persistent FIFO execution remains serial; selection is independent of running work.
export function taskQueue({ store, run, send, svc, progress, belongs }) {
  const jobs = store.read('jobs').queue || []
  const persist = () => store.write('jobs', { queue: jobs })
  let current,
    paused = jobs.length > 0
  const local = (room, n) => jobs.filter((j) => j.room === room && (n == null || j.n === n))
  function ready(job) {
    if (!belongs(job)) return false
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
  async function pump() {
    if (current || paused || !jobs.length) return
    const job = jobs[0]
    if (!ready(job)) {
      paused = true
      await Promise.resolve(
        send(job.message, 'Queue paused. Check /accounts and /queue in private chat.'),
      ).catch(() => {})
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
      if (!job.check && budget(store, job.profile, session.project).reached) {
        await send(
          message,
          'Project budget reached. Check /budget in private chat. This request did not run.',
        )
        return
      }
      job.started = true
      persist()
      display = progress?.(
        message,
        n,
        job.compact,
        session.name,
        '/stop ' + current.token,
        job.check,
      )
      let answer, buttons, checked
      const started = Date.now()
      let outcome = 'Completed',
        tokens = null
      const assignment = job.team?.roles?.developer
      const provider = assignment?.provider || session.provider || 'codex'
      function usage(count) {
        if (Number.isFinite(count) && count >= 0) {
          tokens = (tokens ?? 0) + count
          budget(store, job.profile, session.project, started).add(count)
        }
        display?.usage?.(count)
      }
      if (job.check) {
        try {
          const result = await job.execute(
            session,
            signal,
            display?.update,
            usage,
            () => budget(store, job.profile, session.project).reached,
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
        const target = route(job.team ? assigned(session, job.team) : session, svc)
        const login = svc?.select?.(target.account) || svc
        display?.capacity?.(() =>
          target.provider === 'codex'
            ? login?.capacity?.()
            : 'Capacity managed by ' + providerLabel(target.provider, svc),
        )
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
          store.saveSession(room, n, session)
        }
        const developer = job.team?.roles.developer
        const result = await run({
          ...job,
          signal,
          ...target,
          workflow: job.flow || target.workflow,
          workspace: session.workspace,
          model: developer?.model || target.selectedModel,
          codexModel: effective(session, svc).model,
          openModel: svc?.openModel,
          effort:
            !developer && target.provider === 'codex' ? effective(session, svc).effort : undefined,
          home: login?.home(),
          progress: display?.update,
          usage,
          context: {
            ...job.context,
            ...(job.notes?.length ? { projectNotes: job.notes } : {}),
            ...(job.preparing && session.handoff ? { lastTurn: session.handoff } : {}),
            desktop: session.snapshot,
            ...(transfer ? { previousTurn: transfer } : {}),
          },
          save(id) {
            session.threads[target.key] = id
            if (target.key === 'codex:main') session.id = id
            store.saveSession(room, n, session)
          },
        })
        if (!controller.signal.aborted && result?.readOnly) {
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
          store.saveSession(room, n, session)
          store.log(room, n, job.request + '\n' + answer)
        } else if (!controller.signal.aborted) {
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
          store.saveSession(room, n, session)
          store.log(room, n, job.request + '\n' + answer)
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
        const record = {
          ...(checked && !signal.aborted ? { checked } : {}),
          started,
          duration: Date.now() - started,
          provider,
          outcome: controller.signal.aborted ? 'Stopped' : outcome,
          tokens,
          workflow: job.compact ? 'compact' : job.flow || 'solo',
        }
        const latest = store.read(room).list[n - 1]
        if (latest?.uid === session.uid) {
          latest.runs = [record, ...(latest.runs || [])].slice(0, 12)
          store.saveSession(room, n, latest)
        }
        if (controller.signal.aborted) await display?.stop()
        else if (display) await display.finish(answer, buttons)
        else await send(message, answer, buttons)
      }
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

  return {
    get jobs() {
      return jobs.slice()
    },
    get current() {
      return current
    },
    get paused() {
      return paused
    },
    local,
    clear,
    pump,
    status(room, n) {
      const pending = local(room, n)
      if (!pending.length) return 'Ready'
      if (paused) return 'Paused'
      return current?.room === room && current.n === n ? 'Running' : 'Queued'
    },
    enqueue(job) {
      jobs.push(job)
      persist()
    },
    stop(room, n, token) {
      if (current?.room !== room || (token ? token !== current.token : current.n !== n))
        return false
      current.controller.abort()
      return true
    },
    resume() {
      if (!paused || !jobs.every((j, i) => (i === 0 && j.started ? belongs(j) : ready(j))))
        return false
      if (jobs[0]?.started) jobs.shift()
      paused = false
      persist()
      void pump()
      return true
    },
  }
}
