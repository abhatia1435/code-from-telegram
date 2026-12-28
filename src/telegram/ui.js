import { effective, providerLabel, nativeProvider } from '../storage/sessions.js'
import { bounded } from '../app/permissions.js'
export const btn = (text, callback_data, style) => ({
  text,
  callback_data,
  ...(style ? { style } : {}),
})
export const back = [btn('‹  Menu', '/menu')]
export const code = (s) => '`' + String(s).replace(/[`\n]/g, ' ') + '`'
export const strong = (s) => '**' + String(s).replace(/[*`\n]/g, ' ') + '**'
export const access = (mode) =>
  ({
    'confirm-full': 'Full access with confirmation',
    'workspace-write': 'Workspace write',
    'danger-full-access': 'Full access',
    'read-only': 'Read only',
  })[mode] || 'Default'
export const commandList = Object.entries({
  menu: 'Open the control panel',
  setup: 'Connect your agents',
  mode: 'Choose Simple or Advanced mode',
  access: 'See or reduce session permissions',
  alerts: 'Manage usage alerts',
  brief: 'Customize role instructions for a project',
  team: 'Configure project roles, models and workflow',
  auto: 'Classify a request without making edits',
  plan: 'Draft a plan for approval',
  research: 'Investigate without changing files',
  discovery: 'Research and propose a plan',
  proposal: 'View, revise or approve your plan',
  memory: 'See project notes in this chat',
  remember: 'Save a project note',
  forget: 'Remove a numbered note',
  addaccount: 'Connect another Codex login',
  account: 'Select a login for this chat',
  accounts: 'View logins and usage',
  groups: 'Manage allowed groups in private chat',
  topics: 'List linked topic projects in private chat',
  topic: 'Set the project for this forum topic',
  link: 'Link this topic to a saved conversation',
  project: 'Choose a project for this topic or chat',
  worktree: 'New chat on a separate Git branch',
  changes: 'Summarize work since this worktree started',
  diff: 'Preview tracked source changes in private chat',
  checks: 'Run project tests in a private worktree',
  release: 'Preview a draft pull request and release notes',
  provider: 'Choose Codex, OpenCode, Claude or Gemini',
  workflow: 'Choose solo or reviewed mode',
  sessions: 'Switch or manage conversations',
  new: 'Start a conversation',
  status: 'Current session and permissions',
  model: 'Choose a model',
  effort: 'Adjust reasoning effort',
  usage: 'Limits and reset times',
  budget: 'Daily project token limit in private chat',
  history: 'Recent tasks in this session',
  queue: 'View pending work',
  stop: 'Stop task and clear its waiting requests',
  stopall: 'Emergency stop all tasks',
  pause: 'Pause this task and keep its request',
  resume: 'Continue the paused task',
  steer: 'Correct the running task',
  routing: 'Experimental automatic Codex account routing',
  health: 'Check the host and connection',
  search: 'Find a conversation',
  rename: 'Rename the current session',
  archive: 'Archive the current session',
  archived: 'Restore a conversation',
  compact: 'Compact the current thread',
  desktop: 'Continue from a saved snapshot',
  download: 'Get a file from the outbox',
  help: 'See all commands',
  login: 'Connect your Codex account',
  logout: 'Sign out of Codex',
}).map(([command, description]) => ({ command, description }))

export const basicCommands = commandList.filter(({ command }) =>
  'menu new sessions provider model effort accounts usage access project pause resume stop stopall mode setup help'
    .split(' ')
    .includes(command),
)

export function morePanel({ state, direct, svc }) {
  const s = state.list[state.active - 1]
  const workspace = s?.workspace || svc?.workspace
  const rows = [
    [btn('Settings', '/settings'), btn('Access', '/access'), btn('Memory', '/memory')],
    ...(direct
      ? [[btn('Groups', '/groups'), btn('Topics', '/topics'), btn('Budget', '/budget')]]
      : [[btn('Link saved conversation', '/link')]]),
    [btn('Health', '/health'), btn('Help', '/help')],
    back,
  ]
  return [
    [
      '**More controls**',
      s?.name ? strong(s.name) : 'Current conversation',
      ...(direct && workspace ? ['', '**Workspace**', code(workspace)] : []),
    ].join('\n'),
    rows,
  ]
}

export function panel({ state, svc, mode, direct, paused, busy, heading, taskStatus, team }) {
  const s = state.list[state.active - 1]
  const sessionAccess = s?.permission === 'ask' ? 'Ask me' : access(bounded(mode, s?.permission))
  const view = state.views?.[s ? s.project || 'default' : state.project || 'default']
  const name = s?.name === 'Desktop copy' ? 'Desktop conversation' : s?.name
  team ??= svc?.teamFor?.(s ? s.project || 'default' : state.project || 'default')
  if (view === 'simple' && !s?.plan) team = undefined
  const dev = team?.roles.developer
  const provider = dev?.provider || (s || state).provider || 'codex'
  const open = provider !== 'codex'
  const agent = dev ? undefined : (s || state).agent
  const openLabel = agent
    ? providerLabel(agent, svc).split(' ')[0] + ' via OpenCode'
    : providerLabel(provider, svc)
  const model =
    dev?.model ||
    (open
      ? (nativeProvider(provider)
          ? (s || state).nativeModels?.[provider] || svc.native?.[provider]?.models[0]
          : agent
            ? svc.modelsByAgent?.[agent]
            : svc.openModel) || 'Unavailable'
      : effective(s || state, svc).model || 'Default')
  const effort = dev ? 'auto' : effective(s || state, svc).effort || 'auto'
  const status =
    s?.plan && (!taskStatus || taskStatus === 'Ready')
      ? 'Awaiting plan approval'
      : taskStatus || (paused ? 'Paused' : busy ? 'Working' : 'Ready')
  const advanced =
    view === 'advanced' || (!view && Boolean(team?.revision || s?.workflow === 'reviewed'))
  const label = open
    ? openLabel
    : direct
      ? 'Codex · ' +
        (svc?.accountLabel?.(s?.account || state.account) || s?.account || state.account || 'main')
      : 'Codex'
  const permission = open
    ? 'Inspection only'
    : ['plan', 'auto', 'research', 'discovery'].includes(team?.flow)
      ? 'Read only · development ' + sessionAccess
      : sessionAccess
  const workspace = s?.workspace || svc?.workspace
  const statusIcon =
    { Ready: '🟢', Running: '🔵', Working: '🔵', Paused: '⏸', Queued: '⏳' }[status] || '🟠'
  const lines = [
    strong(name || 'Code from Telegram'),
    ...(s?.project ? ['📁 ' + code(s.project) + (s.branch ? ' · ' + code(s.branch) : '')] : []),
    '',
    label + ' · ' + code(model),
    ...(open ? [] : ['Reasoning · ' + effort]),
    'Access · ' + permission,
    ...(direct && workspace && !s?.project ? ['', code(workspace)] : []),
    ...(!name ? ['', 'Send a message to start a conversation.'] : []),
    '',
    statusIcon +
      '  ' +
      (advanced ? 'Advanced · ' + (team?.flow || s?.workflow || 'solo') : 'Simple') +
      ' · ' +
      status,
  ]
  if (!advanced && !heading) {
    const basic = [
      [btn('＋  New chat', '/new', 'primary'), btn('Sessions', '/sessions')],
      [
        btn('Agent', '/provider'),
        btn('Model', '/model'),
        ...(open ? [] : [btn('Reasoning', '/effort')]),
      ],
      [
        ...(direct ? [btn('Accounts', '/accounts')] : []),
        btn('Usage', '/usage'),
        btn('Access', '/access'),
      ],
      [btn('Projects', '/project'), btn('Settings', '/settings'), btn('Help', '/help')],
      ...(status === 'Paused' ? [[btn('Resume task', '/resume')]] : []),
      ...(s?.plan ? [[btn('Pending plan', '/proposal')]] : []),
      ...(['Running', 'Queued', 'Blocked', 'Paused'].includes(status)
        ? [[btn('Queue', '/queue'), ...(direct ? [btn('Stop all', '/stopall', 'danger')] : [])]] : []),
      [btn('Advanced mode', '/mode advanced')],
    ]
    return [lines.join('\n'), basic]
  }
  const keys = [
    [
      btn('＋  New chat', '/new', 'primary'),
      btn('Sessions', '/sessions'),
      btn('Projects', '/project'),
    ],
    [
      btn('Agent', dev && direct ? '/team' : '/provider'),
      ...(dev ? [] : [btn('Model', '/model'), ...(open ? [] : [btn('Reasoning', '/effort')])]),
    ],
    [
      btn('Workflow', direct && team?.flow ? '/team' : '/workflow'),
      ...(direct ? [btn('Project team', '/team')] : []),
      ...(s?.plan ? [btn('Plan', '/proposal', 'primary')] : []),
    ],
    ...(s?.baseCommit
      ? [
          [
            btn('Changes', '/changes'),
            ...(direct && svc?.checks?.[s.project] ? [btn('Run checks', '/checks')] : []),
            ...(direct ? [btn('Release', '/release')] : []),
          ],
        ]
      : []),
    [btn('Queue', '/queue'), btn('History', '/history'), btn('Usage', '/usage')],
    [
      ...(direct ? [btn('Accounts', '/accounts')] : []),
      btn('More', '/tools'),
      btn('Simple mode', '/mode simple'),
    ],
  ]
  if (open) keys.push([btn('Fresh ' + openLabel + ' thread', '/fresh')])
  if (heading)
    return [
      [
        strong(heading),
        strong(name || 'New conversation'),
        '',
        code(model) + '  /  ' + (open ? 'Inspection only' : sessionAccess),
        direct && (s?.workspace || svc?.workspace) ? code(s?.workspace || svc.workspace) : '',
        '',
        'Send a message to continue.',
      ].join('\n'),
      [[btn('Rename', '/rename'), btn('Sessions', '/sessions')], back],
    ]
  return [lines.join('\n'), keys]
}

export function splitChoices(answer) {
  const match = answer.match(/\n<choices>([^\n]{1,500})<\/choices>\s*$/)
  if (!match) return { text: answer }
  let options
  try {
    options = JSON.parse(match[1])
  } catch {}
  const text = answer.slice(0, match.index).trim()
  if (
    !text ||
    !Array.isArray(options) ||
    options.length < 2 ||
    options.length > 5 ||
    !options.every((x) => typeof x === 'string' && x.trim() && x.length <= 54 && !/[\r\n]/.test(x))
  )
    return { text: text || answer }
  return { text, options }
}

// Telegram offsets are UTF-16 code units. Close each entity at page boundaries.
export function render(value) {
  const pages = []
  let text = '',
    entities = []
  function flush() {
    if (text.trim()) pages.push({ text, entities })
    text = ''
    entities = []
  }
  function add(s, type, extra = {}) {
    while (s) {
      if (text.length >= 3800 || entities.length >= 90) flush()
      let n = Math.min(3800 - text.length, s.length)
      if (n < s.length) {
        const cut = s.lastIndexOf('\n', n - 1)
        if (cut >= n / 2) n = cut + 1
        if (/[\uD800-\uDBFF]/.test(s[n - 1])) n--
        if (!n) {
          flush()
          continue
        }
      }
      if (type) entities.push({ type, offset: text.length, length: n, ...extra })
      text += s.slice(0, n)
      s = s.slice(n)
    }
  }
  const pattern =
    /^```([\w+-]*)[^\n]*\n([\s\S]*?)^```[ \t]*$|^((?:>>> [^\n]*(?:\n|$))+)|^#{1,6} ([^\n]+)|\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|^(?:- |\* )/gm
  let pos = 0
  for (const m of value.matchAll(pattern)) {
    add(value.slice(pos, m.index))
    if (m[2] != null) add(m[2].replace(/\n$/, ''), 'pre', { language: m[1] })
    else if (m[3]) {
      add(m[3].trimEnd().replace(/^>>> /gm, ''), 'expandable_blockquote')
      if (m[3].endsWith('\n')) add('\n')
    } else if (m[4] || m[5]) add(m[4] || m[5], 'bold')
    else if (m[6]) add(m[6], 'code')
    else if (m[7]) add(m[7], 'text_link', { url: m[8] })
    else add('• ')
    pos = m.index + m[0].length
  }
  add(value.slice(pos))
  flush()
  return pages
}
