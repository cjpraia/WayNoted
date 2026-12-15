import { center, connectorGeometry, geometryPolyline, midpointOf, rectsIntersect, type Rect } from './geometry.ts'
import { isBox, type BoxObject, type CanvasObject, type ConnectorObject, type Side } from './model.ts'

export type AgentLayout = 'layered' | 'grid' | 'none'
export type LayoutDirection = 'TB' | 'TD' | 'BT' | 'LR' | 'RL'
export interface LayoutOptions {
  layout?: AgentLayout
  direction?: LayoutDirection
  sectionById?: ReadonlyMap<string, string>
}

const LAYER_GAP = 160
const LANE_GAP = 70
const SECTION_GAP = 180

export function measureLayoutLabel(text: string, fontSize: number, padding: number, minimum: [number, number]) {
  const lines = text.split('\n')
  const charWidth = fontSize * 0.67
  const chars = Math.max(...lines.map(line => [...line].length))
  const limit = Math.max(12, Math.floor(430 / charWidth))
  const rows = lines.reduce((count, line) => count + Math.max(1, Math.ceil([...line].length / limit)), 0)
  return { w: Math.max(minimum[0], Math.min(chars, limit) * charWidth + padding), h: Math.max(minimum[1], rows * fontSize * 1.4 + padding) }
}

function ranksOf(boxes: BoxObject[], edges: ConnectorObject[]) {
  const pending = new Set(boxes.map(box => box.id))
  const degree = new Map<string, number>(), ranks = new Map<string, number>(), outgoing = new Map<string, string[]>()
  for (const { from, to } of edges) {
    if (!from.id || !to.id || from.id === to.id || !pending.has(from.id) || !pending.has(to.id)) continue
    degree.set(to.id, (degree.get(to.id) ?? 0) + 1)
    const neighbors = outgoing.get(from.id) ?? []
    neighbors.push(to.id)
    outgoing.set(from.id, neighbors)
  }
  const rows: string[][] = []
  while (pending.size) {
    const id = [...pending].find(id => !degree.get(id)) ?? pending.values().next().value!
    pending.delete(id)
    const rank = ranks.get(id) ?? 0
    const row = rows[rank] ??= []
    row.push(id)
    for (const to of outgoing.get(id) ?? []) {
      if (!pending.has(to)) continue
      degree.set(to, (degree.get(to) ?? 0) - 1)
      ranks.set(to, Math.max(rank + 1, ranks.get(to) ?? 0))
    }
  }
  return rows
}

function orderRows(rows: string[][], edges: ConnectorObject[], sectionById?: ReadonlyMap<string, string>) {
  const byId = new Map(rows.flatMap((row, index) => row.map(id => [id, index] as const)))
  const before = new Map<string, string[]>(), after = new Map<string, string[]>()
  const links: [string, string][] = []
  for (const { from, to } of edges) {
    if (!from.id || !to.id) continue
    const a = byId.get(from.id), b = byId.get(to.id)
    if (a === undefined || b === undefined || a === b) continue
    const [first, last] = a < b ? [from.id, to.id] : [to.id, from.id]
    links.push([first, last])
    before.set(last, [...(before.get(last) ?? []), first])
    after.set(first, [...(after.get(first) ?? []), last])
  }
  const laneIndexes = (rows: string[][]) => new Map(rows.flatMap(row => row.map((id, index) => [id, index] as const)))
  const crosses = (candidate: string[][]) => {
    const lanes = laneIndexes(candidate)
    let count = 0
    for (let i = 0; i < links.length; i++) {
      const [a, b] = links[i]
      for (let j = i + 1; j < links.length; j++) {
        const [c, d] = links[j]
        if (byId.get(a) === byId.get(c) && byId.get(b) === byId.get(d) &&
            (lanes.get(a)! - lanes.get(c)!) * (lanes.get(b)! - lanes.get(d)!) < 0) count++
      }
    }
    return count
  }
  const groupOrder = new Map<string, number>()
  for (const row of rows) for (const id of row) {
    const group = sectionById?.get(id) ?? ''
    if (!groupOrder.has(group)) groupOrder.set(group, groupOrder.size)
  }
  const groupRank = (id: string) => groupOrder.get(sectionById?.get(id) ?? '')!
  let best = rows.map(row => [...row].sort((a, b) => groupRank(a) - groupRank(b)))
  let score = crosses(best)
  const candidate = best.map(row => [...row])
  for (let pass = 0; pass < 6 && score; pass++) {
    const forward = pass % 2 === 0
    const neighbors = forward ? before : after
    for (let index = forward ? 1 : rows.length - 2; index >= 0 && index < rows.length; index += forward ? 1 : -1) {
      const lanes = laneIndexes(candidate)
      const barycenter = (id: string) => {
        const other = neighbors.get(id)
        return other?.length ? other.reduce((sum, id) => sum + lanes.get(id)!, 0) / other.length : lanes.get(id)!
      }
      candidate[index].sort((a, b) => groupRank(a) - groupRank(b) || barycenter(a) - barycenter(b))
    }
    const next = crosses(candidate)
    if (next < score) { best = candidate.map(row => [...row]); score = next }
  }
  return best
}

function connectorRoute(edge: ConnectorObject, byId: Map<string, BoxObject>, horizontal: boolean, obstacles: readonly Rect[], labels: Rect[]): ConnectorObject {
  const source = edge.from.id && byId.get(edge.from.id), target = edge.to.id && byId.get(edge.to.id)
  if (!source || !target || source === target || edge.locked) return edge
  const a = center(source), b = center(target)
  const primary = horizontal ? b.x - a.x : b.y - a.y
  const across = horizontal ? b.y - a.y : b.x - a.x
  const near = Math.abs(primary) < (horizontal ? source.w + target.w : source.h + target.h) / 2
  const useHorizontal = near ? !horizontal : horizontal
  const forward = (near ? across : primary) >= 0
  const start: Side = useHorizontal ? forward ? 'right' : 'left' : forward ? 'bottom' : 'top'
  const end: Side = useHorizontal ? forward ? 'left' : 'right' : forward ? 'top' : 'bottom'
  const route: ConnectorObject = { ...edge, route: 'orthogonal', from: { id: source.id, ...a, side: start }, to: { id: target.id, ...b, side: end } }
  const rest = obstacles.filter(o => o !== source && o !== target)
  let best = route, bestScore = Infinity, bestLabel: Rect | undefined
  const aligned = Math.abs(useHorizontal ? b.y - a.y : b.x - a.x) < 1
  const offsetX = aligned ? !useHorizontal : useHorizontal
  for (const amount of [0, 24, -24, 48, -48, 72, -72, 110, -110, 170, -170, 250, -250, 380, -380]) {
    const candidate = { ...route, bend: amount ? { dx: offsetX ? amount : 0, dy: offsetX ? 0 : amount } : undefined }
    const points = geometryPolyline(connectorGeometry(candidate, id => byId.get(id)))
    let score = 0
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1], q = points[i]
      const bounds = { x: Math.min(p.x, q.x) - 4, y: Math.min(p.y, q.y) - 4, w: Math.abs(p.x - q.x) + 8, h: Math.abs(p.y - q.y) + 8 }
      for (const obstacle of rest) if (rectsIntersect(bounds, obstacle)) score += 10
    }
    const width = Math.min(260, (edge.label?.length ?? 0) * 8 + 20)
    const avoid = [...obstacles, ...labels]
    let routeBest = Infinity
    for (const fraction of edge.label ? [0.5, 0.38, 0.62, 0.29, 0.71, 0.2, 0.8, 0.12, 0.88] : [0.5]) {
      const middle = midpointOf(points, fraction)
      const label = edge.label ? { x: middle.x - width / 2, y: middle.y - 13, w: width, h: 26 } : undefined
      const conflicts = label ? avoid.reduce((sum, obstacle) => sum + (rectsIntersect(label, obstacle) ? 4 : 0), 0) : 0
      if (score + conflicts < bestScore) {
        best = { ...candidate, labelPosition: edge.label && fraction !== 0.5 ? fraction : undefined }
        bestScore = score + conflicts
        bestLabel = label
      }
      routeBest = Math.min(routeBest, conflicts)
      if (!conflicts) break
    }
    if (!(score + routeBest)) break
  }
  if (bestLabel) labels.push(bestLabel)
  return best
}

export function layoutCanvasObjects(objects: CanvasObject[], { layout = 'layered', direction = 'TB', sectionById }: LayoutOptions = {}): CanvasObject[] {
  if (layout === 'none') return objects
  const boxes = objects.filter(isBox).filter(box => box.type !== 'section' && !box.hidden && !box.locked)
  if (!boxes.length) return objects
  const connectors = objects.filter((object): object is ConnectorObject => object.type === 'connector' && !object.hidden)
  const horizontal = direction === 'LR' || direction === 'RL'
  const reverse = direction === 'RL' || direction === 'BT'
  const rows = layout === 'layered' ? orderRows(ranksOf(boxes, connectors), connectors, sectionById) : []
  const gridWidth = Math.ceil(Math.sqrt(boxes.length))
  if (layout === 'grid') for (let i = 0; i < boxes.length; i += gridWidth) rows.push(boxes.slice(i, i + gridWidth).map(box => box.id))
  if (reverse) rows.reverse()
  const byId = new Map(boxes.map(box => [box.id, box]))
  const laneSize = (id: string) => horizontal ? byId.get(id)!.h : byId.get(id)!.w
  const groups = [...new Set(boxes.map(box => sectionById?.get(box.id) ?? ''))]
  const lanes = groups.map(group => {
    const members = rows.map(row => row.filter(id => (sectionById?.get(id) ?? '') === group))
    const widths = members.map(row => row.reduce((sum, id, index) => sum + laneSize(id) + (index ? LANE_GAP : 0), 0))
    return { members, widths, width: Math.max(...widths) }
  })
  const placements = new Map<string, BoxObject>()
  let offset = 0
  for (const [index, row] of rows.entries()) {
    const depth = Math.max(...row.map(id => horizontal ? byId.get(id)!.w : byId.get(id)!.h))
    let base = 0
    for (const lane of lanes) {
      let across = base + (lane.width - lane.widths[index]) / 2
      for (const id of lane.members[index]) {
        const box = byId.get(id)!
        const along = offset + (depth - (horizontal ? box.w : box.h)) / 2
        placements.set(id, { ...box, x: horizontal ? along : across, y: horizontal ? across : along })
        across += laneSize(id) + LANE_GAP
      }
      base += lane.width + SECTION_GAP
    }
    offset += depth + LAYER_GAP
  }
  return routeLayoutConnectors(objects.map(object => placements.get(object.id) ?? object), direction)
}

export function routeLayoutConnectors(objects: CanvasObject[], direction: LayoutDirection, byBoxDirection?: ReadonlyMap<string, LayoutDirection>): CanvasObject[] {
  const obstacles = objects.filter(isBox).filter(object => object.type !== 'section' && !object.hidden)
  const byId = new Map(obstacles.map(object => [object.id, object]))
  const labels: Rect[] = []
  return objects.map(object => {
    if (object.type !== 'connector' || object.hidden) return object
    const from = object.from.id && byBoxDirection?.get(object.from.id)
    const to = object.to.id && byBoxDirection?.get(object.to.id)
    const heading = from && from === to ? from : direction
    return connectorRoute(object, byId, heading === 'LR' || heading === 'RL', obstacles, labels)
  })
}
