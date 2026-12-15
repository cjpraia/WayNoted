import test from 'node:test'
import assert from 'node:assert/strict'
import { importMermaidDiagram } from '../src/canvas/mermaidImport.ts'
import { connectorGeometry, containsRect, geometryPolyline, midpointOf, rectsIntersect, segmentsIntersect } from '../src/canvas/geometry.ts'
import { layoutCanvasObjects } from '../src/canvas/agentLayout.ts'
import { type CanvasObject, type ConnectorObject, type ShapeObject } from '../src/canvas/model.ts'

test('imports nested Mermaid sections, direction, class colors, styles and Unicode labels', () => {
  const result = importMermaidDiagram(String.raw`flowchart TB
    subgraph Outer["Aplicação"]
      subgraph Inner["Camada de entrada"]
        direction LR
        A["O agente disse \"Olá\""]:::input -->|Já chegou| B{Validação}
      end
    end
    B --> C["Primeira linha<br/>Segunda linha"]
    classDef input fill:#e1f3e6,stroke:#448361,font-weight:bold
    style B fill:#e3eefb
    style Outer stroke:#9065b0
  `)
  assert.deepEqual(Object.keys(result.refs).sort(), ['A', 'B', 'C', 'Inner', 'Outer'])
  const get = (id: string) => result.objects.find(object => object.id === result.refs[id])
  const a = get('A'), b = get('B'), c = get('C'), inner = get('Inner'), outer = get('Outer')
  assert.ok(a?.type === 'shape' && b?.type === 'shape' && c?.type === 'shape' && inner?.type === 'section' && outer?.type === 'section')
  assert.equal(a.text, 'O agente disse "Olá"')
  assert.equal(a.bold, true)
  assert.equal(a.color, 'green')
  assert.equal(b.color, 'blue')
  assert.equal(c.text, 'Primeira linha\nSegunda linha')
  assert.equal(outer.color, 'purple')
  assert.ok(containsRect(outer, inner) && containsRect(inner, a) && containsRect(inner, b))
  assert.ok(b.x > a.x && a.y === b.y)
  const edge = result.objects.find(object => object.type === 'connector' && object.label === 'Já chegou')
  assert.ok(edge?.type === 'connector' && edge.from.id === a.id && edge.to.id === b.id)
})

test('manual Mermaid layout preserves coordinates and grows shapes with text', () => {
  const result = importMermaidDiagram(`flowchart LR
    A["${'Texto longo '.repeat(60)}"] --> B[Curto]`, { layout: 'none', coordinates: { A: { x: -180, y: 400 }, B: { x: 300, y: 400 } } })
  const a = result.objects.find(object => object.id === result.refs.A)
  const b = result.objects.find(object => object.id === result.refs.B)
  assert.ok(a?.type === 'shape' && b?.type === 'shape')
  assert.deepEqual({ x: a.x, y: a.y }, { x: -180, y: 400 })
  assert.ok(a.w > b.w && a.h > b.h)
  assert.throws(() => importMermaidDiagram('graph TB; A', { layout: 'none' }), { code: 'INVALID_MERMAID' })
})

function crossings(objects: CanvasObject[]) {
  const lookup = new Map(objects.map(object => [object.id, object]))
  const paths = objects.filter((object): object is ConnectorObject => object.type === 'connector').map(edge => ({
    edge, points: geometryPolyline(connectorGeometry(edge, id => lookup.get(id))),
  }))
  let total = 0
  for (const [i, { edge, points }] of paths.entries()) for (const other of paths.slice(i + 1)) {
    if ([edge.from.id, edge.to.id].some(id => id === other.edge.from.id || id === other.edge.to.id)) continue
    if (points.slice(1).some((p, j) => other.points.slice(1).some((q, k) => segmentsIntersect(points[j], p, other.points[k], q)))) total++
  }
  return total
}

test('layered ordering lowers crossing count against insertion-order rows on a 20-node hub graph', () => {
  const rows = [
    ['a', 'b', 'c', 'd'],
    ['d1', 'c1', 'b1', 'a1', 'd2', 'c2', 'b2', 'a2', 'd3', 'c3', 'b3', 'a3'],
    ['hub'], ['out1', 'out2', 'out3'],
  ]
  const boxes: ShapeObject[] = rows.flatMap((row, rank) => row.map((id, index) =>
    ({ id, type: 'shape', shape: 'rect', fill: 'tint', color: 'blue', text: id, w: 180, h: 120, x: rank * 276, y: (index + (12 - row.length) / 2) * 216 })))
  const byId = new Map(boxes.map(box => [box.id, box]))
  const pairs = rows[1].flatMap(id => [[id[0], id], [id, 'hub']]).concat(rows[3].map(id => ['hub', id]))
  const toEnd = (id: string) => ({ id, x: byId.get(id)!.x + 90, y: byId.get(id)!.y + 60 })
  const connectors: ConnectorObject[] = pairs.map(([from, to], i) => ({ id: 'e' + i, type: 'connector', color: 'default', from: toEnd(from), to: toEnd(to), route: 'curve' }))
  const baseline = crossings([...boxes, ...connectors])
  const laidOut = layoutCanvasObjects([...boxes, ...connectors], { direction: 'LR' })
  assert.ok(baseline > 0)
  const after = crossings(laidOut)
  assert.ok(after < baseline, `layout has ${after} crossings versus baseline ${baseline}`)
})

test('orthogonal routing detours around intermediate shapes and separates parallel edge labels', () => {
  const { objects, refs } = importMermaidDiagram(`flowchart LR
    A --> B --> C
    A -->|sim| C
    A -->|não| C
  `)
  const lookup = new Map(objects.map(object => [object.id, object]))
  const b = lookup.get(refs.B)
  assert.ok(b?.type === 'shape')
  const labels = objects.filter((object): object is ConnectorObject => object.type === 'connector' && !!object.label).map(edge => {
    assert.equal(edge.route, 'orthogonal')
    const path = geometryPolyline(connectorGeometry(edge, id => lookup.get(id)))
    for (const [i, from] of path.slice(0, -1).entries()) {
      const to = path[i + 1]
      assert.ok(!rectsIntersect(b, { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.abs(to.x - from.x), h: Math.abs(to.y - from.y) }))
    }
    const p = midpointOf(path, edge.labelPosition)
    return { x: p.x - 20, y: p.y - 11, w: 40, h: 22 }
  })
  assert.equal(labels.length, 2)
  assert.ok(!rectsIntersect(labels[0], labels[1]))
})
