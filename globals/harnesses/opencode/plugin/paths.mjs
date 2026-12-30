import fs from 'node:fs'
import path from 'node:path'

// Path questions more than one part of the plugin asks.

// How many links to missing targets one path may lead through. No system this runs on follows more, so a
// write through a longer chain fails.
const LINK_LIMIT = 40

// The path with every link in its parent folders followed. The last part is left as it is, because
// deleting a link removes the link, unless a trailing slash or dot makes it the folder behind it.
// `links` is how many more links to missing targets may be followed.
export function physicalPath(absolute, links = { left: LINK_LIMIT }) {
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
      current = landingPath(next, links)
    }
  }
  return current
}

// The path the system reaches for `absolute`, also where nothing exists yet: each link is replaced by its
// own text, so a `..` in that text applies after the links before it. Node's `realpathSync` tidies the
// text first, and can name another file.
function systemPath(absolute) {
  const split = (text) => text.split(path.sep === '\\' ? /[\\/]/ : /\//)
  let current = path.parse(absolute).root
  let rest = split(absolute.slice(current.length))
  let left = LINK_LIMIT
  while (rest.length) {
    const [part, ...later] = rest
    rest = later
    if (part === '' || part === '.') continue
    if (part === '..') { current = path.dirname(current); continue }
    const next = path.join(current, part)
    const text = left > 0 ? linkText(next) : null
    if (text === null) { current = next; continue }
    left -= 1
    const { root } = path.parse(text)
    if (root) current = root
    rest = [...split(text.slice(root.length)), ...rest]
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

// Where a write to `file` lands. A link to a target that does not exist yet still leads there, though
// the system cannot resolve it.
function landingPath(file, links = { left: LINK_LIMIT }) {
  let dir = file
  const trailing = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(dir), ...trailing)
    } catch {
      const text = links.left > 0 ? linkText(dir) : null
      if (text !== null) {
        links.left -= 1
        const target = physicalPath(path.isAbsolute(text) ? text : `${realPath(path.dirname(dir))}/${text}`, links)
        if (target) return landingPath(path.join(target, ...trailing), links)
      }
      const up = path.dirname(dir)
      if (up === dir) return file
      trailing.unshift(path.basename(dir))
      dir = up
    }
  }
}

function linkText(file) {
  try {
    return fs.readlinkSync(file)
  } catch {
    return null
  }
}

// The nearest folder at or above `start` that holds `.git`, or null.
// A start longer than any real path is no folder, and each step up costs a lookup.
export function repositoryRoot(start) {
  if (typeof start !== 'string' || !start || start.length > 4096) return null
  let dir = path.resolve(start)
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

// A file resource as absolute paths: as written, and with its links followed, also where they lead to
// a file that does not exist yet. A tool can apply `..` before the system follows links, or leave it to
// the system, and the two can name different files, so both are here.
export function filePaths(resource, cwd) {
  const written = path.isAbsolute(resource) ? resource : `${cwd}/${resource}`
  const folder = physicalPath(written)
  const plain = path.resolve(cwd, resource)
  return [...new Set([plain, landingPath(plain), systemPath(written), ...(folder ? [folder, landingPath(folder)] : [])])]
}

// An OpenCode glob, where `*` spans folders and `?` is any one character, as a test in any letter
// case. It never backtracks: its time grows with the text times the glob's length, so a long path an
// agent writes costs no more than reading it.
export function globMatcher(glob) {
  const [first, ...rest] = glob.toLowerCase().split('*')
  const last = rest.length ? rest.pop() : null
  return (text) => {
    const s = text.toLowerCase()
    if (last === null) return s.length === first.length && segmentAt(s, first, 0)
    const end = s.length - last.length
    if (end < first.length || !segmentAt(s, first, 0) || !segmentAt(s, last, end)) return false
    let at = first.length
    for (const middle of rest) {
      const found = findSegment(s, middle, at, end)
      if (found === -1) return false
      at = found + middle.length
    }
    return true
  }
}

// Whether `segment` (where `?` is any character) is in `s` at `at`.
function segmentAt(s, segment, at) {
  for (let i = 0; i < segment.length; i += 1) {
    if (segment[i] !== '?' && segment[i] !== s[at + i]) return false
  }
  return true
}

// The first place at or after `from` where `segment` fits wholly before `end`, or -1. The leftmost
// fit leaves the most room for what follows, so a later segment never needs an earlier one moved.
function findSegment(s, segment, from, end) {
  if (!segment.includes('?')) {
    const found = s.indexOf(segment, from)
    return found !== -1 && found + segment.length <= end ? found : -1
  }
  for (let at = from; at + segment.length <= end; at += 1) {
    if (segmentAt(s, segment, at)) return at
  }
  return -1
}

// Whether deleting `target` would take the repo at `root` with it, or any of its Git data. Compared
// in any letter case, as macOS and Windows find files.
export function holdsRepository(target, root) {
  if (!root) return false
  const lower = (file) => path.resolve(file).toLowerCase()
  return [root, realPath(root)].some((dir) => {
    const holds = (folder) => {
      const inside = path.relative(lower(folder), lower(dir))
      return !inside.startsWith('..') && !path.isAbsolute(inside)
    }
    if (holds(target)) return true
    // A pattern in a folder above the repo can match the folder that leads to it.
    const folder = path.dirname(target)
    if (/[*?[]/.test(path.basename(target)) && holds(folder) && lower(folder) !== lower(dir)) return true
    const below = path.relative(lower(dir), lower(target)).split(path.sep)
    return below[0] !== '..' && below.includes('.git')
  })
}

// A location may hold `*` for one folder name, as the temporary locations do.
export function inLocation(location, target) {
  const want = path.resolve(location).split(path.sep)
  const have = path.resolve(target).split(path.sep)
  if (have.length < want.length) return false
  return want.every((part, i) => part === '*' ? have[i] !== '' : part === have[i])
}
