import fs from 'node:fs'
import path from 'node:path'

// Path questions more than one part of the plugin asks.

// The path with every link in its parent folders followed. The last part is left as it is, because
// deleting a link removes the link, unless a trailing slash or dot makes it the folder behind it.
export function physicalPath(absolute) {
  const separator = path.sep === '\\' ? /[\\/]/ : /\//
  const { root } = path.parse(absolute)
  const parts = absolute.slice(root.length).split(separator).filter(Boolean)
  const followLast = ['', '.', '..'].includes(absolute.split(separator).at(-1))
  let current = root
  for (const [i, part] of parts.entries()) {
    if (part === '.') continue
    if (part === '..') { current = path.dirname(current); continue }
    const next = path.join(current, part)
    if (i === parts.length - 1 && !followLast) return next
    try {
      current = fs.realpathSync(next)
    } catch (error) {
      if (error.code !== 'ENOENT') return null
      current = next
    }
  }
  return current
}

// The path with every link followed, or as given when it does not exist.
export function realPath(file) {
  try {
    return fs.realpathSync(file)
  } catch {
    return file
  }
}

// The nearest folder at or above `start` that holds `.git`, or null.
export function repositoryRoot(start) {
  if (typeof start !== 'string' || !start) return null
  let dir = path.resolve(start)
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
}
