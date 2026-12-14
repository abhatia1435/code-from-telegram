import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, dirname } from 'node:path'

export const maxBytes = 12 * 1024 * 1024
// Exports are deliberately limited to files placed directly in the owner's outbox.
export async function exportFile(outbox, name) {
  if (
    !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]{0,119}\.(pdf|docx|xlsx|zip|txt|csv|json|md|log|png|jpe?g|webp)$/iu.test(
      name,
    )
  ) {
    throw Error('Invalid export name')
  }
  if (!(await lstat(outbox)).isDirectory()) throw Error('Invalid outbox')
  // Windows can supply a short path for a parent of the outbox.
  const root = await realpath(outbox)
  const path = join(root, name)
  const info = await lstat(path)
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > maxBytes ||
    dirname(await realpath(path)) !== root
  ) {
    throw Error('Invalid export')
  }
  return new Blob([await readFile(path)])
}
