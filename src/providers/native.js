import { terminate } from './process-control.js'
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { providerOutput } from './provider-output.js'
import { InputError, ProviderError, failureKind, captureFailure } from '../app/errors.js'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const windows = process.platform === 'win32'
function locate(name, env, extra) {
  const override = env[name.toUpperCase() + '_BIN']
  const paths = override
    ? [override]
    : [
        ...(env.PATH || '')
          .split(delimiter)
          .filter(isAbsolute)
          .map((dir) => join(dir, name + (windows ? '.exe' : ''))),
        extra,
      ]
  return paths.find((path) => {
    if (!path || !isAbsolute(path) || (windows && !/\.(exe|[cm]?js)$/i.test(path))) return false
    try {
      return statSync(path, { throwIfNoEntry: false })?.isFile()
    } catch {
      return false
    }
  })
}
export function nativeTargets(env = process.env) {
  const npm = env.APPDATA && join(env.APPDATA, 'npm', 'node_modules')
  const claude = locate(
    'claude',
    env,
    npm && join(npm, '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
  )
  const agy = locate(
    'agy',
    env,
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
  )
  const gemini = locate(
    'gemini',
    env,
    npm && join(npm, '@google', 'gemini-cli', 'bundle', 'gemini.js'),
  )
  const backend = env.GEMINI_BACKEND || (env.GEMINI_BIN || gemini ? 'gemini' : 'agy')
  const targets = {}
  function add(key, bin, label, driver, defaults) {
    if (!bin) return
    const models = [
      ...new Set(
        (env[driver.toUpperCase() + '_MODELS'] || defaults)
          .split(',')
          .map((x) => x.trim())
          .filter((x) => /^[a-zA-Z0-9][\w.-]{0,36}$/.test(x)),
      ),
    ].slice(0, 12)
    if (models.length) targets[key] = { bin, label, driver, models }
  }
  add('claude', claude, 'Claude Code', 'claude', 'default,sonnet,opus,haiku')
  if (backend === 'agy') add('gemini', agy, 'Gemini · Antigravity', 'agy', 'default')
  if (backend === 'gemini') add('gemini', gemini, 'Gemini CLI', 'gemini', 'default')
  return targets
}
function environment(driver) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (
      /^(PATH|PATHEXT|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|TEMP|TMP|TMPDIR|LANG|LC_ALL|USER|USERNAME|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|SHELL|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_CACHE_HOME|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i.test(
        name,
      ) ||
      (driver === 'claude' &&
        /^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)$/.test(name)) ||
      (driver === 'gemini' &&
        /^(GEMINI_API_KEY|GEMINI_CLI_HOME|GOOGLE_(API_KEY|CLOUD_PROJECT|CLOUD_LOCATION|APPLICATION_CREDENTIALS|GENAI_USE_VERTEXAI))$/.test(
          name,
        ))
    )
      env[name] = value
  }
  return env
}

async function invoke(bin, args, cwd, env, input, signal, start) {
  signal.throwIfAborted()
  if (/\.[cm]?js$/i.test(bin)) {
    args.unshift(bin)
    bin = process.execPath
  }
  const child = start(bin, args, {
    cwd,
    env,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const diagnostic = captureFailure(child)
  let spawnCode
  const done = new Promise((resolve) => {
    child.once('error', error => { spawnCode = error.code; resolve(-1) })
    child.once('close', resolve)
  })
  const stop = () => {
    terminate(child)
  }
  signal.addEventListener('abort', stop, { once: true })
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  try {
    const chunks = []
    let size = 0
    for await (const chunk of child.stdout) {
      size += chunk.length
      if (size > 8388608) throw Error('Oversized CLI output')
      chunks.push(chunk)
    }
    const code = await done
    signal.throwIfAborted()
    return { raw: Buffer.concat(chunks).toString('utf8').trim(), code, diagnostic: spawnCode || diagnostic() }
  } finally {
    signal.removeEventListener('abort', stop)
    if (child.exitCode === null) stop()
  }
}
export async function nativeRun(
  provider,
  { id, model = 'default', workspace, signal, prompt, onEvent, review },
  config = nativeTargets()[provider],
  start = spawn,
) {
  const { driver = provider, bin, models } = config || {}
  if (!bin) throw new ProviderError(provider, 'installation')
  if (!models?.includes(model)) throw new ProviderError(provider, 'model')
  if (id && !uuid.test(id)) throw new InputError('Invalid thread. Use /fresh.')
  const args = []
  let dir,
    input = prompt
  try {
    signal.throwIfAborted()
    if (driver === 'claude') {
      args.push(
        '--print',
        '--output-format',
        'json',
        '--safe-mode',
        '--disable-slash-commands',
        '--strict-mcp-config',
        '--permission-mode',
        'dontAsk',
        '--permission-prompts',
        'none',
        '--tools',
        review ? '' : 'Read,Glob,Grep',
      )
    } else if (driver === 'agy') {
      const deny = [
        'command(*)',
        'write_file(*)',
        'read_url(*)',
        'execute_url(*)',
        'download_url(*)',
        'mcp(*)',
      ]
      if (review) deny.push('read_file(*)')
      args.push(
        '--no-server',
        '--disable-slash-commands',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--settings',
        JSON.stringify({ toolPermission: 'request-review', permissions: { deny } }),
      )
      input = JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
    } else {
      dir = await mkdtemp(join(tmpdir(), 'bridge-policy-'))
      const file = join(dir, 'inspection.toml')
      await writeFile(
        file,
        '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 998\n' +
          (review
            ? ''
            : '[[rule]]\ntoolName = ["read_file","list_directory","glob","grep_search"]\ndecision = "allow"\npriority = 999\n'),
      )
      args.push(
        '--admin-policy',
        file,
        '--extensions',
        'none',
        '--allowed-mcp-server-names',
        'none',
        '--approval-mode',
        'plan',
        '--output-format',
        'json',
        '-p',
        'Answer the request supplied on stdin.',
      )
    }
    if (id) args.push('--resume', id)
    if (model !== 'default') args.push('--model', model)
    const { raw, code, diagnostic } = await invoke(bin, args, workspace, environment(driver), input, signal, start)
    let result
    try { result =
      driver === 'agy'
        ? raw
            .split(/\r?\n/)
            .map((line) => JSON.parse(line))
            .findLast((x) => x.event === 'result')?.result
        : JSON.parse(raw)
    } catch { throw new ProviderError(provider, failureKind(diagnostic)) }
    if (code !== 0 || result?.error || result?.is_error || (driver === 'agy' && result?.status !== 'SUCCESS') ||
      (driver === 'claude' && result?.subtype && result.subtype !== 'success')) {
      const kind = failureKind(result?.error || (result?.is_error ? result?.result : undefined))
      throw new ProviderError(provider, kind !== 'unknown' ? kind : failureKind(diagnostic))
    }
    const thread = driver === 'agy' ? result?.conversation_id : result?.session_id
    const text = driver === 'claude' ? result?.result : result?.response
    if (
      !uuid.test(thread) ||
      result.error ||
      result.is_error ||
      typeof text !== 'string' ||
      !text.trim() ||
      (driver === 'agy' && result.status !== 'SUCCESS') ||
      (driver === 'claude' &&
        (result.type !== 'result' || (result.subtype && result.subtype !== 'success')))
    )
      throw Error()
    const output = providerOutput(onEvent, { id })
    output.thread(thread)
    output.message(text)
    if (driver === 'claude') output.usage(result.usage?.input_tokens + result.usage?.output_tokens)
    else if (driver === 'agy') output.usage(result.usage?.total_tokens)
    else
      for (const info of Object.values(result.stats?.models || {})) output.usage(info.tokens?.total)
    return output.result()
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ProviderError) throw error
    throw new ProviderError(provider, failureKind({ code: error.code }))
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
