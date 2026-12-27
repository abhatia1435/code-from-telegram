// Run manually from the intended desktop conversation only. Never invoked by Telegram.
import { rpc } from './src/providers/codex.js'
import { dataHome } from './src/runtime.js'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
const threadId = process.env.CODEX_THREAD_ID
if (!threadId) throw Error('Run inside the selected desktop conversation')
await rpc(process.cwd(), null, async (call) => {
  const { thread } = await call('thread/read', { threadId, includeTurns: true })
  if (thread.id !== threadId) throw Error('Unexpected thread')
  const history = []
  for (const item of thread.turns.flatMap((t) => t.items)) {
    if (item.type === 'userMessage') {
      const text = item.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n')
      if (text && !text.startsWith('<send_user_message')) history.push({ user: text })
    }
    if (item.type === 'agentMessage' && item.phase === 'final_answer')
      history.push({ assistant: item.text })
  }
  if (!history.length) throw Error('No messages')
  await writeFile(
    join(dataHome(), 'desktop.json'),
    JSON.stringify(history.slice(-20)),
    { mode: 0o600, flag: 'wx' },
  )
  console.log('Saved messages:', history.length)
})
