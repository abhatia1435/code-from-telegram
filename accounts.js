import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { services } from './services.js'
import { btn, back, strong } from './ui.js'

// Each named slot has its own Codex home. The legacy home remains "main".
export function accounts(options, create = services) {
  const { store, root } = options
  const slots = new Map()
  const scope = store.read('owner-scope')
  function namespace() {
    // Preserve the original room prefix even when a different login is selected.
    if (main.profile() && scope.id && main.profile() !== scope.id) return main.profile()
    if (!scope.id && (main.profile() || anyLogin() || options.openModel)) {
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
          notify: (text) => options.notify(name + ' • ' + text),
        }),
      )
    return slots.get(name)
  }
  const anyLogin = () => [...slots.values()].some((s) => s.profile())
  const main = register('main')
  for (const name of store.read('accounts').names || []) register(name)
  function select(name = 'main') {
    const slot = slots.get(name)
    if (!slot) throw Error('Unknown account')
    return slot
  }
  async function dashboard(active, reply) {
    const lines = await Promise.all(
      [...slots].map(async ([name, s]) => {
        const status = s.profile()
          ? await s.check().catch(() => 'Usage temporarily unavailable')
          : 'Signed out'
        return strong(name + (active === name ? '  ✓' : '')) + '\n' + status
      }),
    )
    lines.push(
      '**OpenCode**\n' + (options.openModel || 'Not configured') + '\nUsage managed by its provider.',
    )
    const keys = [...slots]
      .filter(([, s]) => s.profile())
      .map(([name]) => [btn('Use ' + name, '/account ' + name)])
    return reply(
      '**Accounts and usage**\n\n' +
        lines.join('\n\n') +
        '\n\nSelecting a login shares the next prompt and a brief excerpt of the last turn.\n\nAdd a login with /addaccount name browser.',
      [...keys, [btn('Refresh', '/accounts')], back],
    )
  }
  async function add(arg, reply) {
    const [name, method = process.platform === 'win32' ? 'browser' : 'device', extra] = arg.split(/\s+/)
    if (
      !/^[a-z][a-z0-9_-]{0,19}$/.test(name) ||
      name === 'main' ||
      extra ||
      !['browser', 'device'].includes(method)
    )
      return reply('Use /addaccount work browser or /addaccount personal device.')
    if (changing || slots.get(name)?.profile()) return reply('That login is already connected or busy.')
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
    select,
    add,
    dashboard,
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
    async monitor() {
      await Promise.allSettled([...slots.values()].filter((s) => s.profile()).map((s) => s.check()))
    },
    async logout(name, reply) {
      if (changing || !slots.has(name)) return reply('Choose a login from /accounts.')
      return select(name).switchAccount(false, reply)
    },
  }
}
