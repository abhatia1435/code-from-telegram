import { dataHome } from './src/runtime.js'
import { preflight } from './install.js'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, isAbsolute } from 'node:path'
import { mkdir, realpath, lstat, mkdtemp, rename, rm } from 'node:fs/promises'
import { projects } from './src/projects/projects.js'

const git = promisify(execFile)
function gitSettings(extra = {}) {
  const { PATH, SystemRoot, TEMP, TMP } = process.env
  return {
    windowsHide: true,
    timeout: 180000,
    env: {
      PATH,
      SystemRoot,
      TEMP,
      TMP,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      ...extra,
    },
  }
}
async function checkout(url, dir, key) {
  const args = ['-c', 'credential.helper=', '-c', 'http.followRedirects=false']
  const auth = {}
  if (key) {
    auth.CFT_AUTH =
      'Authorization: Basic ' + Buffer.from('x-access-token:' + key).toString('base64')
    args.push('--config-env=http.https://github.com/.extraheader=CFT_AUTH')
  }
  await git('git', [...args, 'clone', '--quiet', '--', url, dir], gitSettings(auth))
}
async function mountRepos(env, home, key, clone) {
  if (!env.CFT_GITHUB_REPOS) return
  const repos = JSON.parse(env.CFT_GITHUB_REPOS)
  const existing = JSON.parse(env.PROJECTS || '{}')
  if (
    !repos ||
    Array.isArray(repos) ||
    typeof repos !== 'object' ||
    !existing ||
    Array.isArray(existing) ||
    typeof existing !== 'object'
  )
    throw Error('Invalid repositories')
  const base = env.WORKSPACE || join(home, 'workspace')
  if (!isAbsolute(base)) throw Error('Invalid workspace')
  await mkdir(base, { recursive: true, mode: 0o700 })
  const root = await realpath(base)
  for (const [name, repo] of Object.entries(repos)) {
    if (
      !/^[a-z][a-z0-9_-]{0,29}$/.test(name) ||
      typeof repo !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(repo) ||
      /\.git$/i.test(repo) ||
      Object.hasOwn(existing, name)
    )
      throw Error('Invalid repository')
    existing[name] = name
  }
  const config = JSON.stringify(existing)
  const catalog = projects(root, config)
  for (const [name, repo] of Object.entries(repos)) {
    const url = 'https://github.com/' + repo + '.git'
    const path = join(root, name)
    const present = await lstat(path).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!present) {
      const dir = await mkdtemp(join(root, '.checkout-'))
      try {
        await clone(url, dir, key)
        await rename(dir, path)
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 })
      }
    }
    if (
      (await lstat(path)).isSymbolicLink() ||
      catalog.directory(name) !== path ||
      !(await lstat(join(path, '.git'))).isDirectory()
    )
      throw Error('Expected a checkout')
    const run = async (args) =>
      (await git('git', ['-C', path, ...args], gitSettings())).stdout.trim()
    if ((await run(['config', '--local', '--get', 'remote.origin.url'])) !== url)
      throw Error('Unexpected origin')
    await run(['rev-parse', '--verify', 'HEAD'])
  }
  env.PROJECTS = config
  console.log('GitHub projects ready:', Object.keys(repos).length)
}

export async function boot(env, start, clone = checkout) {
  const key = env.CFT_GITHUB_TOKEN
  delete env.CFT_GITHUB_TOKEN
  const standby = env.CFT_STANDBY || '0'
  if (!['0', '1'].includes(standby)) throw Error('Use 0 or 1 for CFT_STANDBY.')
  const home = dataHome(env)
  await preflight(home)
  if (env.OPENCODE_MODEL) {
    await promisify(execFile)(env.OPENCODE_BIN || 'opencode', ['--version'], {
      ...gitSettings({ HOME: env.HOME }),
      timeout: 15000,
    })
    console.log('OpenCode CLI ready.')
  }
  await mountRepos(env, home, key, clone)
  if (standby === '1') return 'standby'
  await start()
  return 'serving'
}
if (import.meta.main)
  try {
    const mode = await boot(process.env, async () => {
      const { main } = await import('./index.js')
      await main()
    })
    if (mode === 'standby') {
      console.log('Standby ready. Telegram polling is disabled.')
      setInterval(() => {}, 3600000)
    }
  } catch {
    console.error(
      'Startup check failed. Check storage, repository configuration and host settings.',
    )
    process.exitCode = 1
  }
