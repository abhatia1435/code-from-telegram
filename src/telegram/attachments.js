import { realpathSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { readdir, writeFile, unlink, rmdir, lstat, readFile, realpath } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'

export const maxBytes = 12 * 1024 * 1024
// Exports are deliberately limited to files placed directly in the owner's outbox.
export async function exportFile(outbox, name) {
  if (
    !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]{0,239}\.(pdf|docx|xlsx|pptx|zip|txt|csv|json|md|log|png|jpe?g|webp|js|ts|py|html|css|yaml|yml)$/iu.test(
      name,
    )
  ) {
    throw Error('Invalid export name')
  }
  const path = join(outbox, name)
  const info = await lstat(path)
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > maxBytes ||
    // Reject linked directories, then compare the native paths on both sides (Windows 8.3 aliases).
    realpathSync(outbox) !== resolve(outbox) ||
    dirname(await realpath(path)) !== (await realpath(outbox))
  ) {
    throw Error('Invalid export')
  }
  return new Blob([await readFile(path)])
}

// Only collect new files in this private turn's random folder. Agent replies never supply paths.
export function imageDelivery(workspace, outbox, sendImage) {
  const key = randomBytes(8).toString('hex')
  const folder = join(workspace, '.telegram-images-' + key)
  return {
    folder,
    async deliver(signal) {
      const info = await lstat(folder).catch(() => null)
      if (
        !info?.isDirectory() ||
        info.isSymbolicLink() ||
        (await realpath(folder)) !== join(await realpath(workspace), '.telegram-images-' + key)
      )
        return ''
      const names = (await readdir(folder)).filter((n) => /\.(png|jpe?g|webp)$/i.test(n)).sort()
      let missed = names.length
      const failed = []
      for (const [index, name] of names.slice(0, 4).entries()) {
        signal.throwIfAborted()
        const ext = name.split('.').pop().toLowerCase()
        const file = 'image-' + key + '-' + (index + 1) + '.' + ext
        let blob
        try {
          blob = await exportFile(folder, name)
          const bytes = Buffer.from(await blob.arrayBuffer())
          if (bytes.length > maxBytes || bytes.length < 16) continue
          const valid =
            ext === 'png'
              ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
              : ext === 'webp'
                ? bytes.toString('ascii', 0, 4) === 'RIFF' &&
                  bytes.toString('ascii', 8, 12) === 'WEBP'
                : bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
          if (!valid) continue
          await writeFile(join(outbox, file), bytes, { flag: 'wx', mode: 0o600 })
        } catch {
          continue
        }
        missed--
        await unlink(join(folder, name)).catch(() => {})
        signal.throwIfAborted()
        try {
          await sendImage(file, blob, name, signal)
        } catch {
          failed.push('Delivery unconfirmed. Use /download ' + file)
        }
      }
      await rmdir(folder).catch(() => {})
      if (missed)
        failed.push(
          'Some files were skipped. Send up to four PNG, JPEG or WebP images under 12 MiB each.',
        )
      return failed.join('\n')
    },
  }
}

export async function sendExport(token, owner, name, file, preview = false, request = fetch, signal) {
  signal?.throwIfAborted()
  const photo = preview && file.size <= 10_000_000 && !/\.webp$/i.test(name)
  const form = new FormData()
  form.set('chat_id', String(owner))
  if (photo)
    form.set(
      'photo',
      file.slice(0, file.size, /\.png$/i.test(name) ? 'image/png' : 'image/jpeg'),
      name,
    )
  else form.set('document', file, name)
  const response = await request(
    'https://api.telegram.org/bot' + token + (photo ? '/sendPhoto' : '/sendDocument'),
    {
      method: 'POST',
      body: form,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
    },
  )
  const data = await response.json()
  if (data.ok) {
    if (photo) return sendExport(token, owner, name, file, false, request, signal)
    return
  }
  if (photo && response.status === 400) return sendExport(token, owner, name, file, false, request, signal)
  throw Error('File delivery failed')
}

// Each task explicitly stages its own final exports. Never sweep a shared outbox.
export function fileDelivery(workspace, outbox, sendFile) {
  const key = randomBytes(8).toString('hex')
  const folder = join(workspace, '.telegram-files-' + key)
  return {
    folder,
    async deliver(signal) {
      const info = await lstat(folder).catch(() => null)
      if (!info?.isDirectory() || info.isSymbolicLink() ||
          await realpath(folder) !== join(await realpath(workspace), '.telegram-files-' + key)) return ''
      const names = (await readdir(folder)).sort()
      let skipped = Math.max(0, names.length - 4)
      const notices = []
      for (const [index, name] of names.slice(0, 4).entries()) {
        signal.throwIfAborted()
        let blob, saved
        try {
          blob = await exportFile(folder, name)
          saved = 'export-' + key + '-' + (index + 1) + '-' + name.slice(-120)
          await writeFile(join(outbox, saved), Buffer.from(await blob.arrayBuffer()), {flag:'wx', mode:0o600})
        } catch { skipped++; continue }
        signal.throwIfAborted()
        try {
          await sendFile(name, blob, signal)
          await unlink(join(folder, name))
        } catch { notices.push('Attachment delivery unconfirmed. Retry with /download ' + saved) }
      }
      await rmdir(folder).catch(() => {})
      if (skipped) notices.push('Some exports could not be attached. Use up to four supported files under 12 MiB each.')
      return notices.join('\n')
    },
  }
}
