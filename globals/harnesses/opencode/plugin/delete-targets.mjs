import fs from 'node:fs'
import path from 'node:path'

// What an `rm` or `git rm` sub-command deletes, read from its text. The plugin approves a delete
// only when every path is known to stay inside the repo or a temporary folder, so this reads the
// few forms it can place exactly and refuses the rest: a word the shell still has to expand
// ($HOME, $(...), {a,b}, ~user), an escape, or a redirect into a file could name any path.

const DISCARDED_OUTPUT = /^(?:[0-9&]?>{1,2}\/dev\/null|[0-9]?>&[0-9])$/

// The absolute paths the sub-command's arguments name, links in their parent folders followed:
// { targets }, or { unreadable: <the text that could not be placed> }.
export function deleteTargets(text, { cwd, home }) {
  const words = readWords(text)
  if (!words) return { unreadable: text }
  const args = words.slice(words[0].value === 'git' ? 2 : 1)
  const targets = []
  let optionsEnded = false
  for (const word of args) {
    if (!word.quoted && DISCARDED_OUTPUT.test(word.value)) continue
    if (!word.quoted && /[<>]/.test(word.value)) return { unreadable: word.value }
    if (!optionsEnded && word.value === '--') { optionsEnded = true; continue }
    if (!optionsEnded && word.value.startsWith('-')) continue
    const target = place(word, { cwd, home })
    if (!target) return { unreadable: word.value }
    targets.push(target)
  }
  return { targets }
}

// Splits into words, each { value, quoted, glob }: `quoted` when any part was in quotes, `glob` when
// an unquoted * ? or [ is left for the shell. Null when the text holds anything this cannot read.
function readWords(text) {
  const words = []
  let word = null
  const open = () => { word ??= { value: '', quoted: false, glob: false } }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === "'" || ch === '"') {
      const end = text.indexOf(ch, i + 1)
      if (end === -1) return null
      const inner = text.slice(i + 1, end)
      if (ch === '"' && /[$`\\]/.test(inner)) return null
      open()
      word.value += inner
      word.quoted = true
      i = end
    } else if (ch === ' ' || ch === '\t') {
      if (word) words.push(word)
      word = null
    } else if (/[$`\\{}()|;\n\r]/.test(ch)) {
      return null
    } else {
      open()
      if (/[*?[]/.test(ch)) word.glob = true
      word.value += ch
    }
  }
  if (word) words.push(word)
  return words.length ? words : null
}

function place(word, { cwd, home }) {
  let value = word.value
  // zsh replaces a leading `=name` with that program's path.
  if (!value || value.startsWith('=')) return null
  if (value.startsWith('~')) {
    // Quoted, `~` is a plain character; `~name` is another account's home.
    if (word.quoted || !/^~(?:\/|$)/.test(value)) return null
    value = `${home}${value.slice(1)}`
  }
  if (word.glob) {
    // A pattern is placed by the folder it sits in, so it may only be the last part: one further up
    // could match a link that leads out of the repo.
    const last = value.slice(value.lastIndexOf('/') + 1)
    if (/[*?[]/.test(value.slice(0, value.length - last.length)) || !last) return null
    // `.*` matches `..` in some shells.
    if (last.startsWith('.')) return null
  }
  // Joined as text, not normalized: a `..` after a link is applied to where the link leads.
  const absolute = value.startsWith('/') ? value : `${cwd}/${value}`
  return physicalPath(absolute)
}

// The path with every link in its parent folders followed. The last part is left as it is, because
// deleting a link removes the link, unless a trailing slash or dot makes it the folder behind it.
export function physicalPath(absolute) {
  const parts = absolute.split('/').filter(Boolean)
  const followLast = /(?:\/|\/\.|\/\.\.)$/.test(absolute)
  let current = '/'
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
