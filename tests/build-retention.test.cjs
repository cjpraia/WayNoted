const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { test } = require('node:test')
const macOS = { skip: process.platform !== 'darwin' }
const { acquire, begin, bundlePath, discard, install, latest, prune, retain } = require('../electron/build-retention.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'waynoted-retention-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

function build(source, test) {
  const bundle = bundlePath(source, test)
  fs.mkdirSync(bundle, { recursive: true })
  return bundle
}

test('retains one completed build across launch, update and test package outputs', macOS, t => {
  const root = fixture(t)
  const prod = build(root, false)
  const testBuild = build(root, true)
  const update = path.join(root, '.artifacts', 'update-old123')
  const source = path.join(update, 'source')
  const previous = build(source, false)
  for (const folder of ['dist', 'build/native', 'electron/gen']) fs.mkdirSync(path.join(source, folder), { recursive: true })
  const nextDirectory = path.join(root, '.artifacts', 'main-build-new123')
  const next = build(path.join(nextDirectory, 'source'), false)
  begin(nextDirectory)
  fs.writeFileSync(path.join(update, 'update.log'), 'log')
  fs.mkdirSync(path.join(update, 'profile'))
  const unrelated = build(path.join(root, '.artifacts', 'manual-build'), false)

  assert.ok(!latest(root, false, 'arm64').some(entry => entry.bundle === next))
  retain(root, next)

  for (const obsolete of [prod, testBuild, previous, ...['dist', 'build/native', 'electron/gen'].map(folder => path.join(source, folder))]) {
    assert.ok(!fs.existsSync(obsolete), obsolete)
  }
  for (const kept of [next, unrelated, path.join(update, 'update.log'), path.join(update, 'profile')]) {
    assert.ok(fs.existsSync(kept), kept)
  }
  assert.deepEqual(latest(root, false, 'arm64').map(entry => entry.bundle), [next])
  assert.deepEqual(latest(root, true, 'arm64'), [])
})

test('preserves the running bundle and an in-progress build while pruning', macOS, t => {
  const root = fixture(t)
  const running = build(root, false)
  const next = build(root, true)
  const pendingDirectory = path.join(root, '.artifacts', 'update-pend12')
  const pending = build(path.join(pendingDirectory, 'source'), false)
  begin(pendingDirectory)
  prune(root, next, [path.join(running, 'Contents', 'Frameworks', 'Electron Helper.app', 'Contents', 'MacOS', 'Electron Helper')])
  assert.ok(fs.existsSync(running))
  assert.ok(fs.existsSync(pending))

  discard(root, pending)
  prune(root, next, [])
  assert.ok(!fs.existsSync(running))
  assert.ok(!fs.existsSync(pending))
  assert.ok(fs.existsSync(next))
})

test('packaging preserves the previous bundle on failure and replaces it after success', macOS, t => {
  const root = fixture(t)
  const previous = build(root, false)
  const testBuild = build(root, true)
  const contents = path.join(previous, 'old')
  fs.writeFileSync(contents, '')
  const stage = path.join(root, 'staged.app')
  const backup = path.join(root, 'backup.app')

  assert.throws(() => install(root, stage, previous, backup), { code: 'ENOENT' })
  assert.ok(fs.existsSync(contents))
  assert.ok(fs.existsSync(testBuild))

  fs.mkdirSync(stage)
  install(root, stage, previous, backup)
  assert.ok(fs.existsSync(previous))
  assert.ok(!fs.existsSync(contents))
  assert.ok(!fs.existsSync(testBuild))
})

test('a detached handoff keeps its inherited lock after the parent closes its copy', macOS, async t => {
  const root = fixture(t)
  const lock = acquire(root)
  let child
  try {
    child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { detached: true, stdio: ['pipe', 'ignore', 'ignore', lock] })
  } finally { fs.closeSync(lock) }
  t.after(() => child.kill())
  await once(child, 'spawn')
  assert.throws(() => acquire(root), /Could not lock/)
  child.stdin.end()
  await once(child, 'exit')
  fs.closeSync(acquire(root))
})
