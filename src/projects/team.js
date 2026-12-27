import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { executable } from '../providers/providers.js'
import { btn, back, strong, code } from '../telegram/ui.js'

const roles = ['classifier', 'researcher', 'planner', 'developer', 'reviewer', 'reviewer2']
const roleTitle = (r) => (r === 'reviewer2' ? 'Second reviewer' : r[0].toUpperCase() + r.slice(1))
export const flows = ['solo', 'reviewed', 'auto', 'research', 'plan', 'discovery']
export const planning = (flow) => ['auto', 'plan', 'discovery'].includes(flow)
export const teamKey = (profile, project) => 'team/' + profile + '/' + project
export const projectOf = (session, state) =>
  session ? session.project || 'default' : state.project || 'default'
export function settings(store, profile, project) {
  return store.read(teamKey(profile, project)).config || { roles: {}, revision: 0 }
}
export function assigned(session, config) {
  const dev = config.roles.developer
  return {
    ...session,
    workflow: config.flow || session.workflow || 'solo',
    ...(dev
      ? { provider: dev.provider, model: dev.model, effort: undefined, agent: undefined }
      : {}),
  }
}
export async function openModels() {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(TELEGRAM_|CODEX_|OPENAI_)/i.test(k)) delete env[k]
  const { stdout } = await promisify(execFile)(executable(), ['models'], {
    env,
    windowsHide: true,
    timeout: 25000,
  })
  return stdout.split(/\r?\n/).filter((x) => /^[\w.-]+\/[\w./#:-]+$/.test(x))
}
function label(role, config) {
  const agent = config.roles[role]
  return agent
    ? agent.provider + ' ' + agent.model
    : {
        classifier: 'Local rules',
        researcher: 'Codex • read only',
        planner: 'Codex • read only',
        developer: 'Session agent',
        reviewer: 'Other agent',
        reviewer2: 'Off',
      }[role]
}
export async function teamMenu({
  cmd,
  arg,
  store,
  profile,
  project,
  svc,
  reply,
  callback,
  account,
}) {
  const menuKey = 'team-menu/' + profile
  if (cmd === 'cfg') {
    const [id, i] = arg.split('.')
    const menu = store.read(menuKey)
    if (
      !callback ||
      !/^\d+$/.test(i) ||
      id !== menu.id ||
      Date.now() > menu.expires ||
      !menu.actions?.[i]
    )
      return reply('This menu expired. Open /team again.')
    arg = menu.actions[i]
    store.write(menuKey, {})
  }
  if (cmd === 'brief') {
    const [name, role, ...words] = arg.split(/\s+/)
    if (!svc.projects?.names.includes(name) || !roles.includes(role))
      return reply(
        'Use /brief project role instructions. For example, /brief ' +
          project +
          ' planner Include migration and rollback steps.',
      )
    const config = settings(store, profile, name)
    const instruction = words.join(' ')
    if (!instruction)
      return reply(
        strong(name + ' / ' + role) +
          '\n' +
          code(config.briefs?.[role] || 'Default instructions') +
          '\n\nUse /brief ' +
          name +
          ' ' +
          role +
          ' followed by instructions or reset.',
      )
    if (instruction.length > 800) return reply('Limit instructions to 800 characters.')
    config.briefs ??= {}
    if (instruction === 'reset') delete config.briefs[role]
    else config.briefs[role] = instruction
    config.revision++
    store.write(teamKey(profile, name), { config })
    arg = name
  }
  const [name = project, role, provider, model, extra] = arg ? arg.split(/\s+/) : []
  const names = svc.projects?.names || ['default']
  if (!names.includes(name)) return reply('Choose a configured project with /team.')
  const config = settings(store, profile, name)
  const key = teamKey(profile, name)
  const actions = []
  const id = randomBytes(6).toString('hex')
  const button = (text, action) => btn(text, '/cfg ' + id + '.' + (actions.push(action) - 1))
  function show(text, rows) {
    store.write(menuKey, { id, actions, expires: Date.now() + 600000 })
    return reply(text, [...rows, back])
  }
  const title = '**Project team**   ' + code(name)
  const previous = () => [button('‹ Team', name)]
  const invalid = () => reply('Use /team ' + name + ' to select a role, provider and model.')
  if (extra) return invalid()
  if (role === 'projects')
    return show(
      '**Choose a project**',
      names.map((n) => [button(n, n)]),
    )
  if (role === 'flow' && !provider)
    return show(
      title +
        '\n\nAuto classifies before acting. Plan waits for approval. Discovery researches before planning. Solo and Reviewed run immediately. Session restores /workflow.',
      [...[...flows, 'session'].map((f) => [button(f, name + ' flow ' + f)]), previous()],
    )
  if (roles.includes(role) && !provider) {
    const choices = [
      'codex',
      ...(svc.openModel ? ['opencode'] : []),
      ...Object.keys(svc.native || {}),
    ]
    return show(
      title +
        '\n\n' +
        strong(roleTitle(role)) +
        '   ' +
        code(label(role, config)) +
        '\n' +
        code(config.briefs?.[role] || 'Default instructions') +
        '\n\nCustomize with /brief ' +
        name +
        ' ' +
        role +
        ' instructions. Classifier instructions apply to model-based routing.\n\nNon-Codex agents can inspect code. Choose Codex for edits and attachments. Models use the credentials on this host.',
      [
        ...choices.map((p) => [button(p, name + ' ' + role + ' ' + p)]),
        [button(role === 'reviewer2' ? 'Turn off' : 'Use default', name + ' ' + role + ' default')],
        previous(),
      ],
    )
  }
  if (role) {
    if (role === 'flow' && [...flows, 'session'].includes(provider) && !model) {
      if (provider === 'session') delete config.flow
      else config.flow = provider
    } else if (role === 'review' && ['on', 'off'].includes(provider) && !model)
      config.review = provider === 'on'
    else if (roles.includes(role)) {
      if (provider === 'default' && !model) delete config.roles[role]
      else {
        if (
          !['codex', 'opencode', ...Object.keys(svc.native || {})].includes(provider) ||
          (provider === 'opencode' && !svc.openModel)
        )
          return invalid()
        let catalog
        try {
          catalog =
            provider === 'codex'
              ? (await (svc.select?.(account) || svc).models()).map((m) => m.name)
              : svc.native?.[provider]?.models || (await (svc.openModels || openModels)())
        } catch {
          return reply(
            'Could not load ' + provider + ' models. Check the host login and retry /team.',
          )
        }
        if (settings(store, profile, name).revision !== config.revision)
          return reply('Settings changed. Reopen /team.')
        const models = [
          ...new Set(
            catalog.filter(
              (x) => typeof x === 'string' && /^[a-zA-Z0-9_][\w./:#-]{0,140}$/.test(x),
            ),
          ),
        ]
        if (!model || /^@\d+$/.test(model)) {
          const page = Number(model?.slice(1) || 0)
          const rows = models
            .slice(page * 8, page * 8 + 8)
            .map((x) => [button(x.slice(0, 60), [name, role, provider, x].join(' '))])
          const nav = []
          if (page) nav.push(button('Previous', [name, role, provider, '@' + (page - 1)].join(' ')))
          if ((page + 1) * 8 < models.length)
            nav.push(button('Next', [name, role, provider, '@' + (page + 1)].join(' ')))
          if (nav.length) rows.push(nav)
          return show(
            title +
              '\n\n' +
              strong(role) +
              '  •  ' +
              provider +
              '\nChoose a model. Availability and charges depend on your login.',
            [...rows, previous()],
          )
        }
        if (!models.includes(model)) return reply('Model unavailable. Choose one from /team.')
        config.roles[role] = { provider, model }
      }
    } else return invalid()
    config.revision++
    store.write(key, { config })
  }
  return show(
    [
      title,
      '',
      'Workflow   ' + strong(config.flow || 'Session'),
      'Review after approval   ' + (config.review ? 'On' : 'Off'),
      '',
      ...roles.map((r) => strong(roleTitle(r)) + '   ' + code(label(r, config))),
      '',
      'Applies to future requests in every chat for this project. Roles can share the request, context and source with their providers. Codex uses the session login.',
    ].join('\n'),
    [
      [button('Change project', name + ' projects'), button('Workflow', name + ' flow')],
      ...roles.map((r) => [
        button(roleTitle(r) + ' · ' + label(r, config).slice(0, 42), name + ' ' + r),
      ]),
      [
        button(
          config.review ? 'Disable review after approval' : 'Review after approval',
          name + ' review ' + (config.review ? 'off' : 'on'),
        ),
      ],
    ],
  )
}
