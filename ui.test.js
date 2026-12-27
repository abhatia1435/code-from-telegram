import test from 'node:test'
import assert from 'node:assert/strict'
import { render, panel, splitChoices } from './ui.js'
import { telegram, callbackMessage, taskFooter } from './telegram.js'
import { bridge, sessions } from './bridge.js'
import { checkLog } from './checks.js'

test('long Node results lead with test counts and collapse verbose output in one message', () => {
  const log = checkLog(
    'ok\n'.repeat(180) + 'ℹ tests 120\nℹ pass 118\nℹ fail 0\nℹ skipped 2\nℹ duration_ms 230',
  )
  const [page] = render(log)
  assert.match(page.text, /^118 passed · 0 failed · 2 skipped/)
  assert.ok(page.entities.some((e) => e.type === 'expandable_blockquote'))
  assert.equal(render(log).length, 1)
})

test('native formatting keeps literal HTML, Unicode and long code intact', () => {
  const code = '🙂'.repeat(4200)
  const parts = render(
    '**Files**\n`C:\\dev`\n>>> Updated\n>>> Tested\n\n```js\n' + code + '\n```\n<b>literal</b>',
  )
  assert.ok(parts.every((p) => p.text.length <= 3800 && p.text.isWellFormed()))
  const entities = parts.flatMap((p) =>
    p.entities.map((e) => [e.type, p.text.slice(e.offset, e.offset + e.length)]),
  )
  assert.deepEqual(entities.slice(0, 3), [
    ['bold', 'Files'],
    ['code', 'C:\\dev'],
    ['expandable_blockquote', 'Updated\nTested'],
  ])
  assert.equal(
    entities
      .filter(([k]) => k === 'pre')
      .map((x) => x[1])
      .join(''),
    code,
  )
  assert.ok(parts.at(-1).text.includes('<b>literal</b>'))
})
test('group menus omit the private host path', () => {
  const options = { state: { list: [] }, mode: 'danger-full-access', svc: { workspace: 'private-dir' } }
  assert.doesNotMatch(panel(options)[0], /private-dir/)
  assert.match(panel({ ...options, direct: true })[0], /Full access.*private-dir/s)
})
test('owner choices are scoped to one turn and never treated as commands', async () => {
  const turns = [],
    keys = []
  const handle = bridge({
    owner: 1,
    me: { id: 2, username: 'demo' },
    store: sessions(':memory:'),
    send: async (m, s, k) => keys.push(k),
    run: async (t) => {
      turns.push(t.request)
      return turns.length === 1 ? 'Which one?\n<choices>["/logout","Inspect"]</choices>' : 'OK'
    },
  })
  const msg = { chat: { id: 1, type: 'private' }, from: { id: 1 } }
  await handle({ ...msg, text: 'options' })
  const pick = keys[0][0][0].callback_data
  await handle({ ...msg, text: pick, callback: true, from: { id: 3 } })
  await handle({ ...msg, text: pick, callback: true })
  await handle({ ...msg, text: pick, callback: true })
  assert.deepEqual(turns, ['options', 'I chose option 1: /logout'])
  assert.equal(splitChoices('Hi\n<choices>["bad"]</choices>').options, undefined)
})
test('menu navigation edits existing card and ignores repeated taps', async () => {
  const calls = []
  const q = {
    message: { chat: { id: 1, type: 'private' }, message_id: 9, from: { id: 2 } },
    from: { id: 1 },
    data: '/menu',
  }
  const m = callbackMessage(q, 1, 2)
  await telegram(async (method, p) => {
    calls.push([method, p.message_id])
    throw Object.assign(Error(), { unchanged: true })
  }).send(m, 'menu')
  assert.deepEqual(calls, [['editMessageText', 9]])
})
test('progress exposes only activity labels and keeps choice buttons', async () => {
  const calls = []
  const view = telegram(async (method, p) => {
    calls.push(p)
    return { message_id: 1 }
  }).progress({ chat: { id: 1 } }, 1, false, 'demo')
  for (const k of ['reasoning', 'command_execution', 'command_done', 'agent_message']) view.update(k)
  await view.finish('Done', [[{ text: 'ok', callback_data: '/menu' }]])
  assert.equal(calls.at(-1).entities[0].type, 'expandable_blockquote')
  assert.match(calls.at(-1).text, /Thinking\nWriting a reply\n\nDone/)
  assert.doesNotMatch(calls.at(-1).text, /Running a command|Command completed/)
  assert.equal(calls.at(-1).reply_markup.inline_keyboard[0][0].text, 'ok')
})

test('quoted progress keeps only four short public updates and ignores tool payloads', async () => {
  const calls = []
  const view = telegram(async (_, p) => {
    calls.push(p)
    return { message_id: 1 }
  }).progress({ chat: { id: 1 } }, 1)
  for (let i = 0; i < 6; i++) view.update('commentary', 'Update ' + i + '\n' + 'x'.repeat(200))
  for (const kind of ['command_execution', 'command_done', 'command_failed', 'file_change', 'files_done', 'mcp_tool_call'])
    view.update(kind, 'Tool payload')
  await view.finish('Done')
  const page = calls.at(-1)
  const quote = page.entities.find(e => e.type === 'expandable_blockquote')
  const rows = page.text.slice(quote.offset, quote.offset + quote.length).split('\n')
  assert.equal(rows.length, 4)
  assert.ok(rows.every(row => row.length <= 180))
  assert.match(rows[0], /^Update 2 /)
  assert.match(rows[3], /^Update 5 /)
  assert.doesNotMatch(page.text, /Tool payload|Update 0|Update 1/)
})

test('task footer formats elapsed time and measured tokens', () => {
  assert.equal(taskFooter(134000, 922900), '2m 14s • 922.9K tokens')
  assert.equal(taskFooter(999, 0), '0s • 0 tokens')
  assert.equal(taskFooter(1000), '1s • tokens unavailable')
})

test('long tasks refresh capacity and put the footer on every reply page', async (t) => {
  let now = 0, reads = 0
  t.mock.method(Date, 'now', () => now)
  const calls = []
  const view = telegram(async (_, p) => {
    calls.push(p)
    return { message_id: 1 }
  }).progress({ chat: { id: 1 } }, 1, false, 'demo')
  view.usage(900000)
  view.usage(22900)
  view.capacity(async () => {
    reads++
    return '5-hour • 70% remaining\nWeekly • 77% remaining'
  })
  now = 300000
  await view.finish('x'.repeat(4000))
  assert.equal(reads, 1)
  for (const p of calls.slice(1)) {
    assert.match(p.text, /5m 0s • 922.9K tokens\n\n5-hour • 70% remaining\nWeekly • 77% remaining$/)
    assert.ok(p.text.length <= 4096)
  }
  assert.equal(calls.length, 3)
})

test('every task reads capacity; failed reads preserve the answer', async (t) => {
  let now = 0, reads = 0
  t.mock.method(Date, 'now', () => now)
  const calls = []
  const tg = telegram(async (_, p) => { calls.push(p); return { message_id: 1 } })
  const read = async () => { reads++; throw Error('offline') }
  const short = tg.progress({ chat: { id: 1 } }, 1)
  short.capacity(read)
  now = 299999
  await short.finish('Done')
  assert.equal(reads, 1)
  const long = tg.progress({ chat: { id: 1 } }, 1)
  long.capacity(read)
  now += 300000
  await long.finish('Still done')
  assert.equal(reads, 2)
  assert.match(calls.at(-1).text, /Still done[\s\S]*Capacity unavailable$/)
})

test('short answers include remaining limits and hung capacity reads have a delivery deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const tg = telegram(async (_, p) => { calls.push(p); return { message_id: 1 } })
  const short = tg.progress({ chat: { id: 1 } }, 1)
  short.capacity(async () => '5-hour • 42% remaining\nWeekly • 60% remaining')
  short.usage(15)
  await short.finish('Done')
  assert.match(calls.at(-1).text, /15 tokens[\s\S]*5-hour • 42% remaining\nWeekly • 60% remaining$/)
  const hung = tg.progress({ chat: { id: 1 } }, 1)
  hung.capacity(() => new Promise(() => {}))
  const done = hung.finish('Answer preserved')
  t.mock.timers.tick(5000)
  await done
  assert.match(calls.at(-1).text, /Answer preserved[\s\S]*Capacity unavailable$/)
})
