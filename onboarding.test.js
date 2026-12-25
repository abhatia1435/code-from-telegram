import test from 'node:test'
import assert from 'node:assert/strict'
import { pairOwner } from './install.js'

test('the installer pairs only the matching private sender after confirmation on the host', async () => {
  let link,
    calls = 0
  const input = {
    token: '123:' + 'x'.repeat(35),
    username: 'demo_bot',
    show: (url) => {
      link = new URL(url)
    },
    confirm: async (id) => id === 456,
    request: async (url, options) => {
      assert.ok(url.endsWith('/getUpdates'))
      const challenge = link.searchParams.get('start')
      assert.ok(challenge.length >= 24)
      const msg = {
        chat: { id: 456, type: 'private' },
        from: { id: 456 },
        text: '/start ' + challenge,
      }
      const messages = [
        { ...msg, chat: { id: 456, type: 'group' } },
        { ...msg, from: { id: 777 } },
        { ...msg, text: '/start wrong' },
        { ...msg, from: { id: 456, is_bot: true } },
      ]
      if (calls++) {
        assert.equal(JSON.parse(options.body).offset, 5)
        messages.push(msg)
      }
      return {
        json: async () => ({
          ok: true,
          result: messages.map((message, i) => ({ update_id: i + 1, message })),
        }),
      }
    },
  }
  assert.equal(await pairOwner(input), 456)
  assert.equal(calls, 2)
  calls = 0
  await assert.rejects(pairOwner({ ...input, confirm: async () => false }), /cancel/i)
  await assert.rejects(
    pairOwner({
      ...input,
      request: async () => {
        throw Error(input.token)
      },
    }),
    (e) => !e.message.includes(input.token),
  )
})

import { bridge, sessions } from './bridge.js'
import { accounts } from './accounts.js'
import { callbackMessage, telegram } from './telegram.js'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

function setup(t, connected = true, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'setup-'))
  const store = sessions(':memory:')
  t.after(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const logins = new Set(connected ? ['main'] : [])
  const turns = [],
    sent = []
  const svc = accounts({ store, root, workspace: root, ...extra }, ({ slot, root }) => ({
    home: () => join(root, 'codex'),
    profile: () => (logins.has(slot) ? slot : undefined),
    refresh: async () => logins.has(slot),
    busy: () => false,
    model: 'test',
    check: async () => slot + ' usage',
    usage: async () => [
      { key: 'primary', left: 62, text: '5h · 62% left · resets 12:00 UTC' },
      { key: 'secondary', left: 8, text: '7d · 8% left · resets 18:00 UTC' },
    ],
    switchAccount: async (login, reply) => {
      if (login) logins.add(slot)
      else logins.delete(slot)
      await reply('Done')
    },
  }))
  const api = async (method, payload) => {
    sent.push(payload)
    return { message_id: 88 }
  }
  const handle = bridge({
    owner: 1,
    group: -1,
    me: { id: 2, username: 'test_bot' },
    svc,
    store,
    mode: extra.mode || 'danger-full-access',
    send: telegram(api).send,
    run: async (turn) => {
      turns.push(turn)
      turn.save?.('test-' + turns.length)
      return 'done'
    },
  })
  const chat = { type: 'private', id: 1 }
  const msg = async (text, other = {}) => {
    await handle({ text, from: { id: 1 }, chat, ...other })
    return sent.at(-1)
  }
  const buttons = () => sent.at(-1)?.reply_markup?.inline_keyboard?.flat() || []
  const tap = async (pattern) => {
    const button = buttons().find((b) => pattern.test(b.text))
    assert.ok(
      button,
      'Missing ' +
        pattern +
        ' on ' +
        buttons()
          .map((b) => b.text)
          .join(','),
    )
    const update = callbackMessage(
      {
        data: button.callback_data,
        from: { id: 1 },
        message: { chat, from: { id: 2 }, message_id: 88 },
      },
      1,
      2,
    )
    assert.ok(update, 'Rejected callback ' + button.callback_data)
    await handle(update)
    return sent.at(-1)
  }
  return { msg, tap, turns, svc, buttons, logins, store, sent }
}

test('owner can add an isolated login from buttons, inspect both windows and switch before the first task', async (t) => {
  const { msg, tap, turns, svc, buttons } = setup(t)
  await msg('/accounts')
  assert.ok(buttons().some((b) => b.text.includes('8%')))
  await tap(/Add account/i)
  await msg('work')
  await tap(/Device code/i)
  assert.ok(svc.available('work'))
  assert.notEqual(svc.select('work').home(), svc.home())
  await msg('/accounts')
  const preview = await tap(/work/)
  assert.match(preview.text, /62%.*12:00 UTC.*8%.*18:00 UTC/s)
  await tap(/Use work/)
  await msg('task')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].account, 'work')
})

test('private owner can change the warning threshold and recovery notification without changing login', async (t) => {
  const { msg, tap, store } = setup(t)
  await msg('/accounts')
  await tap(/Alert settings/)
  await tap(/25%/)
  assert.ok(
    (await msg('/alerts')).reply_markup.inline_keyboard
      .flat()
      .some((b) => b.text === 'Reset alerts · off'),
  )
  const messages = []
  const { alerts } = await import('./services.js')
  const state = {}
  for (const left of [24, 23, 9, 4, 90])
    await alerts(
      [{ left, key: 'primary', text: String(left), reset: left === 90 ? 2 : 1 }],
      state,
      async (m) => messages.push(m),
      store.read('usage-alerts'),
    )
  assert.equal(messages.length, 3)
  assert.match(messages[0], /24/)
  assert.match(messages[2], /4/)
  assert.match((await msg('/alerts', { chat: { type: 'group', id: -1 } })).text, /private/)
})

test('simple mode keeps the essential controls and switching modes preserves the active thread', async (t) => {
  const { msg, tap, buttons, turns } = setup(t)
  await msg('first')
  await msg('/menu')
  assert.ok(buttons().some((b) => b.text === 'Reasoning'))
  assert.ok(!buttons().some((b) => b.text === 'Queue'))
  await tap(/Advanced mode/)
  assert.ok(buttons().some((b) => b.text === 'Queue'))
  await msg('/menu')
  await tap(/Simple mode/)
  await msg('second')
  assert.equal(turns[1].id, 'test-1')
  assert.equal(turns[1].workflow, 'solo')
})

test('ask mode binds a one-time decision to one task, declines repeat taps and never escalates in a group', async (t) => {
  const { msg, tap, buttons, turns } = setup(t)
  await msg('/new original')
  await msg('/access')
  await tap(/Ask me/)
  await msg('edit this project')
  assert.equal(turns.length, 0)
  const callback = buttons().find((b) => b.text === 'Allow once').callback_data
  await tap(/Allow once/)
  assert.equal(turns[0].permission, 'workspace-write')
  await msg(callback.split('~')[0], { callback: true })
  assert.equal(turns.length, 1)
  await msg('do another task')
  await tap(/Deny/)
  assert.equal(turns.length, 1)
  await msg('/access read-only')
  await msg('inspect')
  assert.equal(turns.at(-1).permission, 'read-only')
  assert.match(
    (await msg('/access danger-full-access', { chat: { type: 'group', id: -1 } })).text,
    /private/,
  )
})
test('a read-only host blocks a forged higher access choice', async () => {
  const { bounded } = await import('./permissions.js')
  assert.equal(bounded('read-only', 'danger-full-access'), 'read-only')
  assert.equal(bounded('workspace-write', 'danger-full-access'), 'workspace-write')
  assert.equal(bounded('danger-full-access', 'read-only'), 'read-only')
})

test('two low accounts share a single quiet card across timer overlap, jitter, restart and recovery', async (t) => {
  const store = sessions(':memory:')
  t.after(() => store.close())
  store.write('accounts', { names: ['personal'] })
  let reset = Math.floor(Date.now() / 1000) + 36000,
    left = 9
  const cards = []
  const make = () =>
    accounts(
      {
        root: tmpdir(),
        store,
        notify: async (text, keys, id) => {
          cards.push({ text, id })
          return { message_id: 71 }
        },
      },
      ({ slot }) => ({
        profile: () => slot,
        busy: () => false,
        usage: async () => [
          {
            key: 'secondary',
            label: '7d',
            when: 'Sun 03:32',
            text: '7d · ' + left + '% left · resets Sun 03:32',
            left,
            reset,
          },
        ],
      }),
    )
  const svc = make()
  await Promise.all([svc.monitor(), svc.monitor()])
  assert.equal(cards.length, 1)
  assert.match(cards[0].text, /main.*9%.*personal.*9%/s)
  assert.ok(cards[0].text.length < 240)
  for (let i = 0; i < 4; i++) {
    reset += 2
    left = 8
    await make().monitor()
  }
  assert.equal(cards.length, 1)
  left = 5
  await make().monitor()
  assert.equal(cards[1].id, 71)
  left = 90
  reset += 604800
  await make().monitor()
  assert.equal(cards.length, 2)
})

test('the agent picker isolates each OpenCode model thread and keeps the Codex session', async (t) => {
  const { msg, tap, turns } = setup(t, true, {
    openModel: 'demo/base',
    claudeModel: 'anthropic/claude-test',
    geminiModel: 'google/gemini-test',
  })
  await msg('first')
  for (const name of ['Claude', 'Gemini', 'OpenCode', 'Claude', 'Codex']) {
    await msg('/provider')
    await tap(new RegExp('^' + name))
    await msg('next')
  }
  assert.deepEqual(
    turns.map((x) => x.model),
    [
      'test',
      'anthropic/claude-test',
      'google/gemini-test',
      'demo/base',
      'anthropic/claude-test',
      'test',
    ],
  )
  assert.deepEqual(
    turns.map((x) => x.id),
    [undefined, undefined, undefined, undefined, 'test-2', 'test-1'],
  )
})
test('first run with no login can select a configured agent and unconfigured agents never silently fall back', async (t) => {
  const { msg, turns } = setup(t, false, { geminiModel: 'google/gemini-test' })
  assert.match((await msg('/setup')).text, /Connect an agent/)
  await msg('/agents')
  assert.match((await msg('/provider claude')).text, /CLAUDE_OPENCODE_MODEL/)
  await msg('/provider gemini')
  await msg('question')
  assert.equal(turns[0].model, 'google/gemini-test')
})

test('silent alert delivery edits the existing message and does not post duplicates on transient errors', async () => {
  const { usageNotifier } = await import('./usage.js')
  const calls = []
  let failure
  const notify = usageNotifier(async (method, payload) => {
    calls.push([method, payload])
    if (failure && method === 'editMessageText') throw failure
    return { message_id: 33 }
  }, 1)
  await notify('**Low capacity**', [])
  assert.equal(calls[0][1].disable_notification, true)
  assert.equal(calls[0][1].entities[0].type, 'bold')
  await notify('Updated', [], 33)
  assert.equal(calls[1][1].message_id, 33)
  failure = Error('timeout')
  await assert.rejects(notify('Updated', [], 33))
  assert.equal(calls.length, 3)
  failure = { unchanged: true }
  await notify('Updated', [], 33)
  assert.equal(calls.length, 4)
  failure = { missing: true }
  await notify('Updated', [], 33)
  assert.equal(calls[5][0], 'sendMessage')
  assert.equal(calls[5][1].disable_notification, true)
})
test('usage details show a compact bar and reset time, without account names in groups', async (t) => {
  const { msg } = setup(t)
  const dm = await msg('/usage')
  assert.match(dm.text, /main.*▰.*62%.*12:00 UTC/s)
  const group = await msg('/usage', { chat: { type: 'group', id: -1 } })
  assert.doesNotMatch(group.text, /\b(main|personal)\b/)
})

test('active-account buttons from setup are session-bound', async (t) => {
  const { msg, tap, turns } = setup(t)
  await msg('/new test')
  await msg('/setup')
  await tap(/ChatGPT/)
  assert.doesNotMatch((await tap(/Use main/)).text, /belongs to another/)
  assert.equal(turns.length, 0)
  const answer = await msg('/menu')
  assert.match(answer.text, /test/)
})
test('full access requires a fresh confirmation, is scoped to one session and a read-only decision is enforced', async (t) => {
  const { msg, tap, turns, buttons } = setup(t)
  await msg('/new test')
  await msg('/access read-only')
  await msg('/access full')
  const old = buttons().find((b) => b.text === 'Confirm full access')
  await msg('/menu')
  await msg(old.callback_data.split('~')[0], { callback: true })
  await msg('review')
  assert.equal(turns[0].permission, 'read-only')
  await msg('/access full')
  await tap(/Confirm full access/)
  await msg('update')
  assert.equal(turns[1].permission, 'danger-full-access')
  await msg('/access ask')
  await msg('inspect only')
  await tap(/Read only/)
  assert.equal(turns[2].permission, 'read-only')
})

const native = { claude: { models: ['default', 'sonnet'] }, gemini: { models: ['default'] } }
test('native agent buttons keep four histories and respect /fresh and the model picker', async (t) => {
  const { msg, tap, turns } = setup(t, true, {
    native,
    openModel: 'test/base',
    claudeModel: 'anthropic/alias',
  })
  await msg('first')
  for (const name of ['Claude Code', 'Gemini CLI', 'OpenCode', 'Claude Code', 'Codex']) {
    await msg('/provider')
    await tap(new RegExp('^' + name))
    if (name === 'Claude Code' && turns.length === 1) {
      await msg('/model')
      await tap(/sonnet/)
      assert.match((await msg('/access')).text, /inspection/)
      assert.match((await msg('/usage')).text, /Claude Code/)
    }
    await msg('next')
  }
  assert.deepEqual(
    turns.map((x) => x.provider),
    ['codex', 'claude', 'gemini', 'opencode', 'claude', 'codex'],
  )
  assert.deepEqual(
    turns.map((x) => x.model),
    ['test', 'sonnet', 'default', 'test/base', 'sonnet', 'test'],
  )
  assert.deepEqual(
    turns.map((x) => x.id),
    [undefined, undefined, undefined, undefined, 'test-2', 'test-1'],
  )
  await msg('/provider gemini')
  await msg('/fresh confirm')
  await msg('another')
  assert.equal(turns[6].id, undefined)
})
test('native chat needs no Codex login', async (t) => {
  const { msg, turns } = setup(t, false, { native })
  await msg('/provider claude')
  await msg('first')
  assert.equal(turns[0]?.provider, 'claude')
})

test('native and OpenCode aliases coexist without sharing thread IDs or falling back when a CLI disappears', async (t) => {
  const { msg, tap, svc, turns } = setup(t, true, {
    native: structuredClone(native),
    claudeModel: 'anthropic/alias',
  })
  await msg('/provider')
  await tap(/^Claude via OpenCode/)
  await msg('alias')
  await msg('/provider claude')
  await msg('native')
  await msg('/provider claude-open')
  await msg('alias again')
  assert.deepEqual(
    turns.map((t) => [t.provider, t.id]),
    [
      ['opencode', undefined],
      ['claude', undefined],
      ['opencode', 'test-1'],
    ],
  )
  await msg('/provider claude')
  delete svc.native.claude
  assert.match((await msg('blocked')).text, /installed agent/)
  assert.equal(turns.length, 3)
})

test('account labels stay private while switches and alerts use stable slots', async (t) => {
  let warning
  const { msg, tap, logins, svc, turns } = setup(t, true, {
    labels: { main: 'Team A', work: 'Team B' },
    notify: async (text) => {
      warning = text
    },
  })
  logins.add('work')
  assert.match((await msg('/accounts')).text, /Team A.*Team B/s)
  await tap(/Team B/)
  assert.match((await tap(/Use Team B/)).text, /Team B/)
  await msg('go')
  assert.equal(turns.at(-1).account, 'work')
  assert.match((await msg('/menu')).text, /Team B/)
  assert.doesNotMatch((await msg('/menu', { chat: { id: -1, type: 'group' } })).text, /Team [AB]/)
  await svc.monitor()
  assert.match(warning, /Team A.*Team B/s)
  assert.throws(() => setup(t, true, { labels: { main: 'Same', work: 'same' } }), /labels/)
  assert.throws(() => setup(t, true, { labels: { work: 'bad\nname' } }), /label/)
})

test('confirm-full hosts require private confirmation and default new sessions to read only', async (t) => {
  const { msg, tap, turns, buttons } = setup(t, true, { mode: 'confirm-full' })
  await msg('/new first')
  await msg('/access')
  assert.ok(!buttons().some((b) => /Workspace|Ask me/.test(b.text)))
  assert.match((await msg('/access workspace-write')).text, /unavailable/)
  await msg('one')
  await msg('/access full')
  await tap(/Confirm full access/)
  await msg('two')
  await msg('/new second')
  await msg('three')
  assert.deepEqual(
    turns.map((x) => x.permission),
    ['read-only', 'danger-full-access', 'read-only'],
  )
})
