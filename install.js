import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import {
  statSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  linkSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { dataHome, identity, verifyTelegram } from './runtime.js'
import { rpc } from './codex.js'

export async function preflight(home) {
  execFileSync('git', ['--version'], { windowsHide: true, stdio: 'ignore' })
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const probe = mkdtempSync(join(home, '.check-'))
  try {
    const path = join(probe, 'probe.sqlite')
    const db = new DatabaseSync(path)
    try {
      db.exec("CREATE TABLE test(value TEXT); INSERT INTO test VALUES ('ok')")
    } finally {
      db.close()
    }
    const opened = new DatabaseSync(path, { readOnly: true })
    try {
      if (opened.prepare('SELECT value FROM test').get().value !== 'ok')
        throw Error('Storage test failed.')
    } finally {
      opened.close()
    }
    const codex = join(probe, 'codex')
    mkdirSync(codex)
    // Descendant processes may retain their working directory briefly on Windows.
    await rpc(home, codex, (send) => send('account/read'))
  } finally {
    await rm(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
  console.log('Ready: Git, SQLite writes and isolated Codex startup passed.')
}

export async function configure(home, values, request = fetch) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const file = join(home, '.env')
  if (existsSync(file)) throw Error('Existing settings preserved. Use the installed service.')
  const account = identity(values)
  if (values.WORKSPACE && !isAbsolute(values.WORKSPACE))
    throw Error('Enter an absolute project path.')
  const workspace = values.WORKSPACE ? resolve(values.WORKSPACE) : join(home, 'workspace')
  if (/['\r\n]/.test(workspace)) throw Error('Choose a workspace without quotes or line breaks.')
  if (values.WORKSPACE && !statSync(workspace, { throwIfNoEntry: false })?.isDirectory())
    throw Error('Workspace does not exist.')
  const me = await verifyTelegram(account, request)
  mkdirSync(workspace, { recursive: true, mode: 0o700 })
  const contents = [
    'TELEGRAM_BOT_TOKEN=' + account.token,
    'TELEGRAM_OWNER_ID=' + account.owner,
    'TELEGRAM_BOT_ID=' + account.botId,
    "WORKSPACE='" + workspace + "'",
    'ACCESS=read-only',
    '',
  ].join('\n')
  const stage = mkdtempSync(join(home, '.config-'))
  try {
    const tmp = join(stage, 'settings')
    writeFileSync(tmp, contents, { mode: 0o600, flag: 'wx' })
    linkSync(tmp, file)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  console.log(
    'Verified @' +
      me.username +
      '. Send /start in private, then /login. Add another login with /addaccount work.',
  )
}

export async function promptSettings(railway = false) {
  if (!process.stdin.isTTY) throw Error('Run setup from an interactive terminal.')
  let muted = false
  const output = new Writable({
    write(data, _, done) {
      if (!muted) process.stdout.write(data)
      done()
    },
  })
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  const ask = (text) =>
    new Promise((resolve) => rl.question(text, (answer) => resolve(answer.trim())))
  try {
    console.log('Use a dedicated bot from @BotFather. Stop other pollers for that token first.')
    process.stdout.write('Bot token (hidden): ')
    muted = true
    const token = await ask('')
    muted = false
    console.log()
    const owner = await ask('Your numeric Telegram user ID: ')
    const workspace = railway
      ? ''
      : await ask('Existing project folder, full path (Enter for a new empty workspace): ')
    if (
      railway &&
      (await ask('Create a new billable Railway project and start this bot? Type deploy: ')) !==
        'deploy'
    )
      throw Error('Cancelled before creating any resources.')
    return { TELEGRAM_BOT_TOKEN: token, TELEGRAM_OWNER_ID: owner, WORKSPACE: workspace }
  } finally {
    rl.close()
  }
}

async function main() {
  const home = dataHome()
  if (process.argv[2] === '--check') return preflight(home)
  if (process.argv[2] !== '--setup') throw Error('Use --check or --setup.')
  if (existsSync(join(home, '.env'))) throw Error('Configuration already exists. No changes made.')
  await preflight(home)
  await configure(home, await promptSettings())
}

if (import.meta.main)
  main().catch((error) => {
    console.error(
      error.code === 'ENOENT'
        ? 'Missing dependency or directory. Check Git and Node.'
        : error.message,
    )
    process.exitCode = 1
  })
