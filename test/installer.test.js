import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  mkdirSync,
  existsSync,
  symlinkSync,
  copyFileSync,
  mkdtempSync,
  statSync,
  writeFileSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
import { dataHome, identity, verifyTelegram } from '../src/runtime.js'
import { configure } from '../install.js'
import { prepare, provision } from '../deploy-railway.js'

const token = '123:' + 'x'.repeat(35)
const values = { TELEGRAM_BOT_TOKEN: token, TELEGRAM_OWNER_ID: '456' }
const account = identity(values)
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bot test #'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }))
  return dir
}
function mock(url = '') {
  return async (endpoint, options) => {
    const method = endpoint.split('/').pop()
    assert.ok(['getMe', 'getWebhookInfo'].includes(method))
    assert.equal(options.redirect, 'error')
    return {
      json: async () => ({
        ok: true,
        result: method === 'getMe' ? { id: 123, is_bot: true, username: 'example' } : { url },
      }),
    }
  }
}
test('derive the bot ID and reject ambiguous identity settings', () => {
  assert.deepEqual(account, { botId: 123, owner: 456, group: 0, token })
  for (const bad of [
    { TELEGRAM_BOT_TOKEN: 'bad' },
    { TELEGRAM_OWNER_ID: '-1' },
    { TELEGRAM_OWNER_ID: '0' },
    { TELEGRAM_GROUP_ID: '1' },
    { TELEGRAM_BOT_ID: '999' },
  ])
    assert.throws(() => identity({ ...values, ...bad }))
  assert.throws(() => dataHome({ CFT_HOME: 'relative' }))
})
test('failed checks never save a token or disclose it in the error', async (t) => {
  const home = fixture(t)
  await assert.rejects(configure(home, values, mock('https://example.com')), /webhook/)
  await assert.rejects(verifyTelegram({ ...account, botId: 789 }, mock()), /mismatch/)
  await assert.rejects(
    configure(home, values, async (url) => {
      throw Error(url)
    }),
    (e) => !e.message.includes(token) && e.message.includes('verification'),
  )
  assert.deepEqual(readdirSync(home), [])
  writeFileSync(join(home, 'file'), 'hello')
  await assert.rejects(
    configure(home, { ...values, WORKSPACE: join(home, 'file') }, mock()),
    /Workspace/,
  )
})
test('a fresh install loads on restart and preserves existing secrets and workspace', async (t) => {
  const home = fixture(t)
  await configure(home, values, mock())
  const file = join(home, '.env')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const content = readFileSync(file)
  await assert.rejects(
    configure(home, { ...values, TELEGRAM_OWNER_ID: '777' }, mock()),
    /preserved/,
  )
  assert.deepEqual(readFileSync(file), content)
  const script =
    "import {runtime} from '../src/runtime.js';const {botId,owner,workspace,outbox,mode}=runtime(); console.log(JSON.stringify({botId,owner,workspace,outbox,mode,token:process.env.TELEGRAM_BOT_TOKEN}))"
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: import.meta.dirname,
    env: { CFT_HOME: home, SystemRoot: process.env.SystemRoot },
  })
  assert.deepEqual(JSON.parse(output), {
    botId: 123,
    owner: 456,
    workspace: join(home, 'workspace'),
    outbox: join(home, 'outbox'),
    mode: 'read-only',
  })
})
test('Railway stages only runtime inputs, requires a volume and sends secrets on stdin', (t) => {
  const dir = fixture(t)
  prepare(dir)
  const files = readdirSync(dir)
  assert.ok(files.includes('index.js') && files.includes('src') && existsSync(join(dir, 'src', 'runtime.js')))
  assert.ok(
    !files.some(
      (f) =>
        f.startsWith('.env') ||
        f.endsWith('.test.js') ||
        f.includes('sqlite') ||
        f === 'node_modules',
    ),
  )
  const { deploy } = JSON.parse(readFileSync(join(dir, 'railway.json')))
  assert.equal(deploy.requiredMountPath, '/data')
  assert.equal(deploy.numReplicas, 1)
  assert.equal(deploy.sleepApplication, false)
  const calls = []
  provision(account, (args, input) => calls.push({ args, input }), 'smoke')
  assert.equal(calls[0].args[0], 'init')
  assert.ok(calls.find((c) => c.args[0] === 'volume').args.includes('/data'))
  assert.ok(calls.every((c) => !c.args.join(' ').includes(token)))
  assert.ok(calls.find((c) => c.input === token).args.includes('--stdin'))
  assert.equal(calls.at(-1).args[0], 'up')
  const stopped = []
  assert.throws(() =>
    provision(
      account,
      (args) => {
        stopped.push(args[0])
        if (args[0] === 'volume') throw Error('mount')
      },
      'smoke',
    ),
  )
  assert.ok(!stopped.includes('up') && !stopped.includes('variable'))
})

test('installed launcher answers the owner /start with an inline menu and isolated storage', async (t) => {
  const home = fixture(t)
  await configure(home, values, mock())
  const app = join(home, 'app')
  mkdirSync(app)
  prepare(app)
  symlinkSync(join(import.meta.dirname, '..', 'node_modules'), join(app, 'node_modules'), 'junction')
  copyFileSync(join(import.meta.dirname, '..', 'host.js'), join(app, 'host.js'))
  writeFileSync(
    join(app, 'mock.mjs'),
    `
 let sent=false
 globalThis.fetch=async (url,options)=>{
   const method=String(url).split('/').pop()
   let result=true
   if(method==='getMe')result={id:123,is_bot:true,username:'example'}
   else if(method==='getWebhookInfo')result={url:''}
   else if(method==='getUpdates'){
     if(sent)return new Promise(()=>{})
     sent=true
     result=[{update_id:1,message:{message_id:2,date:Math.floor(Date.now()/1000),chat:{id:456,type:'private'},from:{id:456},text:'/start'}}]
   }else if(method==='sendMessage'){
     const message=JSON.parse(options.body)
     if(message.chat_id!==456||!message.text||!message.reply_markup?.inline_keyboard?.length)process.exit(1)
     console.log('owner menu delivered')
     process.exit(0)
   }else if(method!=='setMyCommands')process.exit(1)
   return {json:async()=>({ok:true,result})}
 }
 `,
  )
  const output = execFileSync(
    process.execPath,
    ['--import', './host.js', '--import', './mock.mjs', 'index.js'],
    {
      cwd: app,
      timeout: 12000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: home,
        USERPROFILE: home,
      },
      encoding: 'utf8',
    },
  )
  assert.match(output, /owner menu delivered/)
  assert.ok(statSync(join(home, '123-456.sqlite')).isFile())
  assert.ok(statSync(join(home, 'outbox')).isDirectory())
})

test('Railway standby packages the worker without requiring credentials or starting Telegram', async (t) => {
  const dir = fixture(t)
  prepare(dir)
  const calls = []
  provision(undefined, (args, input) => calls.push({ args, input }), 'preview', { standby: true })
  assert.ok(calls.find((c) => c.args.includes('CFT_STANDBY') && c.input === '1'))
  assert.ok(!calls.some((c) => c.args.join(' ').includes('TELEGRAM_')))
  const { boot } = await import('../railway-start.js')
  let callsToBot = 0
  const mode = await boot({ CFT_HOME: dir, CFT_STANDBY: '1' }, async () => {
    callsToBot++
  })
  assert.equal(mode, 'standby')
  await assert.rejects(boot({
    CFT_HOME: dir,
    CFT_STANDBY: '1',
    OPENCODE_MODEL: 'sample/model',
    OPENCODE_BIN: join(dir, 'missing-cli'),
  }, () => { callsToBot++ }), {code:'ENOENT'})
  assert.equal(callsToBot, 0)
  await assert.rejects(
    boot({ CFT_HOME: dir, CFT_STANDBY: 'oops' }, async () => {
      callsToBot++
    }),
  )
  assert.equal(callsToBot, 0)
})

test('configured GitHub repositories appear in the project picker without overwriting local work or passing secrets to agents', async (t) => {
  const { boot } = await import('../railway-start.js')
  const root = fixture(t)
  const env = {
    CFT_HOME: root,
    CFT_GITHUB_REPOS: JSON.stringify({ demo: 'example/demo' }),
    CFT_GITHUB_TOKEN: 'fake',
  }
  const folder = join(root, 'workspace', 'demo')
  const clone = async (url, path, key) => {
    assert.equal(url, 'https://github.com/example/demo.git')
    assert.equal(key, 'fake')
    mkdirSync(path, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: path })
    execFileSync('git', ['remote', 'add', 'origin', url], { cwd: path })
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'first',
      ],
      { cwd: path },
    )
  }
  const start = async () => {
    const { projects } = await import('../src/projects/projects.js')
    assert.equal(env.CFT_GITHUB_TOKEN, undefined)
    assert.equal(projects(join(root, 'workspace'), env.PROJECTS).directory('demo'), await realpath(folder))
  }
  await boot(env, start, clone)
  writeFileSync(join(folder, 'local.txt'), 'unsaved')
  await boot(
    { ...env, PROJECTS: undefined },
    async () => {},
    async () => assert.fail('cloned again'),
  )
  assert.equal(readFileSync(join(folder, 'local.txt'), 'utf8'), 'unsaved')
  for (const spec of [
    { demo: 'example/other' },
    { bad: '../bad' },
    { other: 'https://evil.example/path' },
    { '../bad': 'owner/repo' },
  ]) {
    await assert.rejects(
      boot({ CFT_HOME: root, CFT_GITHUB_REPOS: JSON.stringify(spec) }, async () => {}, clone),
    )
  }
})
