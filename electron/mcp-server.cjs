#!/usr/bin/env node
const PRODUCT = require('../shared/product.json')
const readline = require('node:readline')
const properties = { pageId: { type: 'string', description: 'Local page UUID' } }
const tool = (name, description, extra, required, readOnly = true) => ({ name, description, inputSchema: { type: 'object', properties: extra, required, additionalProperties: false }, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false } })
const ids = { type: 'array', items: { type: 'string' } }
const etag = { type: 'string', description: 'Scene ETag from canvas_read, including its quotes' }
const position = { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'], additionalProperties: false }
const region = { ...position, properties: { ...position.properties, w: { type: 'number', minimum: 1 }, h: { type: 'number', minimum: 1 } }, required: ['x', 'y', 'w', 'h'] }
const layout = { type: 'string', enum: ['layered', 'grid', 'none'] }
const direction = { type: 'string', enum: ['TB', 'TD', 'BT', 'LR', 'RL'] }
const placement = {
  place: { oneOf: [{ type: 'string', enum: ['below', 'right', 'replace'] }, { type: 'object', properties: { at: position }, required: ['at'], additionalProperties: false }, position] },
  groupId: { type: 'string', description: 'Identifies this batch and is required to replace a prior batch' },
}
const addOperations = ['add_shape', 'add_note', 'add_text', 'add_section', 'add_connector']
const canvasOperation = {
  type: 'object',
  properties: {
    op: { type: 'string', enum: [...addOperations, 'update', 'move', 'delete'] },
    ref: { type: 'string', description: 'Unique local name assigned to this new object' },
    id: { type: 'string', description: 'Object ID (or ref to an earlier operation)' },
    from: { type: 'string', description: 'Source object ID or ref' },
    to: { type: 'string', description: 'Destination object ID or ref' },
    section: { type: 'string' },
    contains: ids,
    shape: { type: 'string', enum: ['rect', 'rounded', 'ellipse', 'diamond'] },
    route: { type: 'string', enum: ['straight', 'elbow', 'curve'] },
    arrow: { type: 'string', enum: ['end', 'both', 'none'] },
    style: { type: 'string', enum: ['solid', 'dashed', 'dotted', 'bold'] },
    text: { type: 'string' },
    title: { type: 'string' },
    label: { type: 'string' },
    color: { type: 'string' },
    fill: { type: 'string' },
    textColor: { type: 'string' },
    fontSize: { type: 'number', minimum: 6, maximum: 400 },
    bold: { type: 'boolean' },
    x: { type: 'number' },
    y: { type: 'number' },
    w: { type: 'number' },
    h: { type: 'number' },
    dx: { type: 'number' },
    dy: { type: 'number' },
  },
  required: ['op'],
  if: { properties: { op: { enum: addOperations } } },
  then: { required: ['ref'] },
  else: { required: ['id'] },
}
const canvasWrites = {
  canvas_apply: 'apply',
  canvas_clear: 'clear',
  canvas_delete: 'delete',
  canvas_set_title: 'title',
  canvas_reorganize: 'reorganize',
  append_canvas_mermaid: 'mermaid',
}
const TOOLS = [
  tool('search_pages', `Search pages in this local ${PRODUCT.name} workspace.`, { query: { type: 'string' } }, []),
  tool('get_page', 'Read local page metadata.', properties, ['pageId']),
  tool('get_blocks', 'Read page blocks and their ETag. Use canvas_read for editable whiteboard objects.', properties, ['pageId']),
  tool('get_row_properties', 'Read a database row schema, values and ETag before editing table properties.', { rowId: { type: 'string', description: 'Database row page UUID' } }, ['rowId']),
  tool('update_row_properties', 'Update editable database row properties. Call get_row_properties first and pass its ETag; select/status values may use option names or IDs.', { rowId: { type: 'string', description: 'Database row page UUID' }, etag: { type: 'string' }, properties: { type: 'object', description: 'Property ID to value map' } }, ['rowId', 'etag', 'properties'], false),
  tool('create_page', 'Create a local page, or set kind to whiteboard to create an empty whiteboard. Needs user approval unless this client is automatic.', { title: { type: 'string' }, parentId: { type: 'string' }, text: { type: 'string' }, kind: { type: 'string', enum: ['page', 'whiteboard'] } }, ['title'], false),
  tool('update_page', 'Rename, favorite or move a live page into trash. Restore trashed pages in the desktop app.', { ...properties, title: { type: 'string' }, favorite: { type: 'boolean' }, trashed: { type: 'boolean' } }, ['pageId'], false),
  tool('list_tasks', 'List tasks (checklist items and dated database rows). bucket: today, overdue, upcoming, undated or all.', { bucket: { type: 'string', enum: ['today', 'overdue', 'upcoming', 'undated', 'all'] }, limit: { type: 'number' } }, []),
  tool('add_task', 'Add a task. Without pageId it goes to the daily note of "due" (default: today), creating the note if needed. Needs the user approval unless this client is automatic.', { title: { type: 'string' }, due: { type: 'string', description: 'YYYY-MM-DD' }, pageId: { type: 'string', description: 'Append to this page instead of the daily note' } }, ['title'], false),
  tool('get_daily_note', 'Read the daily note of a date (YYYY-MM-DD or "today"). Returns exists:false when there is none.', { date: { type: 'string' } }, []),
  tool('append_to_daily', 'Append text to the daily note of a date (default today), creating it from the template if needed. Lines like "[ ] task", "- item", "# heading" become blocks.', { date: { type: 'string' }, text: { type: 'string' } }, ['text'], false),
  tool('canvas_read', 'Read a page of whiteboard objects and the scene ETag. Carry that ETag into subsequent pages and writes.', { ...properties, etag, offset: { type: 'integer', minimum: 0, maximum: 5000 }, limit: { type: 'integer', minimum: 1, maximum: 200 } }, ['pageId']),
  tool('canvas_apply', 'Apply one atomic whiteboard batch. Use local refs to link connectors and section members. One approval covers the entire batch.', {
    ...properties, etag, ...placement, layout, direction, ops: { type: 'array', minItems: 1, items: canvasOperation },
  }, ['pageId', 'etag', 'ops'], false),
  tool('canvas_clear', 'Remove every object from the whiteboard at the supplied ETag. This action requires explicit approval.', { ...properties, etag }, ['pageId', 'etag'], false),
  tool('canvas_delete', 'Remove the listed whiteboard objects in one atomic write.', { ...properties, etag, ids }, ['pageId', 'etag', 'ids'], false),
  tool('canvas_set_title', 'Set the title displayed in the whiteboard header.', { ...properties, etag, title: { type: 'string', maxLength: 300 } }, ['pageId', 'title'], false),
  tool('canvas_reorganize', 'Reapply layout to the whole whiteboard or to the listed objects.', { ...properties, etag, ids, layout, direction }, ['pageId', 'etag'], false),
  tool('canvas_render', 'Render the whole whiteboard or a specified region as PNG.', { ...properties, region: { oneOf: [{ type: 'string', const: 'fit' }, region] }, scale: { type: 'number', minimum: 0.05, maximum: 4 } }, ['pageId']),
  tool('append_canvas_mermaid', 'Append a Mermaid flowchart, including supported styles and subgraphs, as editable whiteboard objects. Returns the Mermaid ID map and bounds.', { ...properties, etag, ...placement, layout, coordinates: { type: 'object', additionalProperties: position }, source: { type: 'string', maxLength: 30000, description: 'Mermaid flowchart source' } }, ['pageId', 'source'], false),
  tool('append_to_page', 'Append text to the end of a page without replacing its content (no ETag needed). Lines like "[ ] task", "- item", "# heading" become blocks.', { ...properties, text: { type: 'string' } }, ['pageId', 'text'], false),
  tool('run_query', `Run a live query written in the ${PRODUCT.name} query text language (pt-BR or en-US), e.g. \`lista de tarefas onde vencimento < hoje\` or \`table from all pages where edited >= last 7 days\`.`, { text: { type: 'string' }, limit: { type: 'number' } }, ['text']),
  tool('list_types', 'List the object types (supertags) of this workspace with their fields.', {}, []),
  tool('replace_blocks', 'Replace text page blocks using the ETag from get_blocks. Use canvas_apply to edit a whiteboard.', { ...properties, etag: { type: 'string' }, blocks: { type: 'array', items: { type: 'object' } } }, ['pageId', 'etag', 'blocks'], false),
]
function createMcpHandler({ baseURL, token, fetcher = fetch, locale = 'en' }) {
  const url = new URL(baseURL)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !token) throw new Error(`Set WORKSPACE_API_URL to the loopback URL shown in ${PRODUCT.name} and WORKSPACE_API_TOKEN to its token.`)
  let initialized = false
  const requests = new Map()
  return async message => {
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid request' } }
    if (message.method === 'notifications/cancelled') { requests.get(message.params?.requestId)?.abort(); return null }
    if (message.id === undefined) return null
    const reply = result => ({ jsonrpc: '2.0', id: message.id, result })
    const error = (code, text) => ({ jsonrpc: '2.0', id: message.id, error: { code, message: text } })
    if (message.method === 'initialize') { initialized = true; return reply({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: "workspace-local", version: '1.1.0' } }) }
    if (message.method === 'ping') return reply({})
    if (!initialized) return error(-32002, 'Initialize the connection first')
    if (message.method === 'tools/list') return reply({ tools: TOOLS })
    if (message.method !== 'tools/call') return error(-32601, 'Method not found')
    const name = message.params?.name, args = message.params?.arguments ?? {}, definition = TOOLS.find(item => item.name === name)
    if (!definition) return error(-32602, 'Unknown tool')
    if (!args || typeof args !== 'object' || Array.isArray(args) || definition.inputSchema.required.some(key => args[key] === undefined)) return error(-32602, 'Missing tool arguments')
    if (args.pageId !== undefined && !/^[a-f0-9-]{36}$/i.test(args.pageId)) return error(-32602, 'Invalid page ID')
    if (args.rowId !== undefined && !/^[a-f0-9-]{36}$/i.test(args.rowId)) return error(-32602, 'Invalid row ID')
    if (name === 'update_row_properties' && (!args.properties || typeof args.properties !== 'object' || Array.isArray(args.properties) || !Object.keys(args.properties).length)) return error(-32602, 'Properties must be a non-empty object')
    let endpoint = '/v1/pages', method = 'GET', body, headers = {}
    if (name === 'search_pages') endpoint = '/v1/search?q=' + encodeURIComponent(args.query ?? '')
    if (name === 'get_page' || name === 'update_page') endpoint += '/' + args.pageId
    if (name === 'get_blocks' || name === 'replace_blocks') endpoint += '/' + args.pageId + '/blocks'
    if (name === 'get_row_properties' || name === 'update_row_properties') endpoint += '/' + args.rowId + '/properties'
    if (name === 'create_page') { method = 'POST'; body = { title: args.title, parentId: args.parentId, text: args.text, kind: args.kind } }
    if (name === 'list_tasks') endpoint = '/v1/tasks?bucket=' + encodeURIComponent(args.bucket ?? 'all') + (args.limit ? '&limit=' + encodeURIComponent(args.limit) : '')
    if (name === 'add_task') { endpoint = '/v1/tasks'; method = 'POST'; body = { title: args.title, ...(args.due ? { due: args.due } : {}), ...(args.pageId ? { pageId: args.pageId } : {}) } }
    if (name === 'get_daily_note') endpoint = '/v1/daily/' + encodeURIComponent(args.date ?? 'today')
    if (name === 'append_to_daily') { endpoint = '/v1/daily/' + encodeURIComponent(args.date ?? 'today') + '/append'; method = 'POST'; body = { text: args.text } }
    if (name === 'canvas_read') {
      const params = new URLSearchParams()
      for (const key of ['limit', 'offset', 'etag']) if (args[key] !== undefined) params.set(key, args[key])
      endpoint += '/' + args.pageId + '/canvas' + (params.size ? '?' + params : '')
    }
    if (name === 'canvas_render' || Object.hasOwn(canvasWrites, name)) {
      const { pageId, ...input } = args
      const action = name === 'canvas_render' ? 'render' : canvasWrites[name]
      endpoint += '/' + pageId + '/canvas/' + action
      method = 'POST'
      body = input
    }
    if (name === 'append_to_page') { endpoint += '/' + args.pageId + '/append'; method = 'POST'; body = { text: args.text } }
    if (name === 'run_query') { endpoint = '/v1/query'; method = 'POST'; body = { text: args.text, ...(args.limit ? { limit: args.limit } : {}) } }
    if (name === 'list_types') endpoint = '/v1/types'
    if (name === 'update_page') { method = 'PATCH'; body = { title: args.title, favorite: args.favorite, trashed: args.trashed } }
    if (name === 'replace_blocks') { method = 'PUT'; body = args.blocks; headers['If-Match'] = args.etag }
    if (name === 'get_row_properties') headers['Accept'] = 'application/json'
    if (name === 'update_row_properties') { method = 'PATCH'; body = { properties: args.properties }; headers['If-Match'] = args.etag }
    // Escritas esperam a aprovação do usuário no app (prazo configurável, até 300 s).
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), definition.annotations.readOnlyHint ? 15000 : 330000)
    requests.set(message.id, controller)
    try {
      const response = await fetcher(url.origin + endpoint, { method, redirect: 'error', signal: controller.signal, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
      const data = await response.json(), tag = response.headers.get('etag')
      const result = tag ? { ...data, etag: tag } : data
      if (name === 'canvas_render' && response.ok && result.mimeType === 'image/png' && typeof result.data === 'string') {
        const { data: image, ...metadata } = result
        return reply({ content: [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', data: image, mimeType: 'image/png' }], structuredContent: metadata, isError: false })
      }
      return reply({ content: [{ type: 'text', text: JSON.stringify(result) }], isError: !response.ok })
    } catch (cause) {
      const unreachable = cause instanceof TypeError && cause.message === 'fetch failed'
      const message = unreachable
        ? locale === 'pt'
          ? `A API local do ${PRODUCT.name} está indisponível. Abra o app e ative Configurações → Dados → API local para integrações.`
          : `The ${PRODUCT.name} local API is unavailable. Open the app and enable Settings → Data → Local API for integrations.`
        : cause.message
      return reply({ content: [{ type: 'text', text: message }], isError: true })
    }
    finally { clearTimeout(timeout); requests.delete(message.id) }
  }
}
/** Serve o MCP por stdio (uma mensagem JSON por linha). `env` precisa de WORKSPACE_API_URL e WORKSPACE_API_TOKEN. */
function serveStdio(env = process.env) {
  env = require('./brand.cjs').legacyEnv({ ...env })
  try {
    const locale = /^pt/i.test(env.WORKSPACE_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || '') ? 'pt' : 'en'
    const handler = createMcpHandler({ baseURL: env.WORKSPACE_API_URL, token: env.WORKSPACE_API_TOKEN, locale })
    const input = readline.createInterface({ input: process.stdin })
    input.on('line', line => {
      if (Buffer.byteLength(line) > 16 * 1024 * 1024) { process.stderr.write('Request too large\n'); return }
      let message
      try { message = JSON.parse(line) } catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); return }
      void handler(message).then(response => { if (response) process.stdout.write(JSON.stringify(response) + '\n') })
    })
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1 }
}
if (require.main === module) serveStdio()
module.exports = { createMcpHandler, serveStdio, TOOLS }
