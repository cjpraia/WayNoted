import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost', pretendToBeVisual: true })
Object.defineProperty(dom.window.navigator, 'platform', { value: 'MacIntel' })
for (const key of ['window', 'document', 'Node', 'Text', 'Element', 'HTMLElement', 'HTMLDivElement', 'MutationObserver', 'MutationRecord', 'DOMRect', 'Range', 'ShadowRoot', 'navigator']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window)
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window)
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
dom.window.Range.prototype.getClientRects = () => []
dom.window.Range.prototype.getBoundingClientRect = () => new dom.window.DOMRect()

const { BlockNoteEditor, FormattingToolbarExtension } = await import('@blocknote/core')
const { TextSelection } = await import('@tiptap/pm/state')
const { editorExtensions } = await import('../src/components/page/editorExtensions.ts')
const { PreserveListChildrenOnEnter } = await import('../src/components/page/listEnter.ts')

function setup(t, initialContent, extensions = editorExtensions()) {
  const editor = BlockNoteEditor.create({ initialContent, extensions })
  const host = document.createElement('div')
  document.body.append(host)
  editor.mount(host)
  editor.focus()
  t.after(() => { editor.unmount(); host.remove() })
  const view = editor.prosemirrorView
  return { editor, press(key, options = {}, target = view.dom) {
    const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    target.dispatchEvent(event)
    return event.defaultPrevented
  } }
}

const block = (id, children = [], type = 'paragraph', content = id) => ({ id, type, content, children })
const ids = blocks => blocks.map(item => item.id)
const text = item => item.content.map(part => part.text ?? '').join('')

test('Tab nests the selected subtree, and Shift+Tab lifts it without adopting later siblings', t => {
  const { editor, press } = setup(t, [block('parent', [block('first')]), block('target', [block('inner')]), block('next')])
  editor.setTextCursorPosition('target', 'end')
  assert.equal(press('Tab'), true)
  assert.deepEqual(ids(editor.document), ['parent', 'next'])
  assert.deepEqual(ids(editor.getBlock('parent').children), ['first', 'target'])
  editor.insertBlocks([block('later')], 'target', 'after')
  assert.equal(press('Tab', { shiftKey: true }), true)
  assert.deepEqual(ids(editor.document), ['parent', 'target', 'next'])
  assert.deepEqual(ids(editor.getBlock('parent').children), ['first', 'later'])
  assert.deepEqual(ids(editor.getBlock('target').children), ['inner'])
  assert.equal(editor.getTextCursorPosition().block.id, 'target')
  assert.equal(editor.prosemirrorState.selection.$head.parentOffset, 'target'.length)
})

test('Tab inside a numbered item indents only the current logical line', t => {
  const { editor, press } = setup(t, [
    { ...block('eight', [], 'numberedListItem'), props: { start: 8 } },
    block('briefing', [block('existing')], 'numberedListItem', [
      { type: 'text', text: 'Briefing\nDetalhes\n', styles: {} },
      { type: 'text', text: '"Aspas"', styles: { bold: true } },
      { type: 'text', text: '\nMais detalhes', styles: {} },
    ]),
    block('ten', [], 'numberedListItem'),
  ])
  const numbers = () => Array.from(editor.prosemirrorView.dom.querySelectorAll('[data-index]'), node => node.dataset.index)
  editor.setTextCursorPosition('briefing', 'start')
  editor.transact(tr => {
    const position = tr.selection.from + 'Briefing\nDetalhes\n'.length
    tr.setSelection(TextSelection.create(tr.doc, position))
  })
  assert.deepEqual(numbers(), ['8', '9', '10'])

  assert.equal(press('Tab'), true)
  assert.deepEqual(ids(editor.document), ['eight', 'briefing', 'ten'])
  const briefing = editor.getBlock('briefing')
  const [quotes, existing] = briefing.children
  assert.equal(text(briefing), 'Briefing\nDetalhes\nMais detalhes')
  assert.equal(quotes.type, 'numberedListItem')
  assert.deepEqual(quotes.content, [{ type: 'text', text: '"Aspas"', styles: { bold: true } }])
  assert.equal(existing.id, 'existing')
  assert.deepEqual(numbers(), ['8', '9', '1', '10'])
  assert.equal(editor.getTextCursorPosition().block.id, quotes.id)
  assert.equal(editor.prosemirrorState.selection.$head.parentOffset, 0)

  assert.equal(editor.undo(), true)
  assert.equal(text(editor.getBlock('briefing')), 'Briefing\nDetalhes\n"Aspas"\nMais detalhes')
  assert.deepEqual(ids(editor.getBlock('briefing').children), ['existing'])
  assert.equal(editor.redo(), true)
  assert.deepEqual(ids(editor.getBlock('briefing').children), [quotes.id, 'existing'])
})

test('Tab after Shift+Enter indents an empty line and keeps the checked parent', t => {
  const { editor, press } = setup(t, [
    block('before', [], 'checkListItem'),
    { ...block('check', [], 'checkListItem', 'Concluído'), props: { checked: true } },
  ])
  editor.setTextCursorPosition('check', 'end')
  assert.equal(press('Enter', { shiftKey: true }), true)
  assert.equal(text(editor.getBlock('check')), 'Concluído\n')

  assert.equal(press('Tab'), true)
  assert.deepEqual(ids(editor.document), ['before', 'check'])
  const check = editor.getBlock('check')
  const [child] = check.children
  assert.equal(text(check), 'Concluído')
  assert.equal(check.props.checked, true)
  assert.equal(text(child), '')
  assert.equal(child.type, 'checkListItem')
  assert.equal(child.props.checked, false)
  assert.equal(editor.getTextCursorPosition().block.id, child.id)
})

test('Tab still nests a standalone numbered item under its previous sibling', t => {
  const { editor, press } = setup(t, [
    block('first', [], 'numberedListItem'),
    block('next', [], 'numberedListItem'),
  ])
  editor.setTextCursorPosition('next', 'start')
  assert.equal(press('Tab'), true)
  assert.deepEqual(ids(editor.document), ['first'])
  assert.deepEqual(ids(editor.getBlock('first').children), ['next'])
})

for (const children of [[], [block('existing')]]) {
  test(`Tab reveals a new child of a closed toggle ${children.length ? 'with existing children' : 'without children'}`, t => {
    const id = `closed-toggle-${children.length}`
    const { editor, press } = setup(t, [block(id, children, 'toggleListItem', 'Título\nDetalhe')])
    const toggle = () => editor.prosemirrorView.dom.querySelector(`[data-id="${id}"] .bn-toggle-wrapper`)
    editor.setTextCursorPosition(id, 'end')
    assert.equal(toggle().dataset.showChildren, 'false')

    assert.equal(press('Tab'), true)
    const [child, ...remaining] = editor.getBlock(id).children
    assert.equal(text(child), 'Detalhe')
    assert.deepEqual(ids(remaining), ids(children))
    assert.equal(toggle().dataset.showChildren, 'true')
    assert.equal(editor.getTextCursorPosition().block.id, child.id)
    assert.equal(editor.prosemirrorView.hasFocus(), true)
  })
}

test('Shift+Tab retains a backwards selection across sibling blocks', t => {
  const { editor, press } = setup(t, [
    block('parent', [block('first'), block('target', [block('inner')]), block('sibling'), block('last')]),
  ])
  editor.setTextCursorPosition('sibling', 'start')
  const anchor = editor.prosemirrorState.selection.anchor + 2
  editor.setTextCursorPosition('target', 'start')
  const head = editor.prosemirrorState.selection.head + 1
  editor.transact(tr => { tr.setSelection(TextSelection.create(tr.doc, anchor, head)) })
  const formattingToolbar = editor.getExtension(FormattingToolbarExtension)
  assert.equal(formattingToolbar.store.state, true)
  assert.equal(press('Tab', { shiftKey: true }), false)
  assert.deepEqual(ids(editor.getBlock('parent').children), ['first', 'target', 'sibling', 'last'])
  formattingToolbar.store.setState(false)
  assert.equal(press('Tab', { shiftKey: true }), true)
  assert.deepEqual(ids(editor.document), ['parent', 'target', 'sibling'])
  assert.deepEqual(ids(editor.getBlock('parent').children), ['first', 'last'])
  assert.deepEqual(ids(editor.getBlock('target').children), ['inner'])
  const selection = editor.prosemirrorState.selection
  assert.ok(selection.anchor > selection.head)
  assert.equal(selection.$anchor.parentOffset, 2)
  assert.equal(selection.$head.parentOffset, 1)
})

test('lifting the sole child removes the empty group, keeping the subtree on the moved child', t => {
  const { editor, press } = setup(t, [block('parent', [block('target', [block('inner')])])])
  editor.setTextCursorPosition('target', 'end')
  assert.equal(press('Tab', { shiftKey: true }), true)
  assert.deepEqual(ids(editor.document), ['parent', 'target'])
  assert.deepEqual(editor.getBlock('parent').children, [])
  assert.deepEqual(ids(editor.getBlock('target').children), ['inner'])
  assert.equal(editor.undo(), true)
  assert.deepEqual(ids(editor.document), ['parent'])
  assert.deepEqual(ids(editor.getBlock('parent').children), ['target'])
  assert.equal(editor.redo(), true)
  assert.deepEqual(ids(editor.document), ['parent', 'target'])
})

test('Enter still splits a formatted checklist item without moving its existing child', t => {
  const { editor, press } = setup(t, [block('original', [block('child')], 'checkListItem', [
    { type: 'text', text: 'ABCD', styles: { bold: true } },
  ])])
  editor.setTextCursorPosition('original', 'start')
  editor.transact(tr => { tr.setSelection(TextSelection.create(tr.doc, tr.selection.from + 2)) })
  assert.equal(press('Enter'), true)
  const [original, sibling] = editor.document
  assert.equal(text(original), 'AB')
  assert.equal(text(sibling), 'CD')
  assert.equal(sibling.content[0].styles.bold, true)
  assert.deepEqual(ids(original.children), ['child'])
  assert.equal(editor.getTextCursorPosition().block.id, sibling.id)
})

for (const open of [false, true]) {
  test(`Enter after Notificação continues the toggle list with its children ${open ? 'open' : 'closed'}`, t => {
    const { editor, press } = setup(t, [
      block('parent', [block('notification', [block('detail')], 'toggleListItem', 'Notificação'), block('next')]),
    ])
    const toggle = editor.prosemirrorView.dom.querySelector('[data-id="notification"] .bn-toggle-wrapper')
    if (open) toggle.querySelector('.bn-toggle-button').click()
    editor.setTextCursorPosition('notification', 'end')
    assert.equal(press('Enter'), true)

    const [notification, sibling, next] = editor.getBlock('parent').children
    assert.equal(notification.id, 'notification')
    assert.deepEqual(ids(notification.children), ['detail'])
    assert.equal(next.id, 'next')
    assert.equal(toggle.dataset.showChildren, String(open))
    assert.equal(sibling.type, 'toggleListItem')
    assert.deepEqual(sibling.children, [])
    assert.equal(editor.getTextCursorPosition().block.id, sibling.id)
    assert.equal(editor.prosemirrorState.selection.$head.parentOffset, 0)
    assert.equal(editor.prosemirrorView.hasFocus(), true)
    assert.equal(editor.undo(), true)
    assert.deepEqual(ids(editor.getBlock('parent').children), ['notification', 'next'])
    assert.equal(editor.redo(), true)
    assert.deepEqual(ids(editor.getBlock('parent').children), ['notification', sibling.id, 'next'])
    assert.equal(press('Enter'), true)
    assert.equal(editor.getBlock(sibling.id).type, 'paragraph')
  })
}

for (const type of ['toggleListItem', 'bulletListItem', 'numberedListItem', 'checkListItem']) {
  test(`Enter replaces an inline selection and continues the ${type}`, t => {
    const { editor, press } = setup(t, [
      { ...block('original', [], type, 'ABCD'), props: type === 'checkListItem' ? { checked: true } : {} },
    ])
    editor.setTextCursorPosition('original', 'start')
    editor.transact(tr => { tr.setSelection(TextSelection.create(tr.doc, tr.selection.from + 3, tr.selection.from + 1)) })
    assert.equal(press('Enter'), true)
    const [original, sibling] = editor.document
    assert.equal(original.type, type)
    assert.equal(sibling.type, type)
    assert.equal(text(original), 'A')
    assert.equal(text(sibling), 'D')
    if (type === 'checkListItem') {
      assert.equal(original.props.checked, true)
      assert.equal(sibling.props.checked, false)
    }
    assert.equal(editor.getTextCursorPosition().block.id, sibling.id)
    assert.equal(press('Enter', { shiftKey: true }), true)
    assert.equal(editor.document.length, 2)
    assert.equal(text(editor.getBlock(sibling.id)), '\nD')
  })
}

test('Enter at the start of a list item keeps its identity and original content together', t => {
  const { editor, press } = setup(t, [block('original', [], 'bulletListItem', 'Texto')])
  editor.setTextCursorPosition('original', 'start')
  assert.equal(press('Enter'), true)
  const [blank, original] = editor.document
  assert.equal(blank.type, 'bulletListItem')
  assert.equal(text(blank), '')
  assert.equal(original.id, 'original')
  assert.equal(text(original), 'Texto')
  assert.equal(editor.getTextCursorPosition().block.id, 'original')
})

test('the four list conversion shortcuts keep the current text and work with Enter', t => {
  const shortcuts = [
    ['^', 54, 'toggleListItem'],
    ['&', 55, 'numberedListItem'],
    ['*', 56, 'bulletListItem'],
    ['(', 57, 'checkListItem'],
  ]
  for (const [key, keyCode, type] of shortcuts) {
    const { editor, press } = setup(t, [block('original', [], 'paragraph', 'Lista')])
    editor.setTextCursorPosition('original', 'end')
    assert.equal(press(key, { keyCode, metaKey: true, shiftKey: true }), true)
    assert.equal(editor.getBlock('original').type, type)
    assert.equal(text(editor.getBlock('original')), 'Lista')
    assert.equal(press('Enter'), true)
    const sibling = editor.getTextCursorPosition().block
    assert.equal(sibling.type, type)
    assert.equal(press('Enter'), true)
    assert.equal(editor.getBlock(sibling.id).type, 'paragraph')
  }
})

test('Enter at the end of a heading, quote or paragraph starts a paragraph', t => {
  const fixtures = [
    block('paragraph'),
    block('quote', [], 'quote'),
    block('heading', [], 'heading'),
    { ...block('toggle-heading', [], 'heading'), props: { level: 2, isToggleable: true } },
  ]
  for (const fixture of fixtures) {
    const { editor, press } = setup(t, [fixture])
    editor.setTextCursorPosition(fixture.id, 'end')
    assert.equal(press('Enter'), true)
    assert.equal(editor.getBlock(fixture.id).type, fixture.type)
    assert.equal(editor.getTextCursorPosition().block.type, 'paragraph')
  }
})

test('code and table keyboard shortcuts match the editor without the new outdent extension', t => {
  const fixtures = [
    block('code', [], 'codeBlock', 'text'),
    { id: 'table', type: 'table', content: { type: 'tableContent', rows: [{ cells: ['A', 'B'] }] } },
  ]
  for (const fixture of fixtures) {
    for (const [key, options] of [['Tab', {}], ['Tab', { shiftKey: true }], ['Enter', {}]]) {
      const results = [[PreserveListChildrenOnEnter()], editorExtensions()].map(extensions => {
        const { editor, press } = setup(t, [block('parent', [block('before'), fixture])], extensions)
        editor.setTextCursorPosition(fixture.id, 'start')
        const prevented = press(key, options)
        return { prevented, fixture: editor.getBlock(fixture.id), position: editor.prosemirrorState.selection.from }
      })
      assert.deepEqual(results[1], results[0])
    }
  }
})

test('Tab is left to the browser while a child control or text composition has focus', t => {
  const { editor, press } = setup(t, [block('first'), block('parent', [block('target'), block('later')])])
  editor.setTextCursorPosition('target')
  const before = editor.document
  for (const name of ['input', 'textarea', 'button', 'select']) {
    const control = document.createElement(name)
    editor.prosemirrorView.dom.append(control)
    assert.equal(press('Tab', {}, control), false)
    assert.equal(press('Tab', { shiftKey: true }, control), false)
    control.remove()
  }
  press('Tab', { shiftKey: true, isComposing: true, keyCode: 229 })
  assert.deepEqual(editor.document, before)
})
