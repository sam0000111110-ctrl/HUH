// Mutation tests for check-split-shape.mjs. A guard earns its place by being wrong-proof in both
// directions: every way a nested type can be referenced without resolving has to fail, and the two
// ways it can look unreferenced while compiling has to pass. The cases below are the seven the
// merge queue found; each one names what it is proving.
//
// SPLIT_SHAPE_DIR points the check at a fixture tree, which is why the check reads that variable.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const GUARD = new URL('../check-split-shape.mjs', import.meta.url).pathname
const DIR = 'app/src/main/java/com/example/data/repository'

const CLASS = `package com.example.data.repository

class AyerRepository(val x: Int) {
    object Nested {
        class DeepType(val v: Int)
    }

    protected class Guarded

    fun interface Callback {
        fun call()
    }

    class Simple(val v: Int)

    fun f(): Int = x
}
`

function run(imports, body) {
  const root = mkdtempSync(join(tmpdir(), 'split-shape-'))
  const repo = join(root, DIR)
  mkdirSync(repo, { recursive: true })
  writeFileSync(join(repo, 'AyerRepository.kt'), CLASS)
  writeFileSync(
    join(repo, 'AyerRepositoryDomain.kt'),
    'package com.example.data.repository\n\n' + (imports ? imports + '\n\n' : '') + body + '\n'
  )
  try {
    execFileSync(process.execPath, [GUARD], { cwd: root, env: { ...process.env, SPLIT_SHAPE_DIR: DIR }, stdio: 'pipe' })
    return 0
  } catch (e) {
    return e.status ?? 1
  }
}

test('a type nested inside a nested object, used bare, fails', () => {
  assert.equal(run('', 'internal fun AyerRepository.useIt() = DeepType(1)'), 1)
})

test('an aliased import does not satisfy a bare use', () => {
  assert.equal(
    run('import com.example.data.repository.AyerRepository.Simple as S', 'internal fun AyerRepository.useIt() = Simple(1)'),
    1
  )
})

test('a commented-out import does not satisfy a bare use', () => {
  assert.equal(
    run('// import com.example.data.repository.AyerRepository.Simple', 'internal fun AyerRepository.useIt() = Simple(1)'),
    1
  )
})

test('a protected nested class is collected', () => {
  assert.equal(run('', 'internal fun AyerRepository.useIt() = Guarded()'), 1)
})

test('a fun interface is collected', () => {
  assert.equal(run('', 'internal fun AyerRepository.useIt(): Callback? = null'), 1)
})

test('a string literal naming the type is not a use', () => {
  assert.equal(run('', 'internal fun AyerRepository.useIt() = "Simple"'), 0)
})

test('a wildcard import satisfies a bare use', () => {
  assert.equal(
    run('import com.example.data.repository.AyerRepository.*', 'internal fun AyerRepository.useIt() = Simple(1)'),
    0
  )
})
