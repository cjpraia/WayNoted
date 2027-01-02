import { getNodeById } from '@blocknote/core'
import { closeHistory } from 'prosemirror-history'
import { Fragment, type Node } from 'prosemirror-model'
import { TextSelection, type Command, type EditorState } from 'prosemirror-state'
import { CellSelection, TableMap, deleteColumn, deleteRow, removeColumn, removeRow } from 'prosemirror-tables'

export type TableHandleTarget = { blockId: string; row: number; cell: number }
export type TableAxis = 'row' | 'column'

function handleTable(state: EditorState, target: TableHandleTarget) {
  const block = getNodeById(target.blockId, state.doc)
  const table = block?.node.firstChild
  const row = table?.maybeChild(target.row)
  if (!block || table?.type.spec.tableRole !== 'table' || !row?.maybeChild(target.cell)) return undefined
  const start = block.posBeforeNode + 2
  const rowPos = state.doc.resolve(start).posAtIndex(target.row)
  const cellPos = state.doc.resolve(rowPos + 1).posAtIndex(target.cell)
  return { table, start, cellPos, map: TableMap.get(table) }
}

function deletion(state: EditorState, target: TableHandleTarget, axis: TableAxis) {
  const info = handleTable(state, target)
  if (!info) return undefined
  const selection = state.selection
  // A grip can be hovered in a different table while a cell range is still active.
  const selectionInTable = selection instanceof CellSelection && selection.$anchorCell.start(-1) === info.start
  const anchor = info.cellPos - info.start
  const rect = selectionInTable
    ? info.map.rectBetween(selection.$anchorCell.pos - info.start, selection.$headCell.pos - info.start)
    : info.map.findCell(anchor)
  const index = axis === 'row' ? rect.top : rect.left
  const end = axis === 'row' ? rect.bottom : rect.right
  const count = selectionInTable ? end - index : 1
  const size = axis === 'row' ? info.map.height : info.map.width
  return { info, rect, selectionInTable, index, count, allowed: count < size }
}

export function tableDeletionDetails(state: EditorState, target: TableHandleTarget, axis: TableAxis) {
  const operation = deletion(state, target, axis)
  return operation && { count: operation.count, allowed: operation.allowed }
}

export function deleteTableRange(target: TableHandleTarget, axis: TableAxis): Command {
  return (state, dispatch) => {
    const operation = deletion(state, target, axis)
    if (!operation?.allowed) return false
    if (!dispatch) return true
    if (operation.selectionInTable) {
      const command = axis === 'row' ? deleteRow : deleteColumn
      return command(state, tr => dispatch(closeHistory(tr)))
    }

    const { table, map, start } = operation.info
    const remove = axis === 'row' ? removeRow : removeColumn
    const tr = state.tr
    remove(tr, { ...operation.rect, table, map, tableStart: start }, operation.index)
    dispatch(closeHistory(tr))
    return true
  }
}

type SortGroup = { firstRow: number; rows: Node[]; key: string }

function sortableGroups(info: NonNullable<ReturnType<typeof handleTable>>, headerRows: number) {
  const { table, map, start, cellPos } = info
  const { left: column } = map.findCell(cellPos - start)
  const pinned: SortGroup[] = []
  const body: SortGroup[] = []
  let groupEnd = 0
  let group: SortGroup
  table.forEach((row, _offset, index) => {
    if (index === groupEnd) {
      const cell = table.nodeAt(map.map[index * map.width + column])
      group = { firstRow: index, rows: [], key: cell?.textBetween(0, cell.content.size, ' ').trim() ?? '' }
      // A vertical merge binds the affected rows. A group crossing the
      // header boundary stays pinned so the merge and header stay in place.
      const groups = index < headerRows ? pinned : body
      groups.push(group)
    }
    group.rows.push(row)
    groupEnd = Math.max(groupEnd, index + 1)
    row.forEach(cell => { groupEnd = Math.max(groupEnd, index + cell.attrs.rowspan) })
  })
  return { pinned, body }
}

export function canSortTable(state: EditorState, target: TableHandleTarget, headerRows: number) {
  const info = handleTable(state, target)
  return Boolean(info && sortableGroups(info, headerRows).body.length > 1)
}

export function sortTableRows(target: TableHandleTarget, headerRows: number, locale: string, descending: boolean): Command {
  return (state, dispatch) => {
    const info = handleTable(state, target)
    if (!info) return false
    const { pinned, body } = sortableGroups(info, headerRows)
    if (body.length < 2) return false

    const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true })
    const sorted = body.toSorted((a, b) => {
      if (!a.key || !b.key) return Number(!a.key) - Number(!b.key)
      return collator.compare(a.key, b.key) * (descending ? -1 : 1)
    })
    if (sorted.every((group, index) => group === body[index])) return false
    if (!dispatch) return true

    const { table, start, map } = info
    const newRowOffsets: number[] = []
    const rows: Node[] = []
    let offset = 0
    for (const group of [...pinned, ...sorted]) {
      group.rows.forEach((row, index) => {
        newRowOffsets[group.firstRow + index] = offset
        offset += row.nodeSize
        rows.push(row)
      })
    }

    const tr = state.tr.replaceWith(start, start + table.content.size, Fragment.fromArray(rows))
    const selection = state.selection
    if (selection instanceof CellSelection && selection.$anchorCell.start(-1) === start) {
      const newTable = tr.doc.nodeAt(start - 1)!
      const newMap = TableMap.get(newTable)
      const cellAtSameCoordinates = (position: number) => {
        const { top, left } = map.findCell(position - start)
        return start + newMap.map[top * newMap.width + left]
      }
      tr.setSelection(CellSelection.create(
        tr.doc, cellAtSameCoordinates(selection.$anchorCell.pos), cellAtSameCoordinates(selection.$headCell.pos),
      ))
    } else if (selection instanceof TextSelection) {
      const oldRowOffsets: number[] = []
      table.forEach((_row, offset) => { oldRowOffsets.push(offset) })
      const moveCursorWithRow = (position: number) => {
        if (position <= start || position >= start + table.content.size) return tr.doc.resolve(position)
        const index = oldRowOffsets.findLastIndex(offset => offset <= position - start)
        return tr.doc.resolve(position + newRowOffsets[index] - oldRowOffsets[index])
      }
      tr.setSelection(TextSelection.between(moveCursorWithRow(selection.anchor), moveCursorWithRow(selection.head)))
    } else {
      tr.setSelection(selection.getBookmark().resolve(tr.doc))
    }
    dispatch(closeHistory(tr))
    return true
  }
}
