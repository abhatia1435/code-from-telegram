import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appRoot } from './paths.js'

// Shared allowlist: installers never copy project data, credentials or tests.
export const runtimeFiles = [
  "package.json",
  "package-lock.json",
  "index.js",
  "install.js",
  "host.js",
  "railway-start.js",
  "snapshot.js",
  "deploy-railway.js",
  "voice.py",
  "src/paths.js",
  "src/distribution.js",
  "src/runtime.js",
  "src/app/bridge.js",
  "src/app/delivery.js",
  "src/app/task-queue.js",
  "src/app/task-runner.js",
  "src/app/planning.js",
  "src/app/permissions.js",
  "src/app/errors.js",
  "src/providers/agent.js",
  "src/providers/codex-usage.js",
  "src/providers/codex.js",
  "src/providers/native.js",
  "src/providers/providers.js",
  "src/providers/provider-output.js",
  "src/providers/process-control.js",
  "src/accounts/accounts.js",
  "src/accounts/services.js",
  "src/accounts/usage.js",
  "src/projects/projects.js",
  "src/projects/team.js",
  "src/projects/checks.js",
  "src/projects/verification.js",
  "src/projects/release.js",
  "src/storage/storage.js",
  "src/storage/sessions.js",
  "src/telegram/telegram.js",
  "src/telegram/ui.js",
  "src/telegram/commands.js",
  "src/telegram/groups.js",
  "src/telegram/topics.js",
  "src/telegram/poll.js",
  "src/telegram/attachments.js"
]

export function copyRuntime(destination, deployment = false) {
  if (!destination) throw Error('Expected a destination directory')
  const files = deployment
    ? [...runtimeFiles, 'Dockerfile', '.dockerignore', 'container.sh', 'railway.json']
    : runtimeFiles
  for (const name of files) {
    const target = join(destination, name)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(join(appRoot, name), target)
  }
}

if (import.meta.main) copyRuntime(process.argv[2])
