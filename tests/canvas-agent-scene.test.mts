import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { appendCanvasObjects, applyCanvasOps, canvasParentSections, clearCanvasObjects, deleteCanvasObjects } from '../src/canvas/agentScene.ts'
import { MAX_OBJECTS, normalizeCanvas, type CanvasObject, type NoteObject } from '../src/canvas/model.ts'

const { createWorkspaceStorage } = createRequire(import.meta.url)('../electron/workspace-storage.cjs')

test('canvas batch resolves refs, sizes sections, preserves manual coordinates and supports cleanup', () => {
  const batch = applyCanvasOps([], {
    layout: 'none',
    ops: [
      { op: 'add_section', ref: 'section', title: 'Entradas', contains: ['a', 'b'] },
      { op: 'add_shape', ref: 'a', shape: 'rounded', text: 'Uma "entrada"', x: 80, y: 140 },
      { op: 'add_note', ref: 'b', x: 390, y: 140, color: 'pink', text: 'Saída' },
      { op: 'add_text', ref: 'caption', x: 80, y: 420, text: 'Legenda\nAbaixo', color: 'brown', bold: true },
      { op: 'add_connector', ref: 'arc', from: 'a', to: 'b', color: 'purple', arrow: 'both', route: 'elbow', style: 'dashed' },
    ],
  })
  assert.equal(Object.keys(batch.refs).length, 5)
  const shape = batch.objects.find(object => object.id === batch.refs.a)
  assert.ok(shape?.type === 'shape')
  assert.equal(shape.radius, 24)
  assert.equal(shape.x, 80)
  const arrow = batch.objects.find(object => object.id === batch.refs.arc)
  assert.ok(arrow?.type === 'connector')
  assert.equal(arrow.to.id, batch.refs.b)
  assert.equal(arrow.route, 'orthogonal')
  assert.equal(arrow.strokeStyle, 'dashed')
  const membership = canvasParentSections(batch.objects)
  assert.equal(membership.get(shape.id), batch.refs.section)
  assert.equal(membership.get(batch.refs.b), batch.refs.section)
  const continued = applyCanvasOps(batch.objects, { layout: 'none', ops: [
    { op: 'add_text', ref: 'extra', x: 100, y: 175, w: 120, h: 40, text: 'Continua', section: batch.refs.section },
  ] })
  assert.equal(canvasParentSections(continued.objects).get(continued.refs.extra), batch.refs.section)
  const changed = applyCanvasOps(batch.objects, { ops: [
    { op: 'move', id: shape.id, dx: 20, dy: -5 },
    { op: 'update', id: batch.refs.b, text: 'Mudou', fontSize: 30 },
  ] })
  const moved = changed.objects.find(object => object.id === shape.id)
  assert.equal(moved && 'x' in moved ? moved.x : undefined, 100)
  const cleared = deleteCanvasObjects(changed.objects, [shape.id])
  assert.equal(cleared.deleted, 2)
  assert.equal(cleared.objects.some(object => object.id === arrow.id), false)
})

test('placement adds at an exact position, to the right, or replaces only the named batch', () => {
  const tile: NoteObject = { id: 'existing', type: 'note', text: 'Keep', x: 20, y: 20, w: 100, h: 100, color: 'yellow' }
  const original: CanvasObject[] = [tile]
  const additions: CanvasObject[] = [{ ...tile, id: 'incoming', x: 0, y: 0 }]
  const right = appendCanvasObjects(original, additions, { place: 'right', groupId: 'batch' })
  assert.equal(right.bounds?.x, 216)
  const group = normalizeCanvas(right).data.objects
  assert.equal(group[1].agentBatchId, 'batch')
  assert.equal(group[1].groupId, undefined)
  const line: CanvasObject = {
    id: 'line', type: 'connector', from: { id: tile.id, x: tile.x, y: tile.y }, to: { id: group[1].id, x: 300, y: 20 },
    route: 'straight', color: 'blue',
  }
  const swapped = appendCanvasObjects([...group, line], [{ ...tile, id: 'new' }], { place: 'replace', groupId: 'batch' })
  assert.equal(swapped.bounds?.x, right.bounds?.x)
  assert.deepEqual(swapped.objects.map(object => object.id), ['existing', 'line', 'new'])
  const retainedEdge = swapped.objects[1]
  assert.equal(retainedEdge.type === 'connector' && retainedEdge.to.id, undefined)
  const at = appendCanvasObjects(original, additions, { place: { at: { x: -300, y: 300 } } })
  assert.deepEqual(at.bounds, { x: -300, y: 300, w: 100, h: 100 })
  assert.throws(() => clearCanvasObjects([{ ...tile, locked: true }]), { status: 423 })
  const full = Array.from({ length: MAX_OBJECTS }, (_, i) => ({ ...tile, id: String(i) }))
  assert.throws(() => appendCanvasObjects(full, additions), { status: 409, code: 'CANVAS_FULL' })
})

test('scene writes are transactional, check their ETag and keep document blocks outside the canvas', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'waynoted-agent-scene-'))
  try {
    const storage = createWorkspaceStorage(directory)
    const id = randomUUID(), fixedId = randomUUID(), now = Date.now()
    const page = { id, createdAt: now, updatedAt: now, canvas: { version: 1 }, title: 'Lousa', order: 0, parentId: null }
    await storage.saveMeta({ pages: { [id]: page }, settings: {} })
    const block = { id: randomUUID(), type: 'paragraph', content: [], children: [] }
    await storage.saveDoc(id, [block])
    const original = await storage.readCanvasScene(id, { writable: true })
    const make = () => storage.mutateCanvasScene(id, original.etag, (objects: CanvasObject[]) => applyCanvasOps(objects, {
      layout: 'none', ops: [{ op: 'add_note', ref: 'a', text: 'Transação' }],
    }))
    const results = await Promise.allSettled([make(), make()])
    const success = results.filter(result => result.status === 'fulfilled')
    const failure = results.filter(result => result.status === 'rejected')
    assert.equal(success.length, 1)
    assert.equal(failure[0].reason.code, 'CANVAS_CONFLICT')
    const beforeError = await storage.readCanvasScene(id)
    assert.equal(beforeError.objects.length, 1)
    await assert.rejects(storage.mutateCanvasScene(id, beforeError.etag, (objects: CanvasObject[]) => applyCanvasOps(objects, {
      ops: [{ op: 'add_note', ref: 'b' }, { op: 'delete', id: fixedId }],
    })), { status: 400 })
    assert.deepEqual(await storage.readCanvasScene(id), beforeError)
    const rename = await storage.setCanvasTitle(id, 'Renomeada', beforeError.etag)
    assert.notEqual(rename.etag, beforeError.etag)
    assert.equal((await storage.readCanvasScene(id)).title, 'Renomeada')
    assert.deepEqual((await storage.loadDoc(id))[1], block)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
