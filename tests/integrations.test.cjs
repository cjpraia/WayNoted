const PRODUCT = require('../shared/product.json')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHmac } = require('node:crypto')
const { createMcpHandler } = require('../electron/mcp-server.cjs')
const { validWebhookURL, deliverWebhooks } = require('../electron/local-webhooks.cjs')

test('MCP handshake and tool calls stay on the authenticated local API', async () => {
  const calls = []
  const handler = createMcpHandler({ baseURL: 'http://127.0.0.1:32123', token: 'example-token', fetcher: async (url, init) => {
    calls.push({ url, init }); return { ok: true, headers: new Map([['etag', 'version-one']]), json: async () => ({ results: [] }) }
  } })
  assert.equal((await handler({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).error.code, -32002)
  assert.equal((await handler({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).result.protocolVersion, '2025-11-25')
  const list = await handler({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  assert.deepEqual(list.result.tools.map(tool => tool.name).sort(), ['add_task', 'append_canvas_mermaid', 'append_to_daily', 'append_to_page', 'canvas_apply', 'canvas_clear', 'canvas_delete', 'canvas_read', 'canvas_render', 'canvas_reorganize', 'canvas_set_title', 'create_page', 'get_blocks', 'get_daily_note', 'get_page', 'get_row_properties', 'list_tasks', 'list_types', 'replace_blocks', 'run_query', 'search_pages', 'update_page', 'update_row_properties'])
  const blocks = await handler({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_blocks', arguments: { pageId: '11111111-1111-4111-8111-111111111111' } } })
  assert.equal(JSON.parse(blocks.result.content[0].text).etag, 'version-one')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer example-token')
  assert.equal(calls[0].init.redirect, 'error')
  const pageId = '11111111-1111-4111-8111-111111111111', source = 'flowchart LR; A --> B'
  const diagram = await handler({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'append_canvas_mermaid', arguments: { pageId, source } } })
  assert.equal(diagram.result.isError, false)
  assert.equal(calls[1].url, `http://127.0.0.1:32123/v1/pages/${pageId}/canvas/mermaid`)
  assert.equal(calls[1].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[1].init.body), { source })
  assert.throws(() => createMcpHandler({ baseURL: 'https://example.com', token: 'example-token' }), /loopback/)
  assert.equal(await handler({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
})

test('MCP forwards every whiteboard tool contract and returns render images as MCP content', async () => {
  const calls = [], png = 'iVBORw0KGgo='
  const handler = createMcpHandler({ baseURL: 'http://127.0.0.1:32123', token: 'example-token', fetcher: async (url, init) => {
    calls.push({ url: new URL(url), init })
    const data = url.endsWith('/render') ? { mimeType: 'image/png', data: png, width: 123, height: 456 } : { ok: true }
    return { ok: true, headers: new Map([['etag', '"scene"']]), json: async () => data }
  } })
  await handler({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  let id = 1
  const pageId = '11111111-1111-4111-8111-111111111111', etag = '"original"'
  const base = `/v1/pages/${pageId}/canvas`
  const call = async (name, args) => (await handler({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })).result
  const read = await call('canvas_read', { pageId, etag, limit: 10, offset: 0 })
  assert.equal(JSON.parse(read.content[0].text).etag, '"scene"')
  assert.equal(calls[0].url.pathname, base)
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { limit: '10', offset: '0', etag })
  assert.equal(calls[0].init.method, 'GET')
  for (const [name, route, body] of [
    ['canvas_apply', 'apply', { etag, ops: [{ op: 'add_shape', ref: 'n', shape: 'rect', text: 'Início' }], place: { at: { x: 0, y: 20 } } }],
    ['canvas_clear', 'clear', { etag }],
    ['canvas_delete', 'delete', { etag, ids: ['a'] }],
    ['canvas_set_title', 'title', { etag, title: 'Fluxo' }],
    ['canvas_reorganize', 'reorganize', { etag, ids: ['a'], direction: 'RL' }],
    ['append_canvas_mermaid', 'mermaid', { source: 'flowchart LR; A --> B', place: 'replace', groupId: 'diagram' }],
    ['canvas_render', 'render', { region: 'fit', scale: 2 }],
  ]) {
    const response = await call(name, { pageId, ...body })
    assert.equal(response.isError, false)
    const { url, init } = calls.at(-1)
    assert.equal(url.pathname, `${base}/${route}`)
    assert.equal(init.method, 'POST')
    assert.deepEqual(JSON.parse(init.body), body)
    if (name === 'canvas_render') {
      assert.deepEqual(response.content[1], { type: 'image', data: png, mimeType: 'image/png' })
      assert.deepEqual(response.structuredContent, { mimeType: 'image/png', width: 123, height: 456, etag: '"scene"' })
    }
  }
  const whiteboard = { title: 'Fluxo', kind: 'whiteboard' }
  assert.equal((await call('create_page', whiteboard)).isError, false)
  assert.equal(calls.at(-1).url.pathname, '/v1/pages')
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), whiteboard)
})

test('MCP reports an unavailable app when the discovered local endpoint is offline', async () => {
  const handler = createMcpHandler({ baseURL: 'http://127.0.0.1:32123', token: 'example-token', locale: 'pt', fetcher: async () => { throw new TypeError('fetch failed') } })
  await handler({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  const { result } = await handler({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_pages', arguments: {} } })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /API local.*indisponível.*Abra o app/)
})

test('webhooks only deliver signed local events, retry failure and do not redeliver success', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-hook-test-"))
  const now = Date.now(), event = { id: 'event-1', at: now, action: 'page.updated', pageId: 'p', pageTitle: 'Example', author: 'You' }
  const storage = { directory, listActivity: async () => [event] }
  const settings = { webhooks: [{ id: 'h', url: 'http://127.0.0.1:32124/events', secret: 'local-secret', createdAt: now - 1, enabled: true }] }
  let fail = true, calls = 0
  const fetcher = async (url, init) => {
    calls++; assert.equal(url, settings.webhooks[0].url)
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers['X-Workspace-Signature'], 'sha256=' + createHmac('sha256', 'local-secret').update(init.body).digest('hex'))
    return { ok: !fail, status: fail ? 503 : 200 }
  }
  try {
    assert.equal((await deliverWebhooks(storage, settings, fetcher, now))[0].attempts, 1)
    assert.equal((await deliverWebhooks(storage, settings, fetcher, now + 1000)).length, 0)
    fail = false
    assert.ok((await deliverWebhooks(storage, settings, fetcher, now + 20000))[0].sentAt)
    assert.equal((await deliverWebhooks(storage, settings, fetcher, now + 30000)).length, 0)
    assert.equal(calls, 2)
    for (const url of ['https://example.com', 'http://localhost:3000/', 'http://127.0.0.1:3000@evil.test/']) assert.equal(validWebhookURL(url), false)
  } finally { await fs.rm(directory, { recursive: true, force: true }) }
})
