import { layoutCanvasObjects, measureLayoutLabel } from './agentLayout.ts'
import { CANVAS_COLORS, DEFAULT_SIZE, MAX_COORD, MAX_OBJECTS, MIN_SIZE, isBox, isConnector, isTextBox, newObjectId, normalizeObject, type CanvasObject, type ConnectorEnd, type SectionObject } from './model.ts'
import { center, connectorEnds, containsRect, inflate, objectBounds, objectExportBounds, sectionMembers, translateObject, unionRects, type Rect } from './geometry.ts'
import { createBox, deleteObjects, lookupOf } from './ops.ts'

type Fields = Record<string, unknown>
type Place = { mode: 'below' | 'right' | 'replace' | 'keep' } | { mode: 'at'; x: number; y: number }
type Layout = 'layered' | 'grid' | 'none'
type Direction = 'TB' | 'TD' | 'BT' | 'LR' | 'RL'

const GAP = 96
const MAX_TEXT = 2000
const ADD_TYPE = new Map([
  ['add_shape', 'shape'], ['add_note', 'note'], ['add_text', 'text'],
  ['add_section', 'section'], ['add_connector', 'connector'],
] as const)

function fail(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code })
}

const invalid = (message: string): never => fail(400, 'INVALID_CANVAS_OP', message)
const full = (): never => fail(409, 'CANVAS_FULL', 'The whiteboard has no room for these objects.')
const locked = (id: string): never => fail(423, 'CANVAS_OBJECT_LOCKED', 'The whiteboard object is locked: ' + id)
const record = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value)

function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || /[\u0000-\u001f]/.test(value)) {
    return invalid('Expected a valid ' + field)
  }
  return value
}

function bounded(value: unknown, field: string, min = -MAX_COORD, max = MAX_COORD): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return invalid('Invalid number for ' + field)
  }
  return value
}

function choice<T extends string>(value: unknown, field: string, choices: readonly T[]): T {
  if (!choices.includes(value as T)) return invalid('Invalid value for ' + field)
  return value as T
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > MAX_TEXT) return invalid('Invalid text for ' + field)
  return value
}

function parsePlace(input: unknown): Place {
  if (input === undefined || input === 'below') return { mode: 'below' }
  if (input === 'right' || input === 'replace') return { mode: input }
  const point = record(input) ? input.at ?? input : null
  if (record(point)) return { mode: 'at', x: bounded(point.x, 'place.x'), y: bounded(point.y, 'place.y') }
  return invalid('Expected place below, right, replace, or {at:{x,y}}')
}

export function canvasAgentBounds(objects: readonly CanvasObject[], scene = objects): Rect | null {
  const lookup = lookupOf(scene)
  return unionRects(objects.map(object => objectExportBounds(object, lookup)).filter(rect => Object.values(rect).every(Number.isFinite)))
}

export function deleteCanvasObjects(objects: CanvasObject[], ids: unknown) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_OBJECTS) return invalid('Expected a non-empty object ID list')
  const byId = lookupOf(objects)
  const selected = new Set(ids.map(value => identifier(value, 'object ID')))
  for (const id of selected) {
    const object = byId(id)
    if (!object) return invalid('Object not found: ' + id)
    if (object.locked) return locked(id)
  }
  for (const object of objects) {
    if (object.locked && isConnector(object) && [object.from.id, object.to.id].some(id => id && selected.has(id))) return locked(object.id)
  }
  const next = deleteObjects(objects, selected)
  return { objects: next, deleted: objects.length - next.length }
}

export function clearCanvasObjects(objects: CanvasObject[]) {
  const lockedObject = objects.find(object => object.locked)
  if (lockedObject) return locked(lockedObject.id)
  return { objects: [], deleted: objects.length }
}

function placementBase(objects: CanvasObject[], place: Place, groupId?: string) {
  if (place.mode !== 'replace') return { objects, oldBounds: null }
  if (!groupId) return invalid('Replacing a batch requires groupId')
  const group = objects.filter(object => object.agentBatchId === groupId)
  if (!group.length) return { objects, oldBounds: null }
  const removing = new Set(group.map(object => object.id))
  const find = lookupOf(objects)
  for (const object of group) if (object.locked) return locked(object.id)
  const retained = objects.filter(object => !removing.has(object.id)).map(object => {
    if (!isConnector(object)) return object
    const fromRemoved = object.from.id && removing.has(object.from.id)
    const toRemoved = object.to.id && removing.has(object.to.id)
    if (!fromRemoved && !toRemoved) return object
    if (object.locked) return locked(object.id)
    const ends = connectorEnds(object, find)
    return { ...object, from: fromRemoved ? ends.a : object.from, to: toRemoved ? ends.b : object.to }
  })
  return { objects: retained, oldBounds: canvasAgentBounds(group, objects) }
}

function checkBounds(bounds: Rect | null) {
  if (bounds && (bounds.x < -MAX_COORD || bounds.y < -MAX_COORD ||
    bounds.x + bounds.w > MAX_COORD || bounds.y + bounds.h > MAX_COORD)) return full()
}

function placeAdditions(existing: CanvasObject[], additions: CanvasObject[], place: Place, groupId?: string, oldBounds?: Rect | null) {
  if (existing.length + additions.length > MAX_OBJECTS) return full()
  const boxes = additions.filter(isBox)
  const newIds = new Set(boxes.map(box => box.id))
  const selfContained = additions.filter(object => isBox(object) ||
    [object.from.id, object.to.id].every(id => !id || newIds.has(id)))
  const incoming = canvasAgentBounds(boxes.length ? selfContained : additions, [...existing, ...additions])
  let dx = 0
  let dy = 0
  if (incoming && boxes.length) {
    if (place.mode === 'at') {
      dx = place.x - incoming.x
      dy = place.y - incoming.y
    } else if (place.mode === 'replace' && oldBounds) {
      dx = oldBounds.x - incoming.x
      dy = oldBounds.y - incoming.y
    } else if (place.mode !== 'keep') {
      const occupied = canvasAgentBounds(existing)
      if (occupied && place.mode === 'right') dx = Math.max(0, occupied.x + occupied.w + GAP - incoming.x)
      else if (occupied) dy = Math.max(0, occupied.y + occupied.h + GAP - incoming.y)
    }
  }
  return additions.map(object => {
    const positioned = dx || dy ? translateObject(object, dx, dy) : object
    return groupId ? { ...positioned, agentBatchId: groupId } : positioned
  })
}

/** Use the same placement rules for imported charts and new objects from a batch. */
export function appendCanvasObjects(objects: CanvasObject[], additions: CanvasObject[], options: { place?: unknown; groupId?: unknown; layout?: unknown } = {}) {
  const place: Place = options.place === undefined && options.layout === 'none' ? { mode: 'keep' } : parsePlace(options.place)
  const groupId = options.groupId === undefined ? undefined : identifier(options.groupId, 'groupId')
  const base = placementBase(objects, place, groupId)
  const placed = placeAdditions(base.objects, additions, place, groupId, base.oldBounds)
  const scene = [...base.objects, ...placed]
  const bounds = canvasAgentBounds(placed, scene)
  checkBounds(bounds)
  return { objects: scene, bounds }
}

function endOf(id: string, find: ReturnType<typeof lookupOf>): ConnectorEnd {
  const target = find(id)
  if (!target || !isBox(target)) return invalid('Connector endpoint must identify a box: ' + id)
  return { id, ...center(target) }
}

function connectorFields(fields: Fields, readId: (value: unknown) => string, find: ReturnType<typeof lookupOf>) {
  const result: Fields = {}
  for (const end of ['from', 'to']) if (fields[end] !== undefined) result[end] = endOf(readId(fields[end]), find)
  if (fields.label !== undefined) result.label = text(fields.label, 'label')
  if (fields.route !== undefined) {
    const route = choice(fields.route, 'route', ['straight', 'elbow', 'orthogonal', 'curve'])
    result.route = route === 'elbow' ? 'orthogonal' : route
  }
  if (fields.arrow !== undefined) {
    const arrow = choice(fields.arrow, 'arrow', ['end', 'both', 'none'])
    result.startArrow = arrow === 'both'
    result.endArrow = arrow !== 'none'
  }
  if (fields.style !== undefined) {
    const style = choice(fields.style, 'style', ['solid', 'dashed', 'dotted', 'bold'])
    result.strokeStyle = style === 'dashed' || style === 'dotted' ? style : undefined
    result.strokeWidth = style === 'bold' ? 4 : undefined
  }
  return result
}

function editableFields(type: string, fields: Fields, readId: (value: unknown) => string, find: ReturnType<typeof lookupOf>) {
  const result: Fields = type === 'connector' ? connectorFields(fields, readId, find) : {}
  if (fields.color !== undefined) result.color = choice(fields.color, 'color', CANVAS_COLORS)
  if (type !== 'connector') {
    for (const key of ['x', 'y', 'w', 'h']) {
      if (fields[key] !== undefined) result[key] = bounded(fields[key], key, key === 'w' || key === 'h' ? MIN_SIZE : -MAX_COORD)
    }
    if (type === 'section' && fields.title !== undefined) result.title = text(fields.title, 'title')
  }
  if (type === 'shape' || type === 'note' || type === 'text') {
    if (fields.text !== undefined) result.text = text(fields.text, 'text')
    if (fields.textColor !== undefined) {
      const color = choice(fields.textColor, 'textColor', CANVAS_COLORS)
      result[type === 'text' ? 'color' : 'textColor'] = color
    }
    if (fields.fontSize !== undefined) result.fontSize = bounded(fields.fontSize, 'fontSize', 6, 400)
    if (fields.bold !== undefined) {
      if (typeof fields.bold !== 'boolean') return invalid('Expected bold to be a boolean')
      result.bold = fields.bold
    }
  }
  if (type === 'shape') {
    if (fields.shape !== undefined) {
      const shape = choice(fields.shape, 'shape', ['rect', 'rounded', 'ellipse', 'diamond'])
      result.shape = shape === 'rounded' ? 'rect' : shape
      result.radius = shape === 'rounded' ? 24 : shape === 'rect' ? 0 : undefined
    }
    if (fields.fill !== undefined) result.fill = choice(fields.fill, 'fill', ['tint', 'solid', 'none', 'hachure', 'cross'])
  }
  return result
}

function patched(object: CanvasObject, patch: Fields): CanvasObject {
  const next = { ...object, ...patch }
  if (isConnector(next) && next.from.id && next.from.id === next.to.id) {
    next.from = { ...next.from, anchor: { u: 1, v: 0.3 } }
    next.to = { ...next.to, anchor: { u: 1, v: 0.7 } }
    next.bend ??= { dx: 70, dy: 0 }
  }
  return normalizeObject(next)!
}

function fitSections(sections: SectionObject[], objects: CanvasObject[], memberships: ReadonlyMap<string, string>) {
  const all = [...objects, ...sections]
  const bySection = new Map<string, CanvasObject[]>()
  for (const object of all) {
    const parent = memberships.get(object.id)
    if (!parent) continue
    const children = bySection.get(parent) ?? []
    children.push(object)
    bySection.set(parent, children)
  }
  const fitted = new Map<string, SectionObject>()
  const fit = (section: SectionObject, parents: Set<string>): SectionObject => {
    const previous = fitted.get(section.id)
    if (previous) return previous
    if (parents.has(section.id)) return invalid('Section membership cannot contain a cycle')
    if (parents.size >= 30) return invalid('Section nesting exceeds 30 levels')
    const stack = new Set([...parents, section.id])
    const children = (bySection.get(section.id) ?? []).map(object => object.type === 'section' ? fit(object, stack) : object)
    const bounds = canvasAgentBounds(children, all)
    const next = bounds ? { ...section, ...inflate(bounds, 32) } : section
    fitted.set(section.id, next)
    return next
  }
  return sections.map(section => fit(section, new Set()))
}

export function applyCanvasOps(objects: CanvasObject[], input: { ops?: unknown; layout?: unknown; direction?: unknown; place?: unknown; groupId?: unknown }) {
  if (!Array.isArray(input.ops) || input.ops.length === 0 || input.ops.length > MAX_OBJECTS) {
    return invalid('Expected a non-empty operation list')
  }
  const layout = input.layout === undefined ? 'layered' : choice<Layout>(input.layout, 'layout', ['layered', 'grid', 'none'])
  const direction = input.direction === undefined ? undefined : choice<Direction>(input.direction, 'direction', ['TB', 'TD', 'BT', 'LR', 'RL'])
  const place: Place = input.place === undefined && layout === 'none' ? { mode: 'keep' } : parsePlace(input.place)
  const groupId = input.groupId === undefined ? undefined : identifier(input.groupId, 'groupId')
  const base = placementBase(objects, place, groupId)
  const refs = new Map<string, string>()
  const memberships = new Map<string, string>()
  const added = new Set<string>()
  const changed = new Set<string>()
  const routeOverrides = new Map<string, 'curve' | 'straight'>()
  const fixedWidths = new Set<string>()
  const fixedHeights = new Set<string>()
  const existing = new Set(base.objects.map(object => object.id))
  let scene = [...base.objects]

  const readId = (value: unknown) => {
    const key = identifier(value, 'object ID or ref')
    return refs.get(key) ?? key
  }
  const operations = input.ops.map((operation: unknown) => {
    if (!record(operation)) return invalid('Expected an operation object')
    return operation
  })
  const sectionAssignments: [string, string][] = []
  for (const operation of operations) {
    const name = operation.op as 'add_shape' | 'add_note' | 'add_text' | 'add_section' | 'add_connector'
    const type = ADD_TYPE.get(name)
    const find = lookupOf(scene)
    if (type) {
      const ref = identifier(operation.ref, 'ref')
      if (refs.has(ref) || existing.has(ref)) return invalid('Duplicate or ambiguous ref: ' + ref)
      const id = newObjectId()
      refs.set(ref, id)
      const box = type === 'connector'
        ? { id, type, from: endOf(readId(operation.from), find), to: endOf(readId(operation.to), find), route: 'orthogonal', color: 'default', endArrow: true } as CanvasObject
        : { ...createBox(type, { x: 0, y: 0 }), x: 0, y: 0, id }
      scene.push(patched(box, editableFields(type, operation, readId, find)))
      if (type === 'connector' && (operation.route === 'curve' || operation.route === 'straight')) routeOverrides.set(id, operation.route)
      if (operation.w !== undefined) fixedWidths.add(id)
      if (operation.h !== undefined) fixedHeights.add(id)
      added.add(id)
      if (operation.section !== undefined) sectionAssignments.push([id, identifier(operation.section, 'section ref')])
      if (operation.contains !== undefined) {
        if (type !== 'section' || !Array.isArray(operation.contains) || operation.contains.length > MAX_OBJECTS) return invalid('Expected a list of refs for section contains')
        for (const member of operation.contains) sectionAssignments.push([identifier(member, 'member ref'), ref])
      }
      continue
    }

    const id = readId(operation.id)
    const object = find(id)
    if (!object) return invalid('Object not found: ' + id)
    if (object.locked) return locked(id)
    switch (operation.op) {
      case 'update': {
        const patch = editableFields(object.type, operation, readId, find)
        if (!Object.keys(patch).length) return invalid('No editable fields supplied for ' + id)
        scene = scene.map(candidate => candidate.id === id ? patched(candidate, patch) : candidate)
        if (isConnector(object) && operation.route !== undefined) {
          if (operation.route === 'curve' || operation.route === 'straight') routeOverrides.set(id, operation.route)
          else routeOverrides.delete(id)
        }
        if (operation.w !== undefined) fixedWidths.add(id)
        if (operation.h !== undefined) fixedHeights.add(id)
        changed.add(id)
        break
      }
      case 'move': {
        const dx = bounded(operation.dx, 'dx'), dy = bounded(operation.dy, 'dy')
        const moving = new Set([id, ...(object.type === 'section' ? sectionMembers(object, scene, find) : [])])
        scene = scene.map(candidate => {
          if (!moving.has(candidate.id)) return candidate
          if (candidate.locked) return locked(candidate.id)
          changed.add(candidate.id)
          return translateObject(candidate, dx, dy)
        })
        break
      }
      case 'delete':
        scene = deleteCanvasObjects(scene, [id]).objects
        break
      default:
        return invalid('Unknown whiteboard operation')
    }
  }

  const find = lookupOf(scene)
  for (const [member, section] of sectionAssignments) {
    const id = readId(member), sectionId = readId(section)
    if (!added.has(id) || !find(id) || find(sectionId)?.type !== 'section') {
      return invalid('Section membership must identify a new object and a valid section')
    }
    if (memberships.has(id) && memberships.get(id) !== sectionId) return invalid('An object can only belong to one immediate section')
    memberships.set(id, sectionId)
  }
  const retained = scene.filter(object => !added.has(object.id))
  const created = scene.filter(object => added.has(object.id))
  const sections = created.filter((object): object is SectionObject => object.type === 'section')
  const content = created.filter(object => object.type !== 'section').map(object => {
    if (layout === 'none' || !isTextBox(object)) return object
    const padding = object.type === 'shape' && object.shape !== 'rect' ? 64 : 32
    const size = measureLayoutLabel(object.text, object.fontSize ?? 16, padding, DEFAULT_SIZE[object.type])
    return { ...object, w: fixedWidths.has(object.id) ? object.w : size.w, h: fixedHeights.has(object.id) ? object.h : size.h }
  })
  const laidOut = layoutCanvasObjects(content, { layout, direction, sectionById: memberships })
    .map(object => {
      const route = routeOverrides.get(object.id)
      return route && isConnector(object) ? { ...object, route, bend: undefined } : object
    })
  const arranged = [...fitSections(sections, [...retained, ...laidOut], memberships), ...laidOut]
  const placed = placeAdditions(retained, arranged, place, groupId, base.oldBounds)
  const next = [...retained, ...placed]
  const nextLookup = lookupOf(next)
  for (const [id, sectionId] of memberships) {
    if (added.has(sectionId)) continue
    const member = nextLookup(id), section = nextLookup(sectionId)
    if (member && section?.type === 'section' && !containsRect(section, objectBounds(member, nextLookup))) {
      return invalid('Object must fit inside the existing section. Use layout none with coordinates inside it.')
    }
  }
  const bounds = canvasAgentBounds(placed, next)
  checkBounds(bounds)
  checkBounds(canvasAgentBounds(retained.filter(object => changed.has(object.id)), next))
  const nextIds = new Set(next.map(object => object.id))
  for (const [ref, id] of refs) if (!nextIds.has(id)) refs.delete(ref)
  return { objects: next, refs: Object.fromEntries(refs), bounds }
}

export function canvasParentSections(objects: CanvasObject[]) {
  const sections = objects.filter((object): object is SectionObject => object.type === 'section')
    .sort((a, b) => a.w * a.h - b.w * b.h)
  const lookup = lookupOf(objects)
  return new Map(objects.flatMap(object => {
    const bounds = objectBounds(object, lookup)
    const section = sections.find(section => section.id !== object.id &&
      (object.type !== 'section' || section.w * section.h > object.w * object.h) && containsRect(section, bounds))
    return section ? [[object.id, section.id] as const] : []
  }))
}
