import { createExtension, FilePanelExtension, FormattingToolbarExtension, SuggestionMenu } from '@blocknote/core'
import type { BlockNoteEditor } from '@blocknote/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'

const focusedControls = 'input, textarea, select, button, [contenteditable="false"], [role="button"], [role="combobox"]'
const listItemTypes = new Set(['toggleListItem', 'bulletListItem', 'numberedListItem', 'checkListItem'])

function canHandleTab(editor: BlockNoteEditor, event: KeyboardEvent) {
  return editor.isEditable && !event.defaultPrevented && !event.isComposing &&
    !editor.getExtension(SuggestionMenu)?.shown() &&
    !editor.getExtension(FormattingToolbarExtension)?.store.state &&
    editor.getExtension(FilePanelExtension)?.store.state === undefined
}

export const BlockIndentShortcuts = createExtension(() => ({
  key: 'waynoted-block-indent',
  prosemirrorPlugins: [new Plugin({
    props: {
      handleDOMEvents: {
        keydown(view, event) {
          if (event.key !== 'Tab') return false
          if (event.isComposing || event.keyCode === 229) return true
          // Prevent the editor keymaps from editing a block while a child control has focus.
          const control = event.target instanceof Element ? event.target.closest(focusedControls) : null
          return !!control && view.dom.contains(control)
        },
      },
    },
  })],
  keyboardShortcuts: {
    Tab: ({ editor, event }) => {
      if (!canHandleTab(editor, event)) return false

      return editor.transact(tr => {
        const { selection, storedMarks } = tr
        const cursor = selection instanceof TextSelection ? selection.$cursor : null
        if (!cursor || cursor.depth < 2 || !listItemTypes.has(cursor.parent.type.name)) return false
        const content = cursor.parent
        const container = cursor.node(cursor.depth - 1)
        if (container.type.name !== 'blockContainer') return false

        let precedingBreak = -1
        let lineStart = 0
        let lineEnd = content.content.size
        content.forEach((node, offset) => {
          if (node.type.name !== 'hardBreak') return
          if (offset < cursor.parentOffset) {
            precedingBreak = offset
            lineStart = offset + node.nodeSize
          } else {
            lineEnd = Math.min(lineEnd, offset)
          }
        })
        if (precedingBreak === -1) return false

        // Move this line and its inline formatting into the first child, leaving
        // the parent and its existing descendants in place.
        const line = content.content.cut(lineStart, lineEnd)
        const child = container.type.create({ id: crypto.randomUUID() }, content.type.create(null, line))
        const contentStart = cursor.start()
        tr.delete(contentStart + precedingBreak, contentStart + lineEnd)
        const groupStart = tr.mapping.map(cursor.after())
        const childStart = groupStart + 1
        if (container.lastChild?.type.name === 'blockGroup') tr.insert(childStart, child)
        else tr.insert(groupStart, container.type.schema.nodes.blockGroup.create(null, child))
        tr.setSelection(TextSelection.create(tr.doc, childStart + 2 + cursor.parentOffset - lineStart))
        if (storedMarks) tr.setStoredMarks(storedMarks)
        tr.scrollIntoView()
        return true
      })
    },
    'Shift-Tab': ({ editor, event }) => {
      if (!canHandleTab(editor, event)) return false

      return editor.transact(tr => {
        const selection = tr.selection
        if (!(selection instanceof TextSelection)) return false
        const { $from, $to } = selection
        if ($from.depth < 4 || $from.depth !== $to.depth) return false
        if (editor.schema.blockSpecs[$from.parent.type.name]?.config.content !== 'inline' ||
            editor.schema.blockSpecs[$to.parent.type.name]?.config.content !== 'inline') return false

        const blockDepth = $from.depth - 1
        const groupDepth = blockDepth - 1
        const parentDepth = groupDepth - 1
        const group = $from.node(groupDepth)
        if ($from.node(blockDepth).type.name !== 'blockContainer' ||
            $to.node(blockDepth).type.name !== 'blockContainer' ||
            $from.start(groupDepth) !== $to.start(groupDepth) ||
            group.type.name !== 'blockGroup' ||
            $from.node(parentDepth).type.name !== 'blockContainer') return false

        const start = $from.before(blockDepth)
        const end = $to.after(blockDepth)
        const blocks = tr.doc.slice(start, end).content
        const parentEnd = $from.after(parentDepth)
        const { storedMarks } = tr
        // Lift just the selected subtrees. BlockNote's default lift adopts the
        // younger siblings of the selection into the last moved block.
        if (blocks.childCount === group.childCount) tr.delete($from.before(groupDepth), $from.after(groupDepth))
        else tr.delete(start, end)
        const insert = tr.mapping.map(parentEnd)
        tr.insert(insert, blocks)
        tr.setSelection(TextSelection.create(tr.doc, insert + selection.anchor - start, insert + selection.head - start))
        if (storedMarks) tr.setStoredMarks(storedMarks)
        tr.scrollIntoView()
        return true
      })
    },
  },
}))
