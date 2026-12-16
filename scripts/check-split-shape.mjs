// The repository is split into a class and one file per domain, and the class keeps a one-expression
// forwarder for every method that moved. Four ways that shape can be wrong are invisible to the
// check that compares moved bodies before and after, because none of them is a changed line:
//
//   1. a method's body stays in the class and the implementation in the domain file is an empty
//      `= `, so the body was never removed and there is nothing to compare;
//   2. a forwarder is followed by the statement that used to be its body, left behind where the
//      body was cut off;
//   3. a member modifier that cannot appear on a top-level function travels with it - `open`,
//      `override`, `abstract` or `final`;
//   4. a name that is in scope inside the class body and not in a top-level extension is used
//      unqualified - a companion member, or a type nested in the class. One problem, two spellings:
//      both need the receiver or an import.
//
// All four were live on branches of this repository, and only the compiler caught three of them,
// which is why they are checked here.
//
// Comments and string literals are blanked before anything is matched, in both the use and the
// import direction, so a comment cannot satisfy a check and a log line cannot trip one.
//
// WHAT THIS CANNOT SEE, stated so nobody reads a pass as "the split is sound":
//   * a forwarder whose call wraps across two lines is not recognised as a forwarder at all;
//   * a trailing comment after the forwarder's call stops that line matching;
//   * an implementation renamed out of the `...Impl` convention is invisible to checks 1 and 2;
//   * the scan is `AyerRepository*` in one directory, so a domain file elsewhere is not read;
//   * it is a text check, not a type check. The Kotlin compiler remains the only gate that can say
//     the split is correct.
//   * a class declared inside a function body is collected as if it were a class member, so a
//     domain file that happens to name it would be asked for an import that cannot exist;
//   * a nested type named after a common implicitly-imported name - Result, Unit, Pair - would be
//     demanded as an import in every domain file that uses the standard type of the same name.
// The last two are accepted rather than fixed: both fail closed, rejecting valid code loudly
// instead of letting broken code through, and a check that stops the build on a mistake someone can
// see is better than one that waves a real defect past.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = process.env.SPLIT_SHAPE_DIR || 'app/src/main/java/com/example/data/repository'
const files = readdirSync(DIR)
  .filter((f) => f.startsWith('AyerRepository') && f.endsWith('.kt'))
  .sort()

const problems = []

// Blank out comment and string contents, keeping line structure so reported line numbers hold.
function strip(src) {
  let out = ''
  let i = 0
  const blank = (ch) => (ch === '\n' ? '\n' : ' ')
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') { out += ' '; i++ }
      continue
    }
    if (c === '/' && n === '*') {
      out += '  '
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { out += blank(src[i]); i++ }
      if (i < src.length) { out += '  '; i += 2 }
      continue
    }
    if (src.slice(i, i + 3) === '"""') {
      out += '   '
      i += 3
      while (i < src.length && src.slice(i, i + 3) !== '"""') { out += blank(src[i]); i++ }
      if (i < src.length) { out += '   '; i += 3 }
      continue
    }
    if (c === '"' || c === "'") {
      const quote = c
      out += ' '
      i++
      while (i < src.length && src[i] !== quote && src[i] !== '\n') {
        if (src[i] === '\\') { out += '  '; i += 2; continue }
        out += ' '
        i++
      }
      if (src[i] === quote) { out += ' '; i++ }
      continue
    }
    out += c
    i++
  }
  return out
}

const indentOf = (s) => s.length - s.replace(/^ +/, '').length
const isBlankOrComment = (line) => {
  const s = line.trim()
  return s === '' || s.startsWith('//') || s.startsWith('*') || s.startsWith('/*') || s.startsWith('*/')
}
const isDeclarationStart = (line) => {
  const s = line.trim()
  if (isBlankOrComment(line)) return true
  if (s.startsWith('}') || s.startsWith(')') || s.startsWith('@')) return true
  return /^(?:(?:public|internal|private|protected|override|open|abstract|final|sealed|data|enum|annotation|companion|suspend|inline|operator|const|lateinit|actual|expect)\s+)*(?:fun|val|var|class|object|interface|typealias|init)\b/.test(s)
}

// Every type declared anywhere inside the class body, found by brace depth rather than by indent, so
// a type nested inside a nested object or a companion is collected too.
function nestedTypesOf(classText) {
  const code = strip(classText)
  const found = new Set()
  let depth = 0
  for (const line of code.split('\n')) {
    const m = line.match(/\b(?:fun\s+)?(?:class|interface|object|typealias)\s+([A-Za-z_]\w*)/)
    if (m && depth >= 1 && !/\bcompanion\s+object\b/.test(line)) found.add(m[1])
    depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length
  }
  return [...found]
}

const classFile = files.find((f) => f === 'AyerRepository.kt')
const nested = classFile ? nestedTypesOf(readFileSync(join(DIR, classFile), 'utf8')) : []

for (const name of files) {
  const raw = readFileSync(join(DIR, name), 'utf8')
  const lines = raw.split('\n')

  // 4. a nested type of the class, used without an import that actually provides it
  if (name !== 'AyerRepository.kt') {
    const code = strip(raw)
    const wildcard = /^\s*import\s+com\.example\.data\.repository\.AyerRepository\.\*\s*$/m.test(code)
    for (const type of nested) {
      const use = new RegExp(`(?<![\\w.])${type}\\b`)
      if (!use.test(code)) continue
      if (wildcard) continue
      const direct = new RegExp(`^\\s*import\\s+com\\.example\\.data\\.repository\\.AyerRepository(?:\\.\\w+)*\\.${type}\\s*$`, 'm')
      if (direct.test(code)) continue
      const at = code.search(use)
      const line = code.slice(0, at).split('\n').length
      problems.push(`${name}:${line} '${type}' is nested in AyerRepository and used without an import`)
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    // 3. member modifiers do not all travel when a member becomes a top-level extension
    if (!isBlankOrComment(line) && indentOf(line) === 0) {
      const at = line.match(/\bfun\s/)
      if (at) {
        let prefix = line.slice(0, at.index)
        prefix = prefix.replace(/@[\w.]+(\s*\([^)]*\))?/g, ' ')
        const bad = prefix.match(/\b(open|override|abstract|final)\b/)
        if (bad) {
          problems.push(`${name}:${i + 1} '${bad[1]}' cannot appear on a top-level function: ${line.trim().slice(0, 90)}`)
        }
      }
    }

    // 1. an Impl declaration must have a body
    if (/fun (?:<[^>]+>\s*)?AyerRepository\.\w+Impl\(/.test(line)) {
      let j = i
      let depth = 0
      let seen = false
      while (j < lines.length && j < i + 80) {
        const code = strip(lines[j])
        depth += (code.match(/\(/g) || []).length - (code.match(/\)/g) || []).length
        if (code.includes('(')) seen = true
        if (seen && depth === 0 && (code.includes('{') || code.includes('='))) break
        j++
      }
      if (lines[j].trimEnd().endsWith('=')) {
        const next = j + 1 < lines.length ? lines[j + 1] : ''
        if (next.trim() === '' || indentOf(next) <= indentOf(line)) {
          problems.push(`${name}:${i + 1} Impl declaration with no body: ${lines[j].trim()}`)
        }
      }
    }

    // 2. a forwarder must not be followed by anything but a declaration
    if (/\)?\s*=\s*\w+Impl\([^)]*\)\s*$/.test(line)) {
      let k = i + 1
      while (k < lines.length && isBlankOrComment(lines[k])) k++
      const next = k < lines.length ? lines[k] : ''
      if (!isDeclarationStart(next)) {
        problems.push(`${name}:${i + 1} forwarder followed by a statement: ${next.trim()}`)
      }
    }
  }
}

if (problems.length > 0) {
  console.error(`repository split shape: ${problems.length} problem(s) in ${files.length} files`)
  for (const p of problems) console.error(`  ${p}`)
  process.exit(1)
}
console.log(
  `repository split shape: ${files.length} files - every Impl has a body, nothing follows a forwarder, ` +
    'no top-level extension carries a member-only modifier, and every nested type is imported where it is ' +
    `used (${nested.length} nested types tracked). Text check only: the compiler is the gate.`
)
