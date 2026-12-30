import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createLoader } from './fixtures/tsx-loader.mjs'

const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'http://localhost', pretendToBeVisual: true })
for (const name of ['window', 'document', 'navigator', 'Element', 'DOMRect', 'localStorage']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let savedMeta
window.api = {
  async loadMeta() { return null },
  async saveMeta(meta) { savedMeta = structuredClone(meta) },
  async loadDoc() { return [] },
  async saveDoc() {},
}

const { createRoot } = await import('react-dom/client')
const store = await import('../src/store.ts')
const { actions, selectors, useStore } = store
const { freshLinkedView, linkedSchema } = await import('../src/components/database/linkedSource.ts')
const { moveOption } = await import('../src/components/database/schemaOps.ts')
const { OptionsEditor } = await createLoader({ 'src/store.ts': store }).load('src/components/database/editors/OptionsEditor.tsx')
await actions.init()
actions.updateSettings({ locale: 'en-US' })

const option = (id, name, group) => ({ id, name, color: 'default', ...(group ? { group } : {}) })
const propertyOf = (dbId) => selectors.database(dbId).properties.find((p) => p.id === 'choices')
const order = (dbId) => propertyOf(dbId).options.map((item) => item.id)
const rows = () => [...document.querySelectorAll('.ed-opt-row[data-reorder="row"]')]
const texts = (selector) => [...document.querySelectorAll(selector)].map((item) => item.textContent)
const names = () => texts('.ed-opt-row:not(:has(.ed-opt-create)) .ed-opt-chip')
const search = () => document.querySelector('.ed-opts-search')
const key = (name, extra = {}) => act(async () => {
  search().dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }))
})
const type = (value) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(search(), value)
  search().dispatchEvent(new window.Event('input', { bubbles: true }))
})

function fixture(t, type, options, selected = null) {
  const dbId = actions.createDatabase(null)
  actions.updateSchema(dbId, (schema) => ({
    ...schema,
    properties: [...schema.properties, { id: 'choices', name: 'Choices', type, options }],
  }))
  const rowId = actions.createRow(dbId, { choices: selected })
  const otherRow = actions.createRow(dbId, {})
  const anchor = { x: 20, y: 20 }
  const root = createRoot(document.getElementById('app'))
  const closed = []
  t.after(() => act(async () => root.unmount()))

  function Harness({ viewId, recordId }) {
    useStore()
    return React.createElement(OptionsEditor, {
      dbId: viewId,
      rowId: recordId,
      property: propertyOf(viewId),
      value: selectors.page(recordId).props?.choices ?? null,
      anchor,
      onChange: (value) => actions.setProp(recordId, 'choices', value),
      onClose: (reason) => closed.push(reason),
    })
  }
  const open = (recordId = rowId, viewId = dbId) => act(async () => {
    root.render(React.createElement(Harness, { key: recordId, viewId, recordId }))
  })
  return { dbId, rowId, otherRow, closed, open }
}

function dispatchDrag(element, eventType, clientY) {
  const event = new window.MouseEvent(eventType, { clientY, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { setData() {}, setDragImage() {} } })
  return act(async () => element.dispatchEvent(event))
}

async function drag(from, to, after, dropOn = to) {
  const source = from.querySelector('button.ot-grip')
  to.getBoundingClientRect = () => ({ top: 20, height: 30 })
  const y = after ? 45 : 25
  await dispatchDrag(source, 'dragstart', y)
  await dispatchDrag(to, 'dragover', y)
  const indicator = to.getAttribute('data-drop')
  await dispatchDrag(dropOn, 'drop', y)
  await dispatchDrag(source, 'dragend', y)
  return indicator
}

test('arrastar opções de seleção persiste a ordem no esquema sem trocar o valor da linha', async (t) => {
  const { dbId, rowId, otherRow, closed, open } = fixture(t, 'select', [option('a', 'Alpha'), option('b', 'Beta'), option('c', 'Gamma')], 'b')
  await open()
  await act(async () => rows()[0].querySelector('button.ot-grip').click())
  assert.equal(selectors.page(rowId).props.choices, 'b')
  assert.equal(await drag(rows()[2], rows()[0], false), 'before')
  assert.equal(await drag(rows()[1], rows()[2], true), 'after')
  await drag(rows()[2], rows()[0], false, rows()[2])
  assert.deepEqual(names(), ['Gamma', 'Beta', 'Alpha'])
  assert.deepEqual(order(dbId), ['c', 'b', 'a'])
  assert.deepEqual(closed, [])
  assert.equal(selectors.page(rowId).props.choices, 'b')
  await act(async () => actions.flushMeta())
  const saved = savedMeta.pages[dbId].database.properties.find((p) => p.id === 'choices')
  assert.deepEqual(saved.options.map((item) => item.id), ['c', 'b', 'a'])

  await open(otherRow)
  assert.deepEqual(names(), ['Gamma', 'Beta', 'Alpha'])
  await act(async () => rows()[1].querySelector('.ed-opt-more').click())
  assert.equal(document.querySelector('.dbv-input').value, 'Beta')
  await act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await act(async () => rows()[0].click())
  assert.equal(selectors.page(otherRow).props.choices, 'c')
  assert.deepEqual(closed, ['enter'])
})

test('busca reordena opções visíveis pelo teclado e mantém seleção múltipla e criação', async (t) => {
  const { dbId, rowId, closed, open } = fixture(t, 'multiSelect', [
    option('a', 'Red Apple'), option('b', 'Banana'), option('c', 'Green Apple'), option('d', 'Pear'),
  ], ['b', 'd'])
  await open()
  await type('apple')
  assert.deepEqual(names(), ['Red Apple', 'Green Apple'])
  assert.equal(search().getAttribute('aria-keyshortcuts'), 'Alt+ArrowUp Alt+ArrowDown')
  await key('ArrowDown', { altKey: true })
  assert.deepEqual(names(), ['Green Apple', 'Red Apple'])
  assert.deepEqual(order(dbId), ['b', 'c', 'a', 'd'])
  assert.deepEqual(selectors.page(rowId).props.choices, ['b', 'd'])
  await key('Enter')
  assert.deepEqual(selectors.page(rowId).props.choices, ['b', 'd', 'a'])
  await type('New choice')
  await key('Enter')
  const created = propertyOf(dbId).options.at(-1)
  assert.equal(created.name, 'New choice')
  assert.deepEqual(selectors.page(rowId).props.choices, ['b', 'd', 'a', created.id])
  await key('Tab')
  assert.deepEqual(closed, ['tab'])
})

test('ordem em visão vinculada é salva na fonte e só muda se o esquema estiver desbloqueado', async (t) => {
  const { dbId, rowId, open } = fixture(t, 'select', [option('a', 'Alpha'), option('b', 'Beta')])
  const linked = actions.createPage(null, { database: linkedSchema(dbId, freshLinkedView('Linked')) })
  await open(rowId, linked)
  await drag(rows()[1], rows()[0], false)
  assert.deepEqual(order(dbId), ['b', 'a'])

  await act(async () => actions.updatePage(dbId, { locked: true }))
  assert.equal(rows().length, 0)
  assert.equal(search().hasAttribute('aria-keyshortcuts'), false)
  await key('ArrowDown', { altKey: true })
  moveOption(linked, 'choices', 'a', 'b', false)
  assert.deepEqual(order(dbId), ['b', 'a'])
  await act(async () => actions.updatePage(dbId, { locked: false }))
  moveOption(linked, 'choices', 'a', 'missing', false)
  assert.deepEqual(order(dbId), ['b', 'a'])
})

test('status pode mudar de posição apenas dentro do próprio grupo', async (t) => {
  const { dbId, open } = fixture(t, 'status', [
    option('a', 'Backlog', 'todo'), option('b', 'Queued', 'todo'), option('c', 'Started', 'progress'),
  ])
  await open()
  assert.deepEqual(texts('.dbv-menu-section').slice(1), ['To do', 'In progress'])
  assert.equal(document.querySelectorAll('button.ot-grip').length, 2)
  assert.equal(await drag(rows()[0], rows()[2], true), null)
  assert.deepEqual(order(dbId), ['a', 'b', 'c'])
  assert.equal(await drag(rows()[0], rows()[1], true), 'after')
  assert.deepEqual(order(dbId), ['b', 'a', 'c'])
  assert.deepEqual(propertyOf(dbId).options.map((item) => item.group), ['todo', 'todo', 'progress'])
})
