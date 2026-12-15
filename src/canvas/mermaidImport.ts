import { CANVAS_COLORS, DEFAULT_SIZE, isBox, swatch, MAX_COORD, MAX_OBJECTS, normalizeCanvas, newObjectId, type CanvasColor, type CanvasData, type CanvasObject, type ConnectorObject, type SectionObject, type ShapeObject } from './model.ts'
import { objectBounds, objectExportBounds, rectsIntersect, unionRects, type Point } from './geometry.ts'
import { layoutCanvasObjects, measureLayoutLabel, routeLayoutConnectors, type AgentLayout, type LayoutDirection } from './agentLayout.ts'

export const MAX_MERMAID_SOURCE = 30_000
const MAX_NODES = 300
const MAX_EDGES = 900
const GAP = 96
const [NODE_WIDTH, NODE_HEIGHT] = DEFAULT_SIZE.shape

type Node = Pick<ShapeObject, 'shape' | 'text' | 'radius'>
type Edge = { from: string; to: string; operator: string; label?: string }

function reject(message: string): never {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_MERMAID' })
}

// Import the flowchart subset directly as native objects. Label contents are plain text.
const decodeLabel = (value: string) => value.trim().replaceAll(/<br\s*\/?\s*>|\\n/gi, '\n')
  .replaceAll(/\\"|#quot;?|&quot;|&#34;/g, '"')
  .replaceAll(/&amp;/g, '&')
const label = (closing: string) => String.raw`(?:"((?:\\.|[^"\\\n])*)"|([^${closing}"\n]*))`
const shapes = [
  { pattern: new RegExp(`^\\(\\(${label(')')}\\)\\)`), shape: 'ellipse' },
  { pattern: new RegExp(`^\\(${label(')')}\\)`), shape: 'rect', radius: 24 },
  { pattern: new RegExp(`^\\[${label('\\]')}\\]`), shape: 'rect', radius: 0 },
  { pattern: new RegExp(`^\\{${label('}')}\\}`), shape: 'diamond' },
] as const
const operators = /^(<-->|-->|---|-\.->|==>)/

function statements(source: string) {
  // Split semicolons outside node and edge labels. Newlines delimit statements.
  return source.split(/\r\n?|\n/).flatMap((line, index) => {
    if (line.trimStart().startsWith('%%') && !line.trimStart().startsWith('%%{')) return []
    const result = []
    let start = 0, closing = '', quoted = false
    for (let i = 0; i < line.length; i++) {
      const char = line[i]
      if (char === '\\' && quoted) { i++; continue }
      if (char === '"' && closing) quoted = !quoted
      if (quoted) continue
      if (closing) { if (char === closing) closing = ''; continue }
      if (char === '[' || char === '(' || char === '{' || char === '|') closing = { '[': ']', '(': ')', '{': '}', '|': '|' }[char] ?? ''
      if (char === ';') { result.push({ text: line.slice(start, i).trim(), line: index + 1 }); start = i + 1 }
    }
    result.push({ text: line.slice(start).trim(), line: index + 1 })
    return result.filter(statement => statement.text)
  })
}

function nodeAt(text: string, line: number, nodes: Map<string, Node>) {
  const id = /^[A-Za-z0-9_]+/.exec(text)?.[0]
  if (!id || id.length > 100 || id === 'end') reject(`Expected a Mermaid node ID on line ${line}`)
  const rest = text.slice(id.length)
  if (['[[', '[(', '([', '{{', '[/', '[\\'].some(prefix => rest.startsWith(prefix))) {
    reject(`Unsupported Mermaid node shape on line ${line}`)
  }
  for (const { pattern, ...definition } of shapes) {
    const match = pattern.exec(rest)
    if (!match) continue
    const text = decodeLabel(match[1] ?? match[2])
    if (!text || text.length > 2000) reject(`Expected a node label of 1 to 2,000 characters on line ${line}`)
    nodes.set(id, { text, ...definition })
    return { id, labeled: true, rest: rest.slice(match[0].length).trimStart() }
  }
  if (!nodes.has(id)) nodes.set(id, { text: id, shape: 'rect' })
  return { id, labeled: false, rest: rest.trimStart() }
}

export interface MermaidImportOptions { layout?: AgentLayout; coordinates?: Record<string, Point> }
type Section = { id: string; title: string; parent?: string; direction?: LayoutDirection }
type ColorStyle = Partial<Pick<ShapeObject, 'color' | 'fill' | 'textColor' | 'bold' | 'fontSize'>>
const directionName = /^(TB|TD|BT|LR|RL)$/
const identifier = /^[A-Za-z0-9_]{1,100}$/

function nearestColor(hex: string): CanvasColor {
  const clean = hex.slice(1)
  const full = clean.length === 3 ? [...clean].map(char => char.repeat(2)).join('') : clean
  const value = [0, 2, 4].map(index => Number.parseInt(full.slice(index, index + 2), 16))
  let best: CanvasColor = 'default', distance = Infinity
  for (const color of CANVAS_COLORS) for (const shade of [swatch(color, false)[0], swatch(color, false)[2]]) {
    const delta = [1, 3, 5].reduce((sum, index, channel) => sum + (value[channel] - Number.parseInt(shade.slice(index, index + 2), 16)) ** 2, 0)
    if (delta < distance) { best = color; distance = delta }
  }
  return best
}

function readStyle(text: string, line: number): ColorStyle {
  const result: ColorStyle = {}
  for (const raw of text.split(',')) {
    const [key, value, extra] = raw.split(':').map(part => part.trim())
    if (!value || extra !== undefined) reject(`Invalid Mermaid style on line ${line}`)
    if (key === 'fill' && value === 'none') result.fill = 'none'
    else if (['fill', 'stroke', 'color'].includes(key) && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value)) {
      const color = nearestColor(value)
      if (key === 'fill' || key === 'stroke' && result.color === undefined) result.color = color
      if (key === 'fill') result.fill = 'tint'
      if (key === 'color') result.textColor = color
    } else if (key === 'font-weight' && (value === 'bold' || value === '700')) result.bold = true
    else if (key === 'font-size' && /^\d{1,2}(?:px)?$/.test(value)) result.fontSize = Math.max(8, Number.parseInt(value, 10))
    else reject(`Unsupported Mermaid style on line ${line}`)
  }
  return result
}

function sectionDefinition(declaration: string, line: number): Omit<Section, 'parent'> {
  const bracketed = /^([A-Za-z0-9_]{1,100})\s*\[\s*("(?:\\.|[^"\\])*"|[^\]]+)\s*\]$/.exec(declaration)
  if (bracketed) return { id: bracketed[1], title: decodeLabel(bracketed[2].trim().replace(/^"|"$/g, '')) }
  const title = decodeLabel(declaration.replace(/^"|"$/g, ''))
  const id = identifier.test(declaration) ? declaration : title.replace(/[^A-Za-z0-9_]+/g, '_').slice(0, 90) || `section_${line}`
  if (!title || title.length > 300) reject(`Invalid Mermaid subgraph title on line ${line}`)
  return { id, title }
}

export function importMermaidDiagram(source: unknown, options: MermaidImportOptions = {}): { objects: CanvasObject[]; refs: Record<string, string> } {
  if (typeof source !== 'string' || source.length > MAX_MERMAID_SOURCE) reject(`Expected Mermaid source up to ${MAX_MERMAID_SOURCE} characters`)
  const { layout = 'layered', coordinates } = options
  if (!['layered', 'grid', 'none'].includes(layout)) reject('Invalid Mermaid layout')
  if (coordinates !== undefined && (!coordinates || typeof coordinates !== 'object' || Array.isArray(coordinates) || layout !== 'none')) reject('Mermaid coordinates require layout none')
  const [header, ...body] = statements(source)
  const direction = /^(?:flowchart|graph)(?:\s+(TB|TD|BT|LR|RL))?$/.exec(header?.text ?? '')
  if (!direction) reject('Expected a Mermaid flowchart or graph header')
  const nodes = new Map<string, Node>(), edges: Edge[] = [], sections = new Map<string, Section>()
  const memberships = new Map<string, string>(), stack: string[] = []
  const classes = new Map<string, ColorStyle>(), assigned = new Map<string, string[]>(), styles = new Map<string, ColorStyle>()
  const addClass = (id: string, names: string[]) => assigned.set(id, [...(assigned.get(id) ?? []), ...names])
  for (const { text, line } of body) {
    const scope = stack.at(-1)
    if (text.startsWith('subgraph ')) {
      const section = sectionDefinition(text.slice(9).trim(), line)
      if (sections.has(section.id) || nodes.has(section.id) || stack.length >= 8 || sections.size >= 100) reject(`Invalid or duplicate Mermaid subgraph on line ${line}`)
      sections.set(section.id, { ...section, parent: scope })
      stack.push(section.id)
      continue
    }
    if (text === 'end') {
      if (!stack.pop()) reject(`Unexpected Mermaid end on line ${line}`)
      continue
    }
    const directive = /^(direction|classDef|class|style)\s+(.+)$/.exec(text)
    if (directive) {
      const [, kind, definition] = directive
      if (kind === 'direction') {
        if (!scope || !directionName.test(definition)) reject(`Invalid Mermaid direction on line ${line}`)
        sections.get(scope)!.direction = definition as LayoutDirection
        continue
      }
      const match = /^(\S+)\s+(.+)$/.exec(definition)
      if (!match) reject(`Invalid Mermaid ${kind} on line ${line}`)
      const [, names, value] = match
      const ids = names.split(',')
      if (!ids.every(id => identifier.test(id))) reject(`Invalid Mermaid identifier on line ${line}`)
      if (kind === 'class') {
        const names = value.split(',').map(name => name.trim())
        if (!names.every(name => identifier.test(name))) reject(`Invalid Mermaid class on line ${line}`)
        for (const id of ids) addClass(id, names)
      } else {
        const target = kind === 'classDef' ? classes : styles
        const style = readStyle(value, line)
        for (const id of ids) target.set(id, { ...target.get(id), ...style })
      }
      continue
    }
    const readNode = (text: string, first = false) => {
      const id = /^[A-Za-z0-9_]+/.exec(text)?.[0]
      const existing = id && nodes.has(id)
      const node = nodeAt(text, line, nodes)
      if (sections.has(node.id)) reject(`Section IDs cannot be connector endpoints on line ${line}`)
      if (scope && (!existing || node.labeled || first && !node.rest)) memberships.set(node.id, scope)
      const inline = /^:::([A-Za-z0-9_]+)/.exec(node.rest)
      if (inline) { addClass(node.id, [inline[1]]); node.rest = node.rest.slice(inline[0].length).trimStart() }
      return node
    }
    let from = readNode(text, true)
    while (from.rest) {
      const operator = operators.exec(from.rest)?.[1]
      if (!operator) reject(`Unsupported Mermaid flowchart syntax on line ${line}`)
      let tail = from.rest.slice(operator.length).trimStart()
      const match = /^\|(?:"((?:\\.|[^"\\])*)"|([^|"\n]*))\|/.exec(tail)
      const raw = match?.[1] ?? match?.[2]
      const label = raw === undefined ? undefined : decodeLabel(raw)
      if (label && label.length > 120) reject(`Edge label exceeds 120 characters on line ${line}`)
      if (match) tail = tail.slice(match[0].length).trimStart()
      const to = readNode(tail)
      edges.push({ from: from.id, to: to.id, operator, label })
      if (edges.length > MAX_EDGES) reject(`A Mermaid flowchart can contain up to ${MAX_EDGES} edges`)
      from = to
    }
    if (nodes.size > MAX_NODES) reject(`A Mermaid flowchart can contain up to ${MAX_NODES} nodes`)
  }
  if (stack.length) reject('Unclosed Mermaid subgraph')
  if (!nodes.size) reject('The Mermaid flowchart has no nodes')
  for (const id of [...styles.keys(), ...assigned.keys()]) if (!nodes.has(id) && !sections.has(id)) reject(`Unknown Mermaid style target ${id}`)
  for (const id of Object.keys(coordinates ?? {})) if (!nodes.has(id)) reject(`Unknown Mermaid coordinate target ${id}`)
  const styleOf = (id: string) => {
    const defaults = classes.get('default')
    const named = (assigned.get(id) ?? []).map(name => classes.get(name) ?? reject(`Unknown Mermaid class ${name}`))
    return Object.assign({}, defaults, ...named, styles.get(id)) as ColorStyle
  }
  const boxes = new Map<string, ShapeObject>()
  for (const [id, node] of nodes) {
    const style = styleOf(id), fontSize = style.fontSize ?? 14
    const point = coordinates && Object.hasOwn(coordinates, id) ? coordinates[id] : undefined
    if (layout === 'none' && (!point || ![point.x, point.y].every(n => Number.isFinite(n) && Math.abs(n) <= MAX_COORD))) {
      reject(`Expected valid coordinates for Mermaid node ${id}`)
    }
    boxes.set(id, { ...node, ...measureLayoutLabel(node.text, fontSize, node.shape === 'rect' ? 32 : 78, [NODE_WIDTH, NODE_HEIGHT]), id: newObjectId(), type: 'shape',
      color: node.shape === 'diamond' ? 'orange' : 'blue', fill: 'tint', ...style, fontSize, x: point?.x ?? 0, y: point?.y ?? 0 })
  }
  const connectors = edges.map(({ from, to, operator, label }): ConnectorObject => {
    const start = boxes.get(from)!, end = boxes.get(to)!, self = start === end
    return {
      id: newObjectId(), type: 'connector', route: self || layout === 'none' ? 'curve' : 'orthogonal', color: 'default',
      from: { id: start.id, x: start.x + start.w / 2, y: start.y + start.h / 2, ...(self ? { anchor: { u: 1, v: 0.3 } } : {}) },
      to: { id: end.id, x: end.x + end.w / 2, y: end.y + end.h / 2, ...(self ? { anchor: { u: 1, v: 0.7 } } : {}) },
      ...(self ? { bend: { dx: 70, dy: 0 } } : {}), ...(label ? { label } : {}),
      ...(operator === '-.->' ? { strokeStyle: 'dotted' } : {}), ...(operator === '==>' ? { strokeWidth: 4 } : {}),
      endArrow: operator !== '---', ...(operator === '<-->' ? { startArrow: true } : {}),
    }
  })
  const sectionById = new Map([...memberships].map(([id, group]) => [boxes.get(id)!.id, group]))
  const boardDirection = (direction[1] ?? 'TD') as LayoutDirection
  let objects = layoutCanvasObjects([...boxes.values(), ...connectors], { layout, direction: boardDirection, sectionById })
  if (layout === 'layered' && [...sections.values()].some(section => section.direction)) {
    objects = applySectionDirections(objects, sections, sectionById, boardDirection)
  }
  const sectionsOut = createSections(sections, sectionById, objects, styleOf)
  const refs = Object.fromEntries([...boxes, ...sectionsOut].map(([key, object]) => [key, object.id]))
  return { refs, objects: [...sectionsOut.values(), ...objects] }
}

function applySectionDirections(objects: CanvasObject[], sections: Map<string, Section>, membership: Map<string, string>, direction: LayoutDirection): CanvasObject[] {
  const headings = new Map<string, LayoutDirection>()
  const overallHorizontal = direction === 'LR' || direction === 'RL'
  const belongs = (id: string, sectionId: string) => {
    for (let scope = membership.get(id); scope; scope = sections.get(scope)?.parent) if (scope === sectionId) return true
    return false
  }
  const cross = overallHorizontal ? 'y' : 'x', length = overallHorizontal ? 'h' : 'w'
  for (const [id, section] of sections) {
    if (!section.direction) continue
    const boxes = objects.filter(isBox).filter(object => belongs(object.id, id))
    if (!boxes.length) continue
    const ids = new Set(boxes.map(object => object.id))
    const edges = objects.filter(object => object.type === 'connector' && ids.has(object.from.id ?? '') && ids.has(object.to.id ?? ''))
    const changed = layoutCanvasObjects([...boxes, ...edges], { direction: section.direction, sectionById: membership }).filter(isBox)
    const before = unionRects(boxes)!, after = unionRects(changed)!
    const bounds = { ...after, x: before.x, y: before.y }
    const other = objects.filter(isBox).filter(object => !ids.has(object.id))
    for (let i = 0; i <= other.length; i++) {
      const padded = { x: bounds.x - 90, y: bounds.y - 90, w: bounds.w + 180, h: bounds.h + 180 }
      const overlap = other.filter(object => rectsIntersect(padded, object))
      if (!overlap.length) break
      bounds[cross] = Math.max(...overlap.map(object => object[cross] + object[length])) + 100
    }
    const moved = new Map(changed.map(object => [object.id, { ...object, x: object.x + bounds.x - after.x, y: object.y + bounds.y - after.y }]))
    for (const box of boxes) headings.set(box.id, section.direction)
    objects = objects.map(object => moved.get(object.id) ?? object)
  }
  return routeLayoutConnectors(objects, direction, headings)
}

function createSections(sections: Map<string, Section>, membership: Map<string, string>, objects: CanvasObject[], styleOf: (id: string) => ColorStyle) {
  const result = new Map<string, SectionObject>(), lookup = new Map(objects.map(object => [object.id, object]))
  let empty = 0
  const firstFree = Math.max(0, ...objects.map(object => objectBounds(object, id => lookup.get(id)).x + objectBounds(object, id => lookup.get(id)).w)) + 160
  for (const [key, section] of [...sections].reverse()) {
    const children = [...result].filter(([id]) => sections.get(id)?.parent === key).map(([, object]) => object)
    const members = objects.filter(object => membership.get(object.id) === key ||
      object.type === 'connector' && object.from.id && object.to.id && membership.get(object.from.id) === key && membership.get(object.to.id) === key)
    const area = unionRects([...children, ...members].map(object => objectExportBounds(object, id => lookup.get(id))))
      ?? { x: firstFree + 350 * empty++, y: 0, w: 180, h: 100 }
    result.set(key, { id: newObjectId(), type: 'section', title: section.title, color: styleOf(key).color ?? 'gray',
      x: area.x - 42, y: area.y - 42, w: area.w + 84, h: area.h + 84 })
  }
  return new Map([...result].reverse())
}

export function importMermaidFlowchart(source: unknown): CanvasObject[] {
  return importMermaidDiagram(source).objects
}

export function placeMermaidObjects(canvas: CanvasData, additions: CanvasObject[]): CanvasObject[] {
  const { objects } = normalizeCanvas(canvas).data
  const lookup = new Map(objects.map(object => [object.id, object]))
  const incomingLookup = new Map(additions.map(object => [object.id, object]))
  const bounds = additions.map(object => objectBounds(object, id => incomingLookup.get(id)))
  const top = Math.min(...bounds.map(bound => bound.y))
  const bottom = Math.max(...bounds.map(bound => bound.y + bound.h))
  const existingBottom = objects.reduce((lowest, object) => {
    const bound = objectBounds(object, id => lookup.get(id))
    const bottom = bound.y + bound.h
    return Number.isFinite(bottom) ? Math.max(lowest, bottom) : lowest
  }, -GAP)
  const dy = Math.max(0, existingBottom + GAP - top)
  if (canvas.objects.length + additions.length > MAX_OBJECTS || bottom + dy > MAX_COORD) {
    throw Object.assign(new Error('The whiteboard has no room for this Mermaid flowchart'), { status: 409, code: 'CANVAS_FULL' })
  }
  return additions.map(object => object.type === 'connector'
    ? { ...object, from: { ...object.from, y: object.from.y + dy }, to: { ...object.to, y: object.to.y + dy } }
    : { ...object, y: object.y + dy })
}
