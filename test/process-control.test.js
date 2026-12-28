import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { terminate } from '../src/providers/process-control.js'

test(
  'emergency termination kills a real worker and its stubborn descendant',
  { timeout: 10000 },
  async (t) => {
    const program = `const {spawn}=require('node:child_process');
    process.on('SIGTERM',()=>{});
    process.stdin.on('end',()=>process.exit(0)); process.stdin.resume();
    const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});
    console.log(child.pid); setInterval(()=>{},1000);`
    const child = spawn(process.execPath, ['-e', program], {
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
    let descendant
    t.after(() => {
      terminate(child)
      if (descendant)
        try {
          process.kill(descendant, 'SIGKILL')
        } catch {}
    })
    const [chunk] = await once(child.stdout, 'data')
    descendant = Number(chunk.toString().trim())
    assert.ok(descendant > 0)
    const closed = once(child, 'close')
    terminate(child)
    await closed
    async function alive() {
      try {
        process.kill(descendant, 0)
        if (process.platform === 'linux') {
          const stat = await readFile('/proc/' + descendant + '/stat', 'utf8')
          return !stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z')
        }
        return true
      } catch {
        return false
      }
    }
    for (let i = 0; i < 30 && (await alive()); i++) await sleep(50)
    assert.equal(await alive(), false)
  },
)
