import { DEFAULT_SIZE, MAX_COORD, MAX_OBJECTS, normalizeCanvas, newObjectId, type CanvasData, type CanvasObject, type ConnectorObject, type ShapeObject } from './model.ts'
import { objectBounds } from './geometry.ts'

export const MAX_MERMAID_SOURCE = 10_000
const MAX_NODES = 100
const MAX_EDGES = 200
const GAP = 96
const [NODE_WIDTH, NODE_HEIGHT] = DEFAULT_SIZE.shape

type Node = Pick<ShapeObject, 'shape' | 'text' | 'radius'>
type Edge = { from: string; to: string; operator: string; label?: string }

function reject(message: string): never {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_MERMAID' })
}

// Import the flowchart subset directly as native objects. Label contents are plain text.
const label = (closing: string) => `(?:"([^"\\n]*)"|([^${closing}"\\n]*))`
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
    const text = (match[1] ?? match[2]).trim()
    if (!text || text.length > 200) reject(`Expected a node label of 1 to 200 characters on line ${line}`)
    nodes.set(id, { text, ...definition })
    return { id, rest: rest.slice(match[0].length).trimStart() }
  }
  if (!nodes.has(id)) nodes.set(id, { text: id, shape: 'rect' })
  return { id, rest: rest.trimStart() }
}

export function importMermaidFlowchart(source: unknown): CanvasObject[] {
  if (typeof source !== 'string' || source.length > MAX_MERMAID_SOURCE) reject(`Expected Mermaid source up to ${MAX_MERMAID_SOURCE} characters`)
  const [header, ...body] = statements(source)
  const direction = /^(?:flowchart|graph)\s+(TB|TD|BT|LR|RL)$/.exec(header?.text ?? '')?.[1]
  if (!direction) reject('Expected a Mermaid flowchart header (flowchart or graph, followed by TB, TD, BT, LR, or RL)')
  const nodes = new Map<string, Node>(), edges: Edge[] = []
  for (const { text, line } of body) {
    let from = nodeAt(text, line, nodes)
    while (from.rest) {
      const operator = operators.exec(from.rest)?.[1]
      if (!operator) reject(`Unsupported Mermaid flowchart syntax on line ${line}`)
      let tail = from.rest.slice(operator.length).trimStart()
      const match = /^\|(?:"([^"\n]*)"|([^|"\n]*))\|/.exec(tail)
      const label = (match?.[1] ?? match?.[2])?.trim()
      if (label && label.length > 120) reject(`Edge label exceeds 120 characters on line ${line}`)
      if (match) tail = tail.slice(match[0].length).trimStart()
      const to = nodeAt(tail, line, nodes)
      edges.push({ from: from.id, to: to.id, operator, label })
      if (edges.length > MAX_EDGES) reject(`A Mermaid flowchart can contain up to ${MAX_EDGES} edges`)
      from = to
    }
    if (nodes.size > MAX_NODES) reject(`A Mermaid flowchart can contain up to ${MAX_NODES} nodes`)
  }
  if (!nodes.size) reject('The Mermaid flowchart has no nodes')

  // Layer the directed graph. If a cycle blocks the queue, break it at the first remaining node.
  const pending = new Set(nodes.keys()), incoming = new Map<string, number>(), ranks = new Map<string, number>()
  const outgoing = new Map<string, string[]>()
  for (const { from, to } of edges) {
    if (from === to) continue
    incoming.set(to, (incoming.get(to) ?? 0) + 1)
    outgoing.set(from, [...(outgoing.get(from) ?? []), to])
  }
  const rows: string[][] = []
  while (pending.size) {
    const id = [...pending].find(id => !incoming.get(id)) ?? [...pending][0]
    pending.delete(id)
    const rank = ranks.get(id) ?? 0
    const row = rows[rank] ??= []
    row.push(id)
    for (const to of outgoing.get(id) ?? []) if (pending.has(to)) {
      incoming.set(to, (incoming.get(to) ?? 0) - 1)
      ranks.set(to, Math.max(ranks.get(to) ?? 0, rank + 1))
    }
  }
  const horizontal = direction === 'LR' || direction === 'RL'
  if (direction === 'RL' || direction === 'BT') rows.reverse()
  const laneCount = Math.max(...rows.map(row => row.length))
  const boxes = new Map<string, ShapeObject>()
  rows.forEach((row, rank) => row.forEach((id, index) => {
    const lane = index + (laneCount - row.length) / 2
    const node = nodes.get(id)!
    boxes.set(id, {
      ...node, id: newObjectId(), type: 'shape', color: node.shape === 'diamond' ? 'orange' : 'blue', fill: 'tint',
      x: (horizontal ? rank : lane) * (NODE_WIDTH + GAP), y: (horizontal ? lane : rank) * (NODE_HEIGHT + GAP),
      w: NODE_WIDTH, h: NODE_HEIGHT, fontSize: 14,
    })
  }))
  const connectors = edges.map(({ from, to, operator, label }): ConnectorObject => {
    const start = boxes.get(from)!, end = boxes.get(to)!
    const self = start === end
    return {
      id: newObjectId(), type: 'connector', route: 'curve', color: 'default',
      from: { id: start.id, x: start.x + start.w / 2, y: start.y + start.h / 2, ...(self ? { anchor: { u: 1, v: 0.3 } } : {}) },
      to: { id: end.id, x: end.x + end.w / 2, y: end.y + end.h / 2, ...(self ? { anchor: { u: 1, v: 0.7 } } : {}) },
      ...(self ? { bend: { dx: 70, dy: 0 } } : {}), ...(label ? { label } : {}),
      ...(operator === '-.->' ? { strokeStyle: 'dotted' } : {}), ...(operator === '==>' ? { strokeWidth: 4 } : {}),
      endArrow: operator !== '---', ...(operator === '<-->' ? { startArrow: true } : {}),
    }
  })
  return [...boxes.values(), ...connectors]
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
