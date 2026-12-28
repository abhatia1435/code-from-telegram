import { spawn } from 'node:child_process'
import { join } from 'node:path'

const stopping = new WeakMap()
// Keep the parent's pipes alive until taskkill has captured its descendants on Windows.
export function terminate(child) {
  if (!child) return Promise.resolve()
  if (stopping.has(child)) return stopping.get(child)
  const destroy = () => {
    child.stdin?.destroy()
    child.stdout?.destroy()
  }
  const kill = () => {
    try { child.kill('SIGKILL') } catch { /* The process may have already exited. */ }
  }
  let done
  if (Number.isInteger(child.pid) && child.pid > 0 && process.platform === 'win32') {
    done = new Promise(resolve => {
      const killer = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        destroy()
        resolve()
      }
      const timer = setTimeout(() => { killer.kill(); kill(); finish() }, 5000)
      timer.unref?.()
      killer.once('error', () => { kill(); finish() })
      killer.once('close', code => { if (code !== 0) kill(); finish() })
    })
  } else {
    if (Number.isInteger(child.pid) && child.pid > 0) {
      try { process.kill(-child.pid, 'SIGKILL') } catch { kill() }
    } else kill()
    destroy()
    done = Promise.resolve()
  }
  stopping.set(child, done)
  return done
}
