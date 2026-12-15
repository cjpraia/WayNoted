const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { startLocalApi } = require('../electron/local-api.cjs')
const { createWorkspaceStorage } = require('../electron/workspace-storage.cjs')
const { createMcpHandler } = require('../electron/mcp-server.cjs')

const token = 'canvas-contract-test-token'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH1sAAAAASUVORK5CYII='

async function fixture(run, { rasterizeCanvas, access } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'waynoted-canvas-api-'))
  const storage = createWorkspaceStorage(directory)
  await storage.saveMeta({ pages: {}, settings: {} })
  const api = await startLocalApi({ storage, token, rasterizeCanvas, access })
  const call = async (route, json, method = json === undefined ? 'GET' : 'POST') => {
    const response = await fetch(api.url + route, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    })
    return { status: response.status, etag: response.headers.get('etag'), result: await response.json() }
  }
  try { await run({ storage, api, call }) } finally {
    await api.close()
    await fs.rm(directory, { recursive: true, force: true })
  }
}

async function createBoard(call) {
  const created = await call('/v1/pages', { title: 'Architecture', kind: 'whiteboard' })
  assert.equal(created.status, 201, created.result.error)
  assert.equal(created.result.canvas.version, 1)
  return '/v1/pages/' + created.result.id
}

test('whiteboard REST can create, batch, page, move, update, remove, title, reorganize, render and clear', async () => fixture(async ({ call }) => {
  const page = await createBoard(call)
  const root = page + '/canvas'
  const { etag } = await call(root)
  const ops = [
    { op: 'add_section', ref: 'area', title: 'Entradas', color: 'blue', contains: ['node', 'note', 'caption'] },
    { op: 'add_shape', ref: 'node', shape: 'rounded', text: 'Configuração', x: 0, y: 0, color: 'purple' },
    { op: 'add_note', ref: 'note', text: 'Observação', x: 300, y: 0 },
    { op: 'add_text', ref: 'caption', text: 'Estrutura', x: 0, y: 250 },
    { op: 'add_connector', ref: 'arrow', from: 'node', to: 'note', label: 'lê', color: 'green', route: 'elbow', arrow: 'both' },
  ]
  const write = await call(root + '/apply', { etag, ops, layout: 'none' })
  assert.equal(write.status, 200, write.result.error)
  const { refs, bounds } = write.result
  assert.ok(bounds.w > 300)
  assert.deepEqual(Object.keys(refs).sort(), ['area', 'arrow', 'caption', 'node', 'note'])
  const first = await call(root + '?limit=2')
  assert.equal(first.result.total, 5)
  assert.equal(first.result.nextOffset, 2)
  const last = await call(root + '?offset=2&limit=3&etag=' + encodeURIComponent(first.etag))
  assert.equal(last.result.nextOffset, null)
  const objects = [...first.result.objects, ...last.result.objects]
  const node = objects.find(object => object.id === refs.node)
  const edge = objects.find(object => object.id === refs.arrow)
  assert.equal(node.parentSection, refs.area)
  assert.equal(node.radius, 24)
  assert.equal(edge.from.id, refs.node)
  assert.equal(edge.to.id, refs.note)
  assert.equal(edge.route, 'orthogonal')
  assert.equal(edge.color, 'green')

  const edit = await call(root + '/apply', { etag: write.etag, ops: [
    { op: 'move', id: refs.node, dx: 20, dy: 25 },
    { op: 'update', id: refs.node, text: 'Ajustado', bold: true, textColor: 'red' },
  ] })
  assert.equal(edit.status, 200, edit.result.error)
  const edited = (await call(root)).result.objects.find(object => object.id === refs.node)
  assert.equal(edited.x, node.x + 20)
  assert.equal(edited.y, node.y + 25)
  assert.equal(edited.text, 'Ajustado')
  assert.equal(edited.bold, true)
  const preview = await call(root + '/render', { region: 'fit', scale: 1 })
  assert.equal(preview.status, 200, preview.result.error)
  assert.equal(preview.result.mimeType, 'image/png')
  assert.equal(preview.result.data, png)

  const deleted = await call(root + '/delete', { etag: edit.etag, ids: [refs.arrow] })
  assert.equal(deleted.result.deleted, 1)
  const arranged = await call(root + '/reorganize', { etag: deleted.etag, layout: 'grid' })
  assert.equal(arranged.status, 200, arranged.result.error)
  const rename = await call(root + '/title', { etag: arranged.etag, title: 'Diagrama de integração' })
  assert.equal(rename.result.title, 'Diagrama de integração')
  assert.equal((await call(page)).result.title, rename.result.title)
  assert.notEqual(rename.etag, arranged.etag)
  assert.equal((await call(page + '/append', { text: 'Invisível' })).result.code, 'CANVAS_TEXT_UNSUPPORTED')
  assert.equal((await call(page + '/blocks', [], 'PUT')).result.code, 'CANVAS_TEXT_UNSUPPORTED')
  const clear = await call(root + '/clear', { etag: rename.etag })
  assert.equal(clear.result.deleted, 4)
  assert.equal((await call(root)).result.total, 0)
}, { rasterizeCanvas: async ({ svg, width, height }) => {
  assert.match(svg, /Ajustado/)
  assert.match(svg, /Observação/)
  assert.ok(width > 300 && height > 100)
  return png
} }))

test('bad operations are atomic and concurrent writes conflict on the same ETag', async () => fixture(async ({ call }) => {
  const root = await createBoard(call) + '/canvas'
  const before = await call(root)
  const add = { op: 'add_shape', ref: 'one', text: 'Start', shape: 'rect' }
  const rejected = await call(root + '/apply', { etag: before.etag, ops: [add, { op: 'delete', id: 'missing' }] })
  assert.equal(rejected.status, 400)
  assert.equal((await call(root)).etag, before.etag)
  assert.equal((await call(root)).result.total, 0)
  const writes = await Promise.all([
    call(root + '/apply', { etag: before.etag, ops: [add] }),
    call(root + '/apply', { etag: before.etag, ops: [{ ...add, text: 'Other' }] }),
  ])
  assert.deepEqual(writes.map(write => write.status).sort(), [200, 409])
  assert.equal(writes.find(write => write.status === 409).result.code, 'CANVAS_CONFLICT')
  assert.equal((await call(root)).result.total, 1)
  assert.equal((await call(root + '?etag=' + encodeURIComponent(before.etag))).status, 409)
  assert.equal((await call(root + '/clear', {})).status, 428)
}))

test('scene guards report locked, non-board and full results', async () => fixture(async ({ call, storage }) => {
  const board = await createBoard(call), id = board.split('/').at(-1)
  const plain = await call('/v1/pages', { title: 'Regular note' })
  assert.equal((await call('/v1/pages/' + plain.result.id + '/canvas')).status, 400)
  let current = await call(board + '/canvas')
  const op = { op: 'add_note', ref: 'n', text: 'One more' }
  await storage.mutateMeta(meta => ({ ...meta, pages: { ...meta.pages, [id]: { ...meta.pages[id], locked: true } } }))
  assert.equal((await call(board + '/canvas/apply', { etag: current.etag, ops: [op] })).status, 423)
  await storage.mutateMeta(meta => ({ ...meta, pages: { ...meta.pages, [id]: { ...meta.pages[id], locked: false } } }))
  const objects = Array.from({ length: 5000 }, (_, i) => ({ id: randomUUID(), type: 'note', x: i, y: 0, w: 30, h: 30, text: 'note', color: 'yellow' }))
  await storage.saveDoc(id, [{ id: randomUUID(), type: 'canvas', props: { version: 1, objects }, children: [] }])
  current = await call(board + '/canvas')
  assert.equal(current.result.total, 5000)
  const full = await call(board + '/canvas/apply', { etag: current.etag, ops: [op] })
  assert.equal(full.status, 409)
  assert.equal(full.result.code, 'CANVAS_FULL')
  assert.equal((await call(board + '/canvas')).etag, current.etag)
}))

test('Mermaid imports subgraphs through MCP and can replace a prior batch at its bounds', async () => fixture(async ({ call, api }) => {
  const mcp = createMcpHandler({ baseURL: api.url, token })
  await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  const invoke = async (name, args) => (await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })).result
  const result = await invoke('create_page', { kind: 'whiteboard', title: 'Workflow' })
  assert.equal(result.isError, false)
  const { id: pageId } = JSON.parse(result.content[0].text)
  const toolCatalog = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  assert.deepEqual(toolCatalog.result.tools, (await call('/v1/tools')).result.tools)
  const source = 'flowchart LR\nsubgraph entrada["Entradas"]\nA["Versão atual"] --> B["Aprovação"]\nend\nclassDef accent fill:#00aa00,stroke:#008800\nclass B accent'
  const draw = await invoke('append_canvas_mermaid', { pageId, source, place: { at: { x: 200, y: 400 } }, groupId: 'diagram' })
  assert.equal(draw.isError, false, draw.content[0].text)
  const imported = JSON.parse(draw.content[0].text)
  assert.ok(imported.refs.entrada && imported.refs.A && imported.refs.B)
  assert.deepEqual([imported.bounds.x, imported.bounds.y], [200, 400])
  const replacement = await invoke('append_canvas_mermaid', { pageId, etag: imported.etag, source: 'graph TB; C[Substituto]', place: 'replace', groupId: 'diagram' })
  assert.equal(replacement.isError, false, replacement.content[0].text)
  const scene = JSON.parse((await invoke('canvas_read', { pageId })).content[0].text)
  assert.deepEqual(scene.objects.map(object => object.text), ['Substituto'])
  assert.equal(scene.objects[0].x, 200)
  assert.equal(scene.objects[0].y, 400)
}))
