import { Menu } from '@mantine/core'
import { TableHandlesExtension } from '@blocknote/core/extensions'
import {
  AddButton, TableHandle, TableHandleMenu, TableHandlesController,
  useBlockNoteEditor, useComponentsContext, useEditorState, useExtensionState,
  type TableHandleMenuProps, type TableHandleProps,
} from '@blocknote/react'
import { useI18n } from '../../../i18n'
import { canSortTable, deleteTableRange, sortTableRows, tableDeletionDetails } from './actions.ts'

export const simpleTableOptions = { headers: true, splitCells: true }

function SimpleTableMenu({ orientation }: TableHandleMenuProps) {
  const editor = useBlockNoteEditor()
  const Components = useComponentsContext()!
  const { locale, t } = useI18n()
  const handle = useExtensionState(TableHandlesExtension)
  const target = handle && handle.rowIndex !== undefined && handle.colIndex !== undefined
    ? { blockId: handle.block.id, row: handle.rowIndex, cell: handle.colIndex }
    : undefined
  const headerRows = handle?.block.content.headerRows ?? 0
  const { deletion, canSort } = useEditorState({
    editor,
    selector: ({ editor }) => ({
      deletion: target ? tableDeletionDetails(editor.prosemirrorState, target, orientation) : undefined,
      canSort: Boolean(target && orientation === 'column' && canSortTable(editor.prosemirrorState, target, headerRows)),
    }),
  })

  if (!handle || !target || !deletion) return null
  const { count } = deletion
  const deleteLabel = orientation === 'row'
    ? count === 1 ? t('Excluir linha', 'Delete row') : t('Excluir {count} linhas', 'Delete {count} rows', { count })
    : count === 1 ? t('Excluir coluna', 'Delete column') : t('Excluir {count} colunas', 'Delete {count} columns', { count })
  const header = orientation === 'row' ? 'headerRows' : 'headerCols'
  const isFirst = orientation === 'row' ? target.row === 0 : target.cell === 0
  const headerLabel = orientation === 'row' ? t('Linha de cabeçalho', 'Header row') : t('Coluna de cabeçalho', 'Header column')
  const isHeader = Boolean(handle.block.content[header])

  return <TableHandleMenu orientation={orientation}>
    <Menu.Item disabled={!deletion.allowed} onClick={() => {
      if (editor.isEditable) editor.exec(deleteTableRange(target, orientation))
    }}>{deleteLabel}</Menu.Item>
    {orientation === 'row' ? <>
      <AddButton orientation="row" side="above" />
      <AddButton orientation="row" side="below" />
    </> : <>
      <AddButton orientation="column" side="left" />
      <AddButton orientation="column" side="right" />
      <Menu.Item disabled={!canSort} onClick={() => {
        if (editor.isEditable) editor.exec(sortTableRows(target, headerRows, locale, false))
      }}>{t('Ordenar A–Z', 'Sort A–Z')}</Menu.Item>
      <Menu.Item disabled={!canSort} onClick={() => {
        if (editor.isEditable) editor.exec(sortTableRows(target, headerRows, locale, true))
      }}>{t('Ordenar Z–A', 'Sort Z–A')}</Menu.Item>
    </>}
    {isFirst && editor.settings.tables.headers && <Components.Generic.Menu.Item
      className="bn-menu-item" checked={isHeader}
      onClick={() => {
        const block = editor.getBlock(target.blockId)
        if (!editor.isEditable || block?.type !== 'table') return
        editor.updateBlock(block, { content: { ...block.content, [header]: isHeader ? undefined : 1 } })
      }}
    >{headerLabel}</Components.Generic.Menu.Item>}
  </TableHandleMenu>
}

function RowTableMenu() { return <SimpleTableMenu orientation="row" /> }
function ColumnTableMenu() { return <SimpleTableMenu orientation="column" /> }

function SimpleTableHandle(props: TableHandleProps) {
  return <TableHandle {...props} tableHandleMenu={props.orientation === 'row' ? RowTableMenu : ColumnTableMenu} />
}

export function SimpleTableHandles() {
  return <TableHandlesController tableHandle={SimpleTableHandle} />
}
