import { bounded } from './permissions.js'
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
  addaccount: 'Connect another Codex login',
  account: 'Select a login for this chat',
  accounts: 'View logins and usage',
  provider: 'Choose Codex, OpenCode, Claude or Gemini',
  workflow: 'Choose solo or reviewed mode',
  sessions: 'Switch or manage conversations',
  new: 'Start a conversation',
  status: 'Current session and permissions',
  model: 'Choose a model',
  effort: 'Adjust reasoning effort',
  usage: 'Limits and reset times',
  queue: 'View pending work',
  stop: 'Interrupt this task',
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
  'menu new sessions provider model effort accounts usage access project stop mode setup help'
    .split(' ')
    .includes(command),
)

export function panel({ state, svc, mode, direct, paused, busy, heading }) {
  const s = state.list[state.active - 1]
  const sessionAccess = s?.permission === 'ask' ? 'Ask me' : access(bounded(mode, s?.permission))
  const view = state.views?.[s ? s.project || 'default' : state.project || 'default']
  const name = s?.name === 'Desktop copy' ? 'Desktop conversation' : s?.name
  const open = (s || state).provider === 'opencode'
  const agent = (s || state).agent
  const openLabel = agent === 'claude' ? 'Claude' : agent === 'gemini' ? 'Gemini' : 'OpenCode'
  const model = open
    ? (agent ? svc.modelsByAgent?.[agent] : svc.openModel) || 'Unavailable'
    : s?.model ||
      state.model ||
      svc?.select?.((s || state).account)?.model ||
      svc?.model ||
      'Default'
  const effort = s?.effort || state.effort || 'auto'
  const status = paused ? 'Paused' : busy ? 'Working' : 'Ready'
  const lines = [
    strong(heading || 'Code from Telegram'),
    '',
    name ? 'Session   ' + strong(name) : 'Send a message to start a conversation.',
    'Agent     ' +
      (open
        ? openLabel
        : direct
          ? 'Codex (' + (s?.account || state.account || 'main') + ')'
          : 'Codex') +
      '  /  ' +
      (s?.workflow || 'solo'),
    'Model      ' + code(model) + (open ? '' : '  /  ' + effort),
    'Access    ' + (open ? 'Inspection only' : sessionAccess),
  ]
  if (direct && svc?.workspace) lines.push('', '**Workspace**', code(svc.workspace))
  const advanced = view === 'advanced' || (!view && Boolean(s?.workflow === 'reviewed'))
  if (!advanced && !heading) {
    const basic = [
      [btn('＋  New chat', '/new', 'primary'), btn('Sessions', '/sessions')],
      [btn('Agent', '/provider'), btn('Model', '/model'), btn('Reasoning', '/effort')],
      [
        ...(direct ? [btn('Accounts', '/accounts')] : []),
        btn('Usage', '/usage'),
        btn('Access', '/access'),
      ],
      [btn('Settings', '/settings'), btn('Help', '/help')],
      ...(s?.plan ? [[btn('Pending plan', '/proposal')]] : []),
      ...(status === 'Paused' ? [[btn('Recover queue', '/queue')]] : []),
      [btn('Advanced mode', '/mode advanced')],
    ]
    return [lines.join('\n').replace(/  \/  (solo|reviewed)(?=\n)/, '') + '\n\n' + status, basic]
  }
  const keys = [
    [btn('＋  New chat', '/new', 'primary'), btn('Sessions', '/sessions')],
    [
      btn('Provider', '/provider'),
      btn('Workflow', '/workflow'),
      ...(direct ? [btn('Accounts', '/accounts')] : []),
    ],
    [btn('Model', '/model'), btn('Reasoning', '/effort')],
    [btn('Usage', '/usage'), btn('Queue', '/queue'), btn('Health', '/health')],
    [btn('Session settings', '/settings'), btn('Help', '/help')],
  ]
  keys.push([btn('Access', '/access'), btn('Simple mode', '/mode simple')])
  if (heading)
    return [
      [
        strong(heading),
        strong(name || 'New conversation'),
        '',
        code(model) + '  /  ' + (open ? 'Inspection only' : sessionAccess),
        direct && svc?.workspace ? code(svc.workspace) : '',
        '',
        'Send a message to continue.',
      ].join('\n'),
      [[btn('Rename', '/rename'), btn('Sessions', '/sessions')], back],
    ]
  return [lines.join('\n') + '\n\n' + status, keys]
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
