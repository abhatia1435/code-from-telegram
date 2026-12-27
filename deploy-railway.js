import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { identity, verifyTelegram } from './runtime.js'
import { promptSettings } from './install.js'

// Never upload a working checkout. Only ship the runtime and build inputs.
const modules =
  'accounts agent permissions process-control usage attachments bridge checks codex commands errors groups index install native planning poll projects provider-output providers railway-start release runtime services sessions storage task-queue task-runner team telegram ui verification'
export function prepare(dir) {
  for (const name of [
    'package.json',
    'package-lock.json',
    'Dockerfile',
    '.dockerignore',
    'container.sh',
    'voice.py',
    'railway.json',
    ...modules.split(' ').map((m) => m + '.js'),
  ]) {
    copyFileSync(join(import.meta.dirname, name), join(dir, name))
  }
}

function railway(cwd, args, input) {
  const win = process.platform === 'win32'
  const exe = win
    ? process.env.PATH.split(delimiter)
        .filter(Boolean)
        .flatMap((d) => [
          join(d, 'railway.exe'),
          join(d, 'node_modules', '@railway', 'cli', 'bin', 'railway.exe'),
        ])
        .find(existsSync)
    : 'railway'
  if (!exe) throw Error('Install Railway CLI and run railway login.')
  const env = { ...process.env }
  for (const key of Object.keys(env))
    if (/^(TELEGRAM_|RAILWAY_(PROJECT|SERVICE|ENVIRONMENT|TOKEN))/i.test(key)) delete env[key]
  const result = spawnSync(exe, args, {
    cwd,
    env,
    input,
    stdio: input ? ['pipe', 'ignore', 'ignore'] : 'inherit',
  })
  if (result.status !== 0)
    throw Error(
      'Railway ' + args[0] + ' failed. Check CLI login and the Railway dashboard before retrying.',
    )
}

export function provision(account, run, name, { standby = false } = {}) {
  run(['init', '--name', name])
  console.log(
    'Created Railway project ' + name + '. If setup stops, check this project before retrying.',
  )
  run(['add', '--service', 'bot', '--json'])
  run(['service', 'link', 'bot'])
  run(['volume', 'add', '--mount-path', '/data', '--json'])
  for (const [key, value] of standby
    ? [['CFT_STANDBY', '1']]
    : [
        ['TELEGRAM_OWNER_ID', String(account.owner)],
        ['TELEGRAM_BOT_TOKEN', account.token],
      ]) {
    run(['variable', 'set', key, '--service', 'bot', '--stdin', '--skip-deploys'], value)
  }
  run(['up', '.', '--path-as-root', '--service', 'bot', '--detach'])
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'cft-railway-'))
  const run = (args, input) => railway(dir, args, input)
  try {
    prepare(dir)
    run(['--version'])
    if (process.argv[2] === '--check')
      return console.log('Railway package ready. No project created.')
    const standby = process.argv[2] === '--standby'
    if (process.argv.length > 2 && (!standby || process.argv.length > 3))
      throw Error('Use --check, --standby or no arguments.')
    run(['whoami'])
    const account = standby ? undefined : identity(await promptSettings(true))
    const me = standby ? undefined : await verifyTelegram(account)
    const name = 'code-from-telegram-' + randomUUID().slice(0, 8)
    let linked = false
    try {
      provision(
        account,
        (args, input) => {
          run(args, input)
          if (args[0] === 'init') linked = true
        },
        name,
        { standby },
      )
    } finally {
      if (linked) run(['unlink', '--yes'])
    }
    if (standby)
      return console.log(
        'Standby deployment submitted. Check for Standby ready in Railway logs. No Telegram credentials were sent.',
      )
    console.log(
      'Deployment submitted. Check the Railway logs for Polling @' +
        me.username +
        ', then send /login device in a private chat.',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
if (import.meta.main)
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
