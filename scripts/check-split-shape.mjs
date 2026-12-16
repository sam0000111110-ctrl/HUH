// The repository is split into a class and one file per domain, and the class keeps a one-expression
// forwarder for every method that moved. Three ways that shape can be wrong are invisible to the
// check that compares moved bodies before and after, because none of them is a changed line:
//
//   1. a method's body stays in the class and the implementation in the domain file is an empty
//      `= `, so the body was never removed and there is nothing to compare;
//   2. a forwarder is followed by the statement that used to be its body, left behind where the
//      body was cut off;
//   3. a member modifier that cannot appear on a top-level function travels with it - `open`,
//      `override`, `abstract` or `final` - which no compiler flag in this job reaches.
//
// All three were live on branches of this repository. `open` on an extension function was caught by
// the compiler and by nothing else, which is why it is checked here now.
//
// WHAT THIS CANNOT SEE, stated so nobody reads a pass as "the split is sound":
//   * a forwarder whose call wraps across two lines is not recognised as a forwarder at all, so
//     checks 2 does not run on it;
//   * a trailing comment after the forwarder's call stops check 2 recognising the line;
//   * an implementation renamed out of the `...Impl` convention is invisible to checks 1 and 2;
//   * the scan is `AyerRepository*` in one directory, so a domain file elsewhere is not read;
//   * it is a text check, not a type check. The Kotlin compiler remains the only gate that can say
//     the split is correct, and it has now caught two things this check could not.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = 'app/src/main/java/com/example/data/repository'
const files = readdirSync(DIR)
  .filter((f) => f.startsWith('AyerRepository') && f.endsWith('.kt'))
  .sort()

const ILLEGAL_ON_TOP_LEVEL = /\b(open|override|abstract|final)\b/
const problems = []
const indentOf = (s) => s.length - s.replace(/^ +/, '').length
const isBlankOrComment = (line) => {
  const s = line.trim()
  return s === '' || s.startsWith('//') || s.startsWith('*') || s.startsWith('/*') || s.startsWith('*/')
}
const isDeclarationStart = (line) => {
  const s = line.trim()
  if (isBlankOrComment(line)) return true
  if (s.startsWith('}') || s.startsWith(')') || s.startsWith('@')) return true
  return /^(?:(?:public|internal|private|protected|override|open|abstract|final|sealed|data|enum|annotation|companion|suspend|inline|operator|const|lateinit)\s+)*(?:fun|val|var|class|object|interface|typealias|init)\b/.test(s)
}

for (const name of files) {
  const lines = readFileSync(join(DIR, name), 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    // 3. member modifiers do not all travel when a member becomes a top-level extension
    const decl = line.match(/^(\s*)((?:(?:public|internal|private|open|override|abstract|final|suspend|inline|operator)\s+)*)fun (?:<[^>]+>\s*)?AyerRepository\./)
    if (decl) {
      const modifiers = decl[2]
      const bad = modifiers.match(ILLEGAL_ON_TOP_LEVEL)
      if (bad) {
        problems.push(`${name}:${i + 1} '${bad[1]}' cannot appear on a top-level function: ${line.trim().slice(0, 90)}`)
      }
    }

    // 1. an Impl declaration must have a body
    if (/fun (?:<[^>]+>\s*)?AyerRepository\.\w+Impl\(/.test(line)) {
      let j = i
      let depth = 0
      let seen = false
      while (j < lines.length && j < i + 80) {
        const code = lines[j].split('"').filter((_, k) => k % 2 === 0).join('')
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

    // 2. a forwarder must not be followed by anything but a declaration; blank lines and comments
    // between the two are skipped rather than treated as the end of the question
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
    'and no top-level extension carries a member-only modifier. Text check only: the compiler is the gate.'
)
