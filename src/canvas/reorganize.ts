import { layoutCanvasObjects, type AgentLayout, type LayoutDirection } from './agentLayout.ts'
import { canvasAgentBounds, canvasParentSections } from './agentScene.ts'
import { containsRect, translateObject } from './geometry.ts'
import { MAX_COORD, MAX_OBJECTS, type CanvasObject, type SectionObject } from './model.ts'

const directions = new Set(['TB', 'TD', 'BT', 'LR', 'RL'])
const layouts = new Set(['layered', 'grid', 'none'])
const SECTION_PAD = 36

function invalid(message: string): never {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_CANVAS_OP' })
}

/** Reorganize a set in place. Include members of selected sections and links between selected boxes. */
export function reorganizeCanvasObjects(objects: CanvasObject[], { ids, layout = 'layered', direction = 'TB' }: {
  ids?: unknown; layout?: unknown; direction?: unknown
} = {}): CanvasObject[] {
  if (typeof layout !== 'string' || !layouts.has(layout)) invalid('Expected layered, grid, or none layout')
  if (typeof direction !== 'string' || !directions.has(direction)) invalid('Invalid whiteboard direction')
  const byId = new Map(objects.map(object => [object.id, object]))
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > MAX_OBJECTS || !ids.every(id => typeof id === 'string' && byId.has(id)))) {
    invalid('Expected IDs of objects on this whiteboard')
  }
  if (layout === 'none') return objects
  const parent = canvasParentSections(objects)
  const selection = ids === undefined ? null : new Set<string>(ids)
  const sections = objects.filter((object): object is SectionObject => object.type === 'section')
  const selected = (object: CanvasObject): boolean => {
    let included = !selection || selection.has(object.id)
    for (let section = parent.get(object.id); section; section = parent.get(section)) {
      if (byId.get(section)?.locked) return false
      included ||= selection?.has(section) ?? false
    }
    return included
  }
  const boxes = objects.filter(object => object.type !== 'connector' && object.type !== 'section' && !object.locked && !object.hidden && selected(object))
  const boxIds = new Set(boxes.map(object => object.id))
  const connectors = objects.filter(object => object.type === 'connector' && !object.locked && !object.hidden
    && boxIds.has(object.from.id ?? '') && boxIds.has(object.to.id ?? ''))
  const subset = [...boxes, ...connectors]
  const before = canvasAgentBounds(subset, objects)
  if (!before) return objects

  const arranged = layoutCanvasObjects(subset, { layout: layout as AgentLayout, direction: direction as LayoutDirection, sectionById: parent })
  const after = canvasAgentBounds(arranged)
  if (!after) return objects
  const changes = new Map(arranged.map(object => [object.id, translateObject(object, before.x - after.x, before.y - after.y)]))
  const smallestFirst = sections.toSorted((a, b) => a.w * a.h - b.w * b.h)
  for (const section of smallestFirst) {
    if (section.locked || section.hidden || !selected(section)) continue
    const members = objects.filter(object => parent.get(object.id) === section.id && object.type !== 'connector')
    if (!members.some(object => changes.has(object.id))) continue
    const next = members.map(object => changes.get(object.id) ?? object)
    const bounds = canvasAgentBounds(next)
    if (!bounds || (members.some(object => !changes.has(object.id)) && containsRect(section, bounds))) continue
    changes.set(section.id, { ...section, x: bounds.x - SECTION_PAD, y: bounds.y - SECTION_PAD,
      w: bounds.w + 2 * SECTION_PAD, h: bounds.h + 2 * SECTION_PAD })
  }
  const result = objects.map(object => changes.get(object.id) ?? object)
  const bounds = canvasAgentBounds([...changes.values()], result)
  if (bounds && (bounds.x < -MAX_COORD || bounds.y < -MAX_COORD || bounds.x + bounds.w > MAX_COORD || bounds.y + bounds.h > MAX_COORD)) {
    throw Object.assign(new Error('Reorganized objects exceed the whiteboard coordinate range'), { status: 409, code: 'CANVAS_FULL' })
  }
  return result
}
