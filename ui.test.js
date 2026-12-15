import test from 'node:test'
import assert from 'node:assert/strict'
import { render, panel, splitChoices } from './ui.js'
import { telegram, callbackMessage } from './telegram.js'
import { bridge, sessions } from './bridge.js'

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
  assert.match(calls.at(-1).text, /Command completed\nWriting a reply\n\nDone/)
  assert.equal(calls.at(-1).reply_markup.inline_keyboard[0][0].text, 'ok')
})
