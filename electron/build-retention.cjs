const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const product = require('../shared/product.json')

const appName = product.executable + '.app'
const lockTool = '/usr/bin/lockf'
const managedRun = /^(?:update|main-build)-[a-zA-Z0-9]{6}$/
const bundlePath = (source, test, arch = 'arm64') => path.join(source, test ? 'release-test' : 'release', `Desktop-darwin-${arch}`, appName)

function isDirectory(directory) {
  return fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() && fs.realpathSync(directory) === directory
}

function acquire(root) {
  const artifacts = path.join(root, '.artifacts')
  fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 })
  if (!isDirectory(artifacts)) throw new Error('Invalid build output directory.')
  const lock = path.join(artifacts, 'mac-build.lock')
  const stat = fs.lstatSync(lock, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) throw new Error('Invalid build lock.')
  const fd = fs.openSync(lock, fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600)
  try {
    execFileSync(lockTool, ['-t', '0', '3'], { stdio: ['ignore', 'inherit', 'inherit', fd] })
    return fd
  } catch (error) {
    fs.closeSync(fd)
    throw new Error('Não foi possível bloquear a pasta de builds. Confira se há outra compilação ou inicialização em andamento. / Could not lock the build outputs. Check for another build or launch.', { cause: error })
  }
}

function begin(directory) {
  fs.writeFileSync(path.join(directory, 'build-owner'), String(process.pid), { flag: 'wx', mode: 0o600 })
}

function activeBuilder(owner) {
  const pid = Number(fs.readFileSync(owner, 'utf8'))
  if (!Number.isSafeInteger(pid) || pid < 2) return true
  try { process.kill(pid, 0); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error }
}

function inventory(root) {
  const artifacts = path.join(root, '.artifacts')
  const sources = [{ source: root, checkout: root }]
  if (isDirectory(artifacts)) {
    for (const entry of fs.readdirSync(artifacts, { withFileTypes: true })) {
      if (!entry.isDirectory() || !managedRun.test(entry.name)) continue
      const directory = path.join(artifacts, entry.name)
      const source = path.join(directory, 'source')
      sources.push({ source, directory, checkout: entry.name.startsWith('main-build-') ? source : root })
    }
  }
  const builds = []
  for (const { source, directory, checkout } of sources) {
    const owner = directory && path.join(directory, 'build-owner')
    const pending = owner && fs.lstatSync(owner, { throwIfNoEntry: false })?.isFile()
    for (const test of [false, true]) {
      for (const arch of ['arm64', 'x64']) {
        const bundle = bundlePath(source, test, arch)
        if (!isDirectory(bundle)) continue
        const stamp = directory && fs.lstatSync(path.join(directory, 'retained'), { throwIfNoEntry: false })
        builds.push({ bundle, checkout, directory, source, owner, pending, test, arch, time: stamp?.mtimeMs ?? fs.statSync(bundle).mtimeMs })
      }
    }
  }
  return builds
}

function runningCommands() {
  return execFileSync('/bin/ps', ['-axww', '-o', 'command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n')
}

function inUse(bundle, commands) {
  return commands.some(command => command.includes(bundle + path.sep))
}

function remove(build) {
  fs.rmSync(build.bundle, { recursive: true })
  if (!build.directory || !path.basename(build.directory).startsWith('update-')) return
  // A local snapshot keeps its logs beside the source. Drop generated files inside
  // the snapshot while leaving receipts and any other data in the run directory.
  for (const relative of ['dist', 'build/native', 'electron/gen']) {
    const generated = path.join(build.source, relative)
    if (isDirectory(generated)) fs.rmSync(generated, { recursive: true })
  }
}

function prune(root, keep, commands = runningCommands()) {
  for (const build of inventory(root)) {
    if (build.bundle === keep || (build.pending && activeBuilder(build.owner)) || inUse(build.bundle, commands)) continue
    remove(build)
  }
}

function discard(root, bundle) {
  const build = inventory(root).find(entry => entry.bundle === bundle)
  if (build?.pending && !inUse(bundle, runningCommands())) remove(build)
}

function retain(root, bundle) {
  const selected = inventory(root).find(build => build.bundle === bundle)
  if (!selected) throw new Error('Cannot retain a bundle outside the build outputs.')
  if (selected.directory) {
    fs.writeFileSync(path.join(selected.directory, 'retained'), '', { mode: 0o600 })
    if (selected.pending) fs.unlinkSync(selected.owner)
  }
  prune(root, bundle)
}

function assertReplaceable(root, exempt, commands = runningCommands()) {
  if (inventory(root).some(build => build.bundle !== exempt && inUse(build.bundle, commands))) {
    throw new Error('Feche o WayNoted antes de substituir o build. / Quit WayNoted before replacing the build.')
  }
}

function install(root, staged, target, discard) {
  assertReplaceable(root)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (!isDirectory(path.dirname(target))) throw new Error('Invalid package output directory.')
  const previous = fs.lstatSync(target, { throwIfNoEntry: false })
  if (previous) {
    if (!isDirectory(target)) throw new Error('Invalid package output bundle.')
    fs.renameSync(target, discard)
  }
  try { fs.renameSync(staged, target) }
  catch (error) {
    if (previous) fs.renameSync(discard, target)
    throw error
  }
  retain(root, target)
}

function latest(root, test, arch) {
  const builds = inventory(root).filter(build => !build.pending).sort((a, b) => b.time - a.time)
  if (builds[0]?.test !== test || builds[0]?.arch !== arch) return []
  return builds.filter(build => build.test === test && build.arch === arch)
}

module.exports = { acquire, assertReplaceable, begin, bundlePath, discard, install, latest, prune, retain }
if (require.main === module) {
  const [root, bundle, command] = process.argv.slice(2)
  if (command === 'discard') discard(root, bundle)
  else {
    const lock = acquire(root)
    try { retain(root, bundle) } finally { fs.closeSync(lock) }
  }
}
