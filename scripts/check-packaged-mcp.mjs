import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export async function withPackagedMcp(cli, env, exercise) {
  const child = spawn(cli, ['mcp'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = createInterface({ input: child.stdout })
  const pending = new Map()
  let sequence = 0
  let stderr = ''
  let connectionError

  const fail = error => {
    connectionError = error
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error) }
    pending.clear()
  }
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000) })
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.on('close', code => fail(new Error(`Packaged MCP closed (code ${code})${stderr ? ': ' + stderr.trim() : ''}`)))
  lines.on('line', line => {
    try {
      const value = JSON.parse(line)
      const request = pending.get(value.id)
      if (!request) return
      clearTimeout(request.timer)
      pending.delete(value.id)
      if (value.error) request.reject(new Error(value.error.message))
      else request.resolve(value.result)
    } catch (error) { fail(error) }
  })

  const rpc = (method, params) => new Promise((resolve, reject) => {
    if (connectionError) { reject(connectionError); return }
    const id = ++sequence
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`Packaged MCP request timed out: ${method}`))
    }, 25000)
    pending.set(id, { resolve, reject, timer })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  try {
    await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Package check', version: '1' } })
    return await exercise(rpc)
  } finally {
    lines.close()
    child.stdin.end()
    if (child.exitCode === null) child.kill()
  }
}

export async function checkPackagedMcp({ cli, env, apiUrl, token, searchText }) {
  const response = await fetch(new URL('/v1/tools', apiUrl), {
    redirect: 'error', headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000),
  })
  assert.equal(response.status, 200, 'The packaged local API must expose its tool catalog')
  const api = await response.json()

  // Let the launcher discover the disposable profile's connection just as it does for users.
  const discoveryEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !/_(?:API_URL|API_TOKEN|DATA_DIR)$/i.test(name)))
  return withPackagedMcp(cli, discoveryEnv, async rpc => {
    const mcp = await rpc('tools/list', {})
    assert.ok(api.tools.some(tool => tool.name === 'canvas_apply'), 'The API must advertise whiteboard writes')
    assert.deepEqual(mcp.tools, api.tools, 'The bundled MCP tools and their schemas must match the running app')
    const search = await rpc('tools/call', { name: 'search_pages', arguments: { query: searchText } })
    assert.ok(!search.isError && JSON.stringify(search).includes(searchText), 'The bundled MCP must discover the running API and read persisted data')
    return mcp.tools.length
  })
}
