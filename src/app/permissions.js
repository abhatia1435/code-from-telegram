import { randomBytes } from 'node:crypto'

const levels = ['read-only', 'workspace-write', 'danger-full-access']
export function bounded(ceiling, requested) {
  if (ceiling === 'confirm-full')
    return requested === 'danger-full-access' ? requested : 'read-only'
  const maximum = levels.indexOf(ceiling)
  if (maximum < 0) return 'read-only'
  if (!requested) return ceiling
  return levels[Math.max(0, Math.min(maximum, levels.indexOf(requested)))]
}
export function permissions(ceiling, btn, back, label) {
  // An unapproved request is never persisted in the job queue.
  const requests = new Map()
  const nonce = () => randomBytes(10).toString('hex')
  function menu({ direct, session, reply, arg, busy, save, callback, inspect }) {
    if (!direct)
      return reply('Change access only in a private chat. Group tasks follow host policy.', [back])
    if (!session)
      return reply('Choose a conversation to set its access.', [
        [btn('New chat', '/new'), btn('Sessions', '/sessions')],
        back,
      ])
    if (inspect)
      return reply('This agent is limited to inspection. Choose Codex to edit files.', [back])
    const pending = requests.get(session.uid)
    const confirmOnly = ceiling === 'confirm-full'
    const max = confirmOnly ? 2 : levels.indexOf(ceiling)
    if (!arg)
      return reply(
        '**Session access**\n\nHost limit   ' +
          label(ceiling) +
          (confirmOnly
            ? '\nEach chat starts read only. Confirm full access here to allow edits in this chat.'
            : '\nAsk me pauses each task before workspace edits are allowed. Research and reviews remain read only.'),
        [
          [btn('Read only', '/access read-only')],
          ...(!confirmOnly && max >= 1
            ? [[btn('Workspace', '/access workspace-write'), btn('Ask me', '/access ask')]]
            : []),
          ...(max === 2 ? [[btn('Full access', '/access full', 'danger')]] : []),
          back,
        ],
      )
    if (busy || session.plan)
      return reply('Finish the current work before changing access.', [back])
    if (arg === 'full' && max === 2) {
      const token = nonce()
      requests.set(session.uid, { uid: session.uid, token, expires: Date.now() + 60000, kind: 'full' })
      return reply(
        'Allow all commands and files available to the host user for this session? This includes files outside your project. No further prompts.',
        [[btn('Confirm full access', '/access ' + token, 'danger'), btn('Cancel', '/menu')]],
      )
    }
    if (
      callback &&
      pending?.kind === 'full' &&
      pending.token === arg &&
      pending.uid === session.uid &&
      Date.now() < pending.expires &&
      max === 2
    ) {
      session.permission = 'danger-full-access'
    } else if (
      arg === 'read-only' ||
      (!confirmOnly && max >= 1 && ['workspace-write', 'ask'].includes(arg))
    ) {
      session.permission = arg
    } else return reply('Access unavailable. Check the host policy or reopen /access.', [back])
    requests.delete(session.uid)
    save()
    return reply(
      'Session access · ' + (session.permission === 'ask' ? 'Ask me' : label(session.permission)),
      [back],
    )
  }
  function ask(job, session, reply, submit) {
    const token = nonce()
    requests.set(session.uid, {
      kind: 'task',
      token,
      uid: session.uid,
      expires: Date.now() + 120000,
      submit,
      room: job.room,
      fingerprint: JSON.stringify(session),
    })
    return reply(
      '**Allow workspace access for one task?**\n\n' +
        (job.request || 'Attachment').slice(0, 220).replace(/[*`<>]/g, '') +
        '\n\nThe agent may run commands and edit project files. This expires in two minutes.',
      [
        [
          btn('Allow once', '/grant yes.' + token),
          btn('Read only', '/grant read.' + token),
          btn('Deny', '/grant no.' + token),
        ],
      ],
    )
  }
  function decide({ arg, direct, callback, session, room, reply, busy }) {
    const pending = requests.get(session?.uid)
    const [choice, token, extra] = arg.split('.')
    if (
      !callback ||
      !direct ||
      extra !== undefined ||
      pending?.kind !== 'task' ||
      pending.token !== token ||
      pending.room !== room ||
      pending.uid !== session?.uid ||
      Date.now() >= pending.expires ||
      pending.fingerprint !== JSON.stringify(session) ||
      busy
    )
      return reply('This request is no longer available. Resend the task.', [back])
    const { submit } = pending
    requests.delete(session.uid)
    if (!['yes', 'read'].includes(choice)) return reply('Cancelled. Nothing ran.', [back])
    return submit(bounded(ceiling, choice === 'yes' ? 'workspace-write' : 'read-only'))
  }
  return {
    menu,
    ask,
    decide,
    cancel(uid) {
      if (uid === undefined) requests.clear()
      else requests.delete(uid)
    },
  }
}
