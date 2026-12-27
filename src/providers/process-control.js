import { spawn } from 'node:child_process'
import { join } from 'node:path'

// Every agent owns a process group. Kill descendants as well as its CLI wrapper.
export function terminate(child) {
  if (!child) return
  if (Number.isInteger(child.pid) && child.pid > 0) {
    if (process.platform === 'win32') {
      const killer = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      killer.on('error', () => child.kill('SIGKILL'))
      killer.unref()
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  } else child.kill('SIGKILL')
  child.stdin?.destroy()
  child.stdout?.destroy()
}
