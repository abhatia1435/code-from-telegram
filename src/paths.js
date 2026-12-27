import { resolve } from 'node:path'

// Stable package root for installed apps, source checkouts and container images.
export const appRoot = resolve(import.meta.dirname, '..')
