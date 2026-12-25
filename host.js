// Preload only for the installed Windows task. The source checkout keeps its old paths.
import { dirname, delimiter } from 'node:path'
process.env.CFT_HOME = dirname(import.meta.dirname)
process.env.PATH = dirname(process.execPath) + delimiter + process.env.PATH
process.chdir(import.meta.dirname)
