const { diffBlocks, diffValues } = require('./agent-diff.cjs')
const { loadAgentRuntime } = require('./agent-runtime.cjs')
const { renderCanvasPng } = require('./canvas-png.cjs')

const writes = new Set(['apply', 'delete', 'clear', 'mermaid', 'reorganize', 'title'])
const fail = (status, message, code) => { throw Object.assign(new Error(message), { status, code }) }
const response = (data, status = 200) => ({ data, status, headers: data.etag ? { ETag: data.etag } : {} })
const lines = texts => texts.map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] }))

function pageNumber(value, fallback, max) {
  if (value === null) return fallback
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max) fail(400, 'Invalid whiteboard page offset or limit')
  return Number(value)
}

function describe(object, names) {
  if (object.type === 'connector') {
    const endpoint = end => names.get(end.id) ?? end.id ?? '(' + end.x + ', ' + end.y + ')'
    return 'connector ' + endpoint(object.from) + ' → ' + endpoint(object.to) + (object.label ? ' · ' + object.label.slice(0, 120) : '')
  }
  const label = names.get(object.id) ?? object.id
  return object.type + ' ' + label + ' · (' + object.x + ', ' + object.y + ', ' + object.w + ' × ' + object.h + ')'
    + (object.color ? ' · ' + object.color : '')
}

function sceneDiff(before, after, details = []) {
  const oldById = new Map(before.map(object => [object.id, object]))
  const newById = new Map(after.map(object => [object.id, object]))
  const names = objects => new Map(objects.map(object => [object.id, (object.title || object.text || object.name || object.id).slice(0, 120)]))
  const oldNames = names(before), newNames = names(after)
  const removed = before.filter(object => !newById.has(object.id))
  const added = after.filter(object => !oldById.has(object.id))
  const updated = after.filter(object => oldById.has(object.id) && JSON.stringify(oldById.get(object.id)) !== JSON.stringify(object))
  const limit = 100
  const left = [...removed, ...updated.map(object => oldById.get(object.id))]
  const right = [...added, ...updated]
  // Include IDs for same-labeled shapes and expose field changes even if the position is unchanged.
  const show = (object, lookup) => describe(object, lookup) + ' [' + object.id + ']'
    + (object.type === 'connector' ? ' · ' + object.route + ' · ' + object.color : '')
    + (object.type === 'shape' ? ' · ' + object.shape + ' · ' + object.fill : '')
    + (object.fontSize ? ' · ' + object.fontSize + 'px' : '')
    + (object.bold ? ' · bold' : '') + (object.textColor ? ' · ' + object.textColor : '')
  const diff = diffBlocks(lines(left.slice(0, limit).map(object => show(object, oldNames))),
    lines([...details, ...right.slice(0, limit).map(object => show(object, newNames))]))
  if (left.length > limit || right.length > limit) diff.truncated = true
  return diff
}

function expectedTag(input, header, required) {
  if (header && input.etag !== undefined && header !== input.etag) fail(400, 'If-Match and etag must be identical')
  const value = header || input.etag
  if (value === undefined && required) fail(428, 'Read the whiteboard with canvas_read and supply its etag', 'CANVAS_ETAG_REQUIRED')
  if (value !== undefined && (typeof value !== 'string' || !value || value.length > 150)) fail(400, 'Invalid whiteboard etag')
  return value
}

function checkTag(expected, actual) {
  if (expected !== undefined && expected !== actual) fail(409, 'Whiteboard changed. Call canvas_read and use the new etag.', 'CANVAS_CONFLICT')
}

function viewObject(object) {
  // Scene reads return geometry and metadata. Large attachments and freehand samples stay in the app.
  const { src, data, points, ...view } = object
  for (const key of ['text', 'title', 'label', 'name', 'layerName']) {
    if (typeof view[key] === 'string' && view[key].length > 4000) {
      view[key] = view[key].slice(0, 4000)
      view.truncated = true
    }
  }
  if (src || data) view.hasAttachment = true
  if (Array.isArray(points)) view.pointCount = Math.floor(points.length / 3)
  return view
}

async function handleCanvasRequest({ req, url, page, id, action, storage, body, gate, emit, locale, rasterize }) {
  if (!page.canvas || page.database) fail(400, 'Page is not a whiteboard', 'NOT_A_WHITEBOARD')
  if (action === null && req.method === 'GET') {
    const scene = await storage.readCanvasScene(id)
    checkTag(url.searchParams.get('etag') ?? undefined, scene.etag)
    const offset = pageNumber(url.searchParams.get('offset'), 0, 5000)
    const limit = pageNumber(url.searchParams.get('limit'), 100, 200)
    if (!limit) fail(400, 'The whiteboard page limit must be at least 1')
    const { canvasParentSections } = await loadAgentRuntime()
    const parents = canvasParentSections(scene.objects)
    const objects = scene.objects.slice(offset, offset + limit).map(object => ({
      ...viewObject(object), parentSection: parents.get(object.id) ?? null,
    }))
    return response({ pageId: id, title: scene.title, etag: scene.etag, grid: scene.grid, snap: scene.snap,
      total: scene.objects.length, offset, nextOffset: offset + objects.length < scene.objects.length ? offset + objects.length : null, objects })
  }
  if (req.method !== 'POST' || (!writes.has(action) && action !== 'render')) fail(405, 'Method not allowed')

  if (action === 'render') {
    const input = await body(req, 16 * 1024)
    const scene = await storage.readCanvasScene(id)
    const result = await renderCanvasPng(scene.objects, input, rasterize)
    return response({ pageId: id, etag: scene.etag, ...result })
  }
  if (page.locked) fail(423, 'Page is locked')
  const input = await body(req, action === 'mermaid' ? 256 * 1024 : 2 * 1024 * 1024)
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Expected a whiteboard request object')
  const requireEtag = action !== 'title' && (action !== 'mermaid' || input.place === 'replace')
  const tag = expectedTag(input, req.headers['if-match'], requireEtag)
  const scene = await storage.readCanvasScene(id, { writable: true })
  checkTag(tag, scene.etag)
  const kind = action === 'mermaid' ? 'canvas.mermaid.append' : 'canvas.' + action
  if (action === 'title') {
    if (typeof input.title !== 'string' || input.title.length > 300) fail(400, 'Expected a whiteboard title up to 300 characters')
    if (input.title === scene.title) return response({ pageId: id, title: scene.title, etag: scene.etag })
    await gate({ kind, pageId: id, title: scene.title, diff: diffValues({ title: scene.title }, { title: input.title }) })
    const { meta, ...result } = await storage.setCanvasTitle(id, input.title, scene.etag)
    await emit({ meta })
    return response({ pageId: id, ...result })
  }

  const runtime = await loadAgentRuntime()
  let transform, details = []
  if (action === 'mermaid') {
    const { objects, refs } = runtime.importMermaidDiagram(input.source, input)
    const connectors = objects.filter(object => object.type === 'connector').length
    const shapes = objects.filter(object => object.type === 'shape').length
    const summary = locale === 'en-US' ? 'Shapes: ' + shapes + ' · Connectors: ' + connectors : 'Formas: ' + shapes + ' · Conexões: ' + connectors
    details = [summary, ...input.source.split(/\r\n?|\n/).slice(0, 100)]
    transform = current => ({ ...runtime.appendCanvasObjects(current, objects, input), refs, objectIds: objects.map(object => object.id), appended: objects.length })
  } else if (action === 'apply') {
    transform = current => runtime.applyCanvasOps(current, input)
  } else if (action === 'delete') {
    transform = current => runtime.deleteCanvasObjects(current, input.ids)
  } else if (action === 'clear') {
    transform = current => runtime.clearCanvasObjects(current)
  } else {
    transform = current => ({ objects: runtime.reorganizeCanvasObjects(current, input) })
  }
  const preview = transform(scene.objects)
  const diff = sceneDiff(scene.objects, preview.objects, details)
  await gate({ kind, pageId: id, title: scene.title, diff })

  // Legacy Mermaid appends can land on the latest scene after approval. Other writes save the exact preview.
  const rebase = action === 'mermaid' && tag === undefined && input.place !== 'replace'
  const { meta, ...result } = await storage.mutateCanvasScene(id, rebase ? undefined : scene.etag, rebase ? transform : () => preview)
  await emit({ documentId: id, meta })
  return response({ pageId: id, ...result }, action === 'mermaid' ? 201 : 200)
}

module.exports = { handleCanvasRequest }
