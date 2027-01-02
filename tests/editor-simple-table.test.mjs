import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'Node', 'Text', 'Element', 'HTMLElement', 'SVGElement', 'CSSStyleSheet', 'HTMLDivElement', 'DocumentFragment', 'DOMParser', 'MutationObserver', 'DOMRect', 'Range', 'ShadowRoot', 'KeyboardEvent', 'Event']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? window : window[key] })
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window)
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })

const { BlockNoteEditor, getNodeById } = await import('@blocknote/core')
const { CellSelection, TableMap, selectedRect } = await import('prosemirror-tables')
const { undo } = await import('prosemirror-history')
const { TextSelection } = await import('prosemirror-state')
const { canSortTable, deleteTableRange, sortTableRows, tableDeletionDetails } = await import('../src/components/page/simpleTable/actions.ts')

function tableBlock(rows, options = {}, id = 'table') {
  return { id, type: 'table', content: { type: 'tableContent', rows: rows.map(cells => ({ cells })), ...options } }
}

function boot(t, ...blocks) {
  const editor = BlockNoteEditor.create({ initialContent: blocks, tables: { headers: true, splitCells: true } })
  const host = document.body.appendChild(document.createElement('div'))
  editor.mount(host)
  t.after(() => { editor.unmount(); host.remove() })
  return editor
}

function tableInfo(editor, id = 'table') {
  const { node, posBeforeNode } = getNodeById(id, editor.prosemirrorState.doc)
  const table = node.firstChild
  return { table, start: posBeforeNode + 2, map: TableMap.get(table) }
}

function cellPos({ start, map }, row, column) {
  return start + map.map[row * map.width + column]
}

function selectCells(editor, from, to, id) {
  const info = tableInfo(editor, id)
  editor.transact(tr => tr.setSelection(CellSelection.create(tr.doc, cellPos(info, ...from), cellPos(info, ...to))))
}

function values(editor, id = 'table') {
  const { table } = tableInfo(editor, id)
  return table.content.content.map(row => row.content.content.map(cell => cell.textContent))
}

const target = (row, cell, blockId = 'table') => ({ blockId, row, cell })
const letters = [['A1', 'B1', 'C1', 'D1'], ['A2', 'B2', 'C2', 'D2'], ['A3', 'B3', 'C3', 'D3'], ['A4', 'B4', 'C4', 'D4']]
const rich = [{ type: 'text', text: 'Bruno ', styles: { bold: true } }, { type: 'link', href: 'https://example.com', content: [{ type: 'text', text: 'Lima', styles: { italic: true } }] }]

test('exclui as linhas da CellSelection em uma ação e desfaz a seleção inteira', t => {
  const editor = boot(t, tableBlock(letters))
  selectCells(editor, [2, 2], [1, 1])
  assert.deepEqual(tableDeletionDetails(editor.prosemirrorState, target(2, 0), 'row'), { count: 2, allowed: true })
  assert.equal(editor.exec(deleteTableRange(target(2, 0), 'row')), true)
  assert.deepEqual(values(editor), [letters[0], letters[3]])
  assert.equal(editor.exec(undo), true)
  assert.deepEqual(values(editor), letters)
  assert.equal(editor.prosemirrorState.selection instanceof CellSelection, true)
  assert.equal(selectedRect(editor.prosemirrorState).bottom, 3)
})

test('exclui as colunas selecionadas com suas larguras e protege a última coluna e linha', t => {
  const editor = boot(t, tableBlock(letters, { columnWidths: [65, 90, 135, 180] }))
  selectCells(editor, [1, 1], [1, 2])
  assert.equal(editor.exec(deleteTableRange(target(0, 1), 'column')), true)
  assert.deepEqual(values(editor), letters.map(row => [row[0], row[3]]))
  assert.deepEqual(editor.getBlock('table').content.columnWidths, [65, 180])

  selectCells(editor, [0, 0], [3, 1])
  for (const [axis, count] of [['row', 4], ['column', 2]]) {
    assert.deepEqual(tableDeletionDetails(editor.prosemirrorState, target(0, 0), axis), { count, allowed: false })
    assert.equal(editor.exec(deleteTableRange(target(0, 0), axis)), false)
  }
  assert.deepEqual(values(editor), letters.map(row => [row[0], row[3]]))
})

test('exclusão da alça sem uma seleção ativa na tabela usa apenas a célula sob a alça', t => {
  const editor = boot(t, tableBlock(letters), tableBlock(letters, {}, 'other'))
  selectCells(editor, [1, 1], [2, 2])
  assert.deepEqual(tableDeletionDetails(editor.prosemirrorState, target(0, 3, 'other'), 'column'), { count: 1, allowed: true })
  assert.equal(editor.exec(deleteTableRange(target(0, 3, 'other'), 'column')), true)
  assert.deepEqual(values(editor, 'other'), letters.map(row => row.slice(0, 3)))
  assert.deepEqual(values(editor), letters)
})

test('ordena por coluna nos dois sentidos com empates estáveis, cabeçalho, conteúdo rico e larguras', t => {
  const editor = boot(t, tableBlock([
    ['ID', 'Nome'], ['B', rich], ['A1', 'Álvaro'], ['A2', 'alvaro'], ['Vazio', ''],
  ], { headerRows: 1, headerCols: 1, columnWidths: [75, 140] }))
  const first = editor.getBlock('table').content
  const key = target(0, 1)
  selectCells(editor, [1, 0], [2, 1])
  assert.equal(canSortTable(editor.prosemirrorState, key, 1), true)
  assert.equal(editor.exec(sortTableRows(key, 1, 'pt-BR', false)), true)
  assert.deepEqual(values(editor).map(([id]) => id), ['ID', 'A1', 'A2', 'B', 'Vazio'])
  const sorted = editor.getBlock('table').content
  assert.equal(sorted.headerRows, 1)
  assert.equal(sorted.headerCols, 1)
  assert.deepEqual(sorted.columnWidths, [75, 140])
  assert.deepEqual(sorted.rows[3].cells[1].content, rich)
  assert.deepEqual(sorted.rows[0], first.rows[0])
  const { top, bottom, left, right } = selectedRect(editor.prosemirrorState)
  assert.deepEqual({ top, bottom, left, right }, { top: 1, bottom: 3, left: 0, right: 2 })

  assert.equal(editor.exec(sortTableRows(key, 1, 'pt-BR', true)), true)
  assert.deepEqual(values(editor).map(([id]) => id), ['ID', 'B', 'A1', 'A2', 'Vazio'])
  assert.equal(editor.exec(undo), true)
  assert.deepEqual(values(editor).map(([id]) => id), ['ID', 'A1', 'A2', 'B', 'Vazio'])
})

test('mantém o cursor na mesma célula de conteúdo durante a ordenação', t => {
  const editor = boot(t, tableBlock([['Zeta', rich], ['Alfa', '1'], ['Beta', '2']]))
  const cursor = cellPos(tableInfo(editor), 0, 1) + 5
  editor.transact(tr => tr.setSelection(TextSelection.create(tr.doc, cursor)))
  assert.equal(editor.exec(sortTableRows(target(0, 0), 0, 'pt-BR', false)), true)
  const selection = editor.prosemirrorState.selection
  assert.equal(selection.$head.parent.textContent, 'Bruno Lima')
  assert.equal(selection.$head.parentOffset, 3)
})

test('ordenação mantém grupos mesclados e exclusão preserva os spans restantes', t => {
  const editor = boot(t, tableBlock([
    ['ID', 'Nome', 'Obs'],
    ['Z1', { type: 'tableCell', props: { rowspan: 2, colspan: 1 }, content: 'Zeta' }, 'Um'],
    ['Z2', 'Dois'],
    ['A', 'Alfa', 'Três'],
    ['B', 'Beta', 'Quatro'],
  ], { headerRows: 1 }))
  assert.equal(editor.exec(sortTableRows(target(0, 1), 1, 'pt-BR', false)), true)
  assert.deepEqual(values(editor).map(([id]) => id), ['ID', 'A', 'B', 'Z1', 'Z2'])
  assert.equal(tableInfo(editor).map.problems, null)
  assert.equal(editor.getBlock('table').content.rows[3].cells[1].props.rowspan, 2)
  selectCells(editor, [1, 0], [3, 0])
  assert.equal(editor.exec(deleteTableRange(target(1, 0), 'row')), true)
  assert.deepEqual(values(editor), [['ID', 'Nome', 'Obs'], ['Z2', 'Zeta', 'Dois']])
  assert.equal(tableInfo(editor).map.problems, null)
  assert.equal(editor.getBlock('table').content.rows[1].cells[1].props.rowspan, 1)
})

test('alça sob uma célula mesclada remove só sua coluna quando não há seleção', t => {
  const editor = boot(t, tableBlock([
    [{ type: 'tableCell', props: { rowspan: 1, colspan: 2 }, content: rich }, 'Outro'],
    ['A', 'B', 'C'],
  ]))
  assert.deepEqual(tableDeletionDetails(editor.prosemirrorState, target(0, 0), 'column'), { count: 1, allowed: true })
  assert.equal(editor.exec(deleteTableRange(target(0, 0), 'column')), true)
  assert.deepEqual(values(editor), [['Bruno Lima', 'Outro'], ['B', 'C']])
  assert.equal(tableInfo(editor).map.problems, null)
  assert.deepEqual(editor.getBlock('table').content.rows[0].cells[0].content, rich)
})
