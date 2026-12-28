import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { accountInfo, createMonitor } from './usage.js'
import { services } from './services.js'
import { btn, back, strong } from '../telegram/ui.js'

// Each named slot has its own Codex home. The legacy home remains "main".
export function accounts(options, create = services) {
  const { store, root } = options
  const labels = options.labels ?? {}
  if (typeof labels !== 'object' || Array.isArray(labels)) throw Error('Invalid account labels')
  for (const [id, label] of Object.entries(labels)) {
    if (
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id) ||
      typeof label !== 'string' ||
      !/^[\p{L}\p{N}][\p{L}\p{N} .-]{0,31}$/u.test(label) ||
      label !== label.trim()
    )
      throw Error('Invalid account label')
  }
  const accountLabel = (id = 'main') => (Object.hasOwn(labels, id) ? labels[id] : id)
  const duplicate = (id) =>
    [...slots.keys()].some(
      (other) =>
        other !== id && accountLabel(other).toLowerCase() === accountLabel(id).toLowerCase(),
    )
  const models = {
    opencode: options.openModel,
    claude: options.claudeModel,
    gemini: options.geminiModel,
  }
  for (const model of Object.values(models))
    if (model && !/^[\w.-]+\/[\w./#:-]+$/.test(model))
      throw Error('Expected an OpenCode provider/model ID')
  const slots = new Map()
  const scope = store.read('owner-scope')
  function namespace() {
    // Preserve the original room prefix even when a different login is selected.
    if (main.profile() && scope.id && main.profile() !== scope.id) return main.profile()
    if (
      !scope.id &&
      (main.profile() ||
        anyLogin() ||
        Object.keys(options.native || {}).length ||
        Object.values(models).some(Boolean))
    ) {
      scope.id = main.profile() || 'owner'
      store.write('owner-scope', { id: scope.id })
    }
    return scope.id
  }
  let changing = false
  function register(name) {
    if (!/^[a-z][a-z0-9_-]{0,19}$/.test(name)) throw Error('Invalid account name')
    if (!slots.has(name))
      slots.set(
        name,
        create({
          ...options,
          root: name === 'main' ? root : join(root, 'accounts', name),
          slot: name,
        }),
      )
    return slots.get(name)
  }
  const anyLogin = () => [...slots.values()].some((s) => s.profile())
  const main = register('main')
  for (const name of store.read('accounts').names || []) register(name)
  for (const name of Object.keys(labels)) register(name)
  if (slots.size > 8 || [...slots.keys()].some(duplicate))
    throw Error('Check account count and labels')
  function select(name = 'main') {
    const slot = slots.get(name)
    if (!slot) throw Error('Unknown account')
    return slot
  }
  const autoRouting = () => store.read('account-routing').mode === 'auto'
  function markExhausted(name) {
    const profile = slots.get(name)?.profile()
    if (profile) store.write('quota-rejection/' + name, { profile, until: Date.now() + 300000 })
  }
  async function chooseAccount(preferred = 'main', { exclude = [] } = {}) {
    if (!autoRouting()) return preferred
    async function remaining(name) {
      const slot = slots.get(name)
      if (!slot?.profile() || slot.busy()) return null
      const rejected = store.read('quota-rejection/' + name)
      if (exclude.includes(name) || (rejected.profile === slot.profile() && rejected.until > Date.now())) return 0
      let timer
      try {
        const rows = await Promise.race([
          slot.usage(),
          new Promise((resolve) => { timer = setTimeout(() => resolve([]), 5000) }),
        ])
        return rows.length && rows.every(row => Number.isFinite(row.left))
          ? Math.min(...rows.map(row => row.left)) : null
      } catch { return null } finally { clearTimeout(timer) }
    }
    const left = await remaining(preferred)
    // Unknown limits are not evidence of exhaustion. Keep the owner's selection.
    if (left === null || left > 0) return preferred
    const names = [...slots.keys()]
    const offset = Math.max(0, names.indexOf(preferred))
    const next = [...names.slice(offset + 1), ...names.slice(0, offset)]
    const candidates = await Promise.all(next.map(async name => ({ name, left: await remaining(name) })))
    return candidates.find(row => row.left !== null && row.left > 0)?.name
  }
  async function dashboard(active, reply) {
    const rows = await Promise.all(
      [...slots].map(async ([name, s]) => ({ name, ...(await accountInfo(s)) })),
    )
    const lines = rows.map(
      ({ name, text }) =>
        strong(accountLabel(name) + (active === name && slots.get(name).profile() ? '  ✓' : '')) +
        '\n' +
        text,
    )
    const keys = rows.map(({ name, left }) => [
      slots.get(name).profile()
        ? btn(
            accountLabel(name) + ' · ' + (left === undefined ? 'limits unknown' : left + '% left'),
            '/inspect ' + name,
            active === name ? 'primary' : undefined,
          )
        : btn('Connect ' + accountLabel(name), '/signin ' + name),
    ])
    return reply(
      '**Codex · remaining**\n\n' + lines.join('\n\n') + '\n\nTap an account for reset times.',
      [
        ...keys,
        [btn('Refresh', '/accounts'), btn('Add account', '/addaccount')],
        [btn('Alert settings', '/alerts')],
        [btn('Routing · ' + (autoRouting() ? 'auto (experimental)' : 'manual'), '/routing')],
        back,
      ],
    )
  }
  async function inspect(name, reply) {
    if (!slots.get(name)?.profile()) return dashboard(undefined, reply)
    const { text } = await accountInfo(select(name), true)
    return reply(
      strong(accountLabel(name)) +
        '\n' +
        text +
        '\n\nSwitching sends the next prompt and a short excerpt of the last turn to this login. Existing threads stay separate.',
      [
        [
          btn('Use ' + accountLabel(name), '/account ' + name, 'primary'),
          btn('Refresh', '/inspect ' + name),
        ],
        [btn('Sign out', '/signout ' + name), btn('Accounts', '/accounts')],
        back,
      ],
    )
  }
  const monitor = createMonitor(slots, store, options.notify, accountLabel)
  async function showUsage(name = 'main', reply, direct) {
    const { text } = await accountInfo(select(name), true, direct)
    return reply(
      strong(direct ? accountLabel(name) + ' · remaining' : 'Codex · remaining') + '\n\n' + text,
      [[btn('Refresh', '/usage'), ...(direct ? [btn('Accounts', '/accounts')] : [])], back],
    )
  }
  let namingUntil = 0
  function signIn(name, reply) {
    if (!/^[a-z][a-z0-9_-]{0,19}$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name))
      return reply(
        'Use a name starting with a lowercase letter, up to 20 letters, digits, underscores or hyphens. Try /addaccount again.',
      )
    if (slots.get(name)?.profile()) return inspect(name, reply)
    return reply(
      '**Connect ' +
        accountLabel(name) +
        '**\n\nChoose Browser on the computer running the bot. Use a device code on a server if your workspace permits it.',
      [[btn('Browser', '/browser ' + name), btn('Device code', '/device ' + name)], back],
    )
  }
  function onboarding(cmd, arg, reply, plain) {
    if (cmd === 'routing') {
      if (['auto', 'manual'].includes(arg)) store.write('account-routing', { mode: arg })
      return reply(
        '**Account routing · ' + (autoRouting() ? 'automatic (experimental)' : 'manual') + '**\n\n' +
        'Automatic mode checks ordinary private Codex tasks before starting. An exhausted login switches to the next connected login with known capacity. Threads stay separate. A quota rejection before work starts can switch accounts and retry. Work that already started is never replayed automatically. Approved plans and checks keep their selected login.',
        [[btn('Automatic', '/routing auto'), btn('Manual', '/routing manual')], back],
      )
    }
    if (namingUntil && !cmd && plain) {
      const expired = Date.now() >= namingUntil
      namingUntil = 0
      if (expired) return reply('Name request expired. Use /addaccount again.', [back])
      return signIn(plain, reply)
    }
    if (cmd) namingUntil = 0
    if (cmd === 'addaccount' && !arg) {
      namingUntil = Date.now() + 120000
      return reply(
        '**Add a Codex login**\n\nSend a short name like work or personal within two minutes. Never send a password or token.',
        [[btn('Cancel', '/accounts')]],
      )
    }
    if (cmd === 'signin') return signIn(arg || 'main', reply)
    if (cmd === 'signout' && slots.has(arg))
      return reply(
        'Sign out of ' + accountLabel(arg) + ' on this host? Your conversations stay on disk.',
        [
          [
            btn('Sign out ' + accountLabel(arg), '/logout ' + arg, 'danger'),
            btn('Cancel', '/accounts'),
          ],
        ],
      )
    if (cmd === 'alerts' || cmd === 'tune') {
      const prefs = store.read('usage-alerts')
      if (arg === 'on' || arg === 'off') prefs.enabled = arg === 'on'
      store.write('usage-alerts', prefs)
      return reply(
        '**Usage alerts**\n\n5-hour: 80%, 60%, 40%, 20% remaining.\nWeekly: 50%, 10% remaining.\nOne new alert per crossed milestone, without repeat or reset messages.',
        [
          [btn((prefs.enabled !== false ? '✓ ' : '') + 'On', '/alerts on'),
           btn((prefs.enabled === false ? '✓ ' : '') + 'Off', '/alerts off')],
          [btn('Accounts', '/accounts')],
          back,
        ],
      )
    }
    if (cmd === 'setup')
      return reply(
        '**Connect an agent**\n\nYour Telegram account is paired. Choose a login or configure an agent on the host.',
        [
          [btn('ChatGPT · Codex', '/signin main'), btn('Add account', '/addaccount')],
          [btn('Other agents', '/agents')],
          [btn('Accounts', '/accounts'), btn('Host health', '/health')],
        ],
      )
  }
  async function add(arg, reply) {
    const [name, method = process.platform === 'win32' ? 'browser' : 'device', extra] =
      arg.split(/\s+/)
    if (
      !/^[a-z][a-z0-9_-]{0,19}$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name) ||
      name === 'main' ||
      extra ||
      !['browser', 'device'].includes(method)
    )
      return reply('Use /addaccount work browser or /addaccount personal device.')
    if (duplicate(name)) return reply('That name is already in use.')
    if (changing || slots.get(name)?.profile())
      return reply('That login is already connected or busy.')
    if (slots.size >= 8 && !slots.has(name))
      return reply('This installation supports eight Codex logins.')
    changing = true
    try {
      const slot = register(name)
      await mkdir(slot.home(), { recursive: true, mode: 0o700 })
      store.write('accounts', { names: [...slots.keys()] })
      if (await slot.refresh()) return reply('Account reconnected. Use /accounts.')
      return await slot.switchAccount(true, reply, method)
    } finally {
      changing = false
    }
  }
  return {
    ...main,
    get model() {
      return main.model
    },
    openModel: options.openModel,
    modelsByAgent: models,
    native: options.native,
    select,
    autoRouting,
    chooseAccount,
    markExhausted,
    accountLabel,
    add,
    dashboard,
    inspect,
    onboarding,
    showUsage,
    namespace,
    anyLogin,
    available: (name) => Boolean(slots.get(name)?.profile()),
    busy: () => changing || [...slots.values()].some((s) => s.busy()),
    async refresh() {
      await main.refresh()
      if (main.profile()) namespace()
      await Promise.allSettled([...slots.values()].slice(1).map((s) => s.refresh()))
      return Boolean(main.profile())
    },
    monitor,
    async logout(name, reply) {
      if (!slots.has(name)) return reply('Choose a login from /accounts.')
      return select(name).switchAccount(false, reply)
    },
  }
}
