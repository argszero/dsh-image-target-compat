import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, mountTranslation, normalizeConfig } from '../lib/index.js'

/** A legacy target as a pre-rename image plugin builds it. */
const LEGACY = { width: 2048, height: 2048, maxBytes: 2 * 1024 * 1024 }

/** The same request in the current shape. */
const MODERN = { width: 2048, height: 2048, maxImageBytes: 2 * 1024 * 1024, imageTargetBytes: 2 * 1024 * 1024 }

/**
 * An attachment store whose method lives on the prototype, like the real
 * `AttachmentStore`: the plugin must shadow it as an own property and remove
 * that property again on disposal.
 */
class FakeStore {
  calls = []

  async readImageRequest(ref, target, signal) {
    this.calls.push({ ref, target, signal })
    return { variantId: 'v', ref, target }
  }
}

/** A store whose read fails, standing in for the real store's own error paths. */
class ThrowingStore extends FakeStore {
  async readImageRequest() {
    throw new Error('ATTACHMENT_NOT_FOUND')
  }
}

/**
 * A context that records log lines and runs an effect callback immediately,
 * keeping the disposer it returns.
 */
function makeContext(store) {
  const info = []
  const disposers = []
  return {
    ctx: {
      attachments: store,
      logger: { info: (message) => info.push(message), warn: (message) => info.push(message) },
      effect: (factory) => {
        const dispose = factory()
        disposers.push(dispose)
        return dispose
      },
    },
    info,
    disposers,
  }
}

/** Mount the translation on a fresh store. */
function mount(config = {}, observer = undefined) {
  const store = new FakeStore()
  const dispose = mountTranslation(store, normalizeConfig(config), observer)
  return { store, dispose }
}

test('mode off mounts nothing at all', () => {
  const store = new FakeStore()
  const { ctx, disposers } = makeContext(store)
  apply(ctx, { mode: 'off' })
  assert.equal(Object.hasOwn(store, 'readImageRequest'), false)
  assert.equal(disposers.length, 0)
})

test('a mounted translation shadows the prototype method with an own property', () => {
  const { store } = mount()
  assert.equal(Object.hasOwn(store, 'readImageRequest'), true)
  assert.notEqual(store.readImageRequest, FakeStore.prototype.readImageRequest)
})

test('a legacy call reaches the store with both new fields', async () => {
  const { store } = mount()
  await store.readImageRequest('ref-1', LEGACY)
  const [call] = store.calls
  assert.equal(store.calls.length, 1)
  assert.deepEqual(call.target, {
    width: 2048,
    height: 2048,
    maxImageBytes: 2 * 1024 * 1024,
    imageTargetBytes: 2 * 1024 * 1024,
  })
})

test('a current-shape call reaches the store as the very object the caller sent', async () => {
  const { store } = mount()
  await store.readImageRequest('ref-1', MODERN)
  // Identity, not equality: a target that needs no translation must not be copied,
  // so nothing downstream can observe a difference this plugin made.
  assert.equal(store.calls[0].target, MODERN)
})

test('the reference and the cancellation signal pass through untouched', async () => {
  const { store } = mount()
  const controller = new AbortController()
  await store.readImageRequest('ref-9', LEGACY, controller.signal)
  const [call] = store.calls
  assert.equal(call.ref, 'ref-9')
  assert.equal(call.signal, controller.signal)
})

test('the result the store returns is handed back unchanged', async () => {
  const { store } = mount()
  const result = await store.readImageRequest('ref-1', LEGACY)
  assert.equal(result.ref, 'ref-1')
  assert.equal(result.variantId, 'v')
})

test('report mode counts a target without changing it', async () => {
  const seen = []
  const { store } = mount({ mode: 'report' }, { onTranslated: (translation) => seen.push(translation) })
  await store.readImageRequest('ref-1', LEGACY)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].maxBytes, 2 * 1024 * 1024)
  // The legacy object is what the store received: report mode is a measurement.
  assert.equal(store.calls[0].target, LEGACY)
})

test('a translation is reported once per call, not twice', async () => {
  const seen = []
  const { store } = mount({}, { onTranslated: (translation) => seen.push(translation) })
  await store.readImageRequest('ref-1', LEGACY)
  assert.equal(seen.length, 1)
})

test('a call that needs no translation is not reported', async () => {
  const seen = []
  const { store } = mount({}, { onTranslated: (translation) => seen.push(translation) })
  await store.readImageRequest('ref-1', MODERN)
  assert.equal(seen.length, 0)
})

test('the log line is emitted through the context logger', async () => {
  const store = new FakeStore()
  const { ctx, info } = makeContext(store)
  apply(ctx, {})
  await store.readImageRequest('ref-1', LEGACY)
  assert.equal(info.length, 1)
  assert.match(info[0], /translated a legacy image request target/)
})

test('reporting off keeps the translation and drops the log line', async () => {
  const store = new FakeStore()
  const { ctx, info } = makeContext(store)
  apply(ctx, { report: false })
  await store.readImageRequest('ref-1', LEGACY)
  assert.equal(info.length, 0)
  assert.equal(store.calls[0].target.maxImageBytes, 2 * 1024 * 1024)
})

test('maxLogged bounds how many lines one mount writes', async () => {
  const store = new FakeStore()
  const { ctx, info } = makeContext(store)
  apply(ctx, { maxLogged: 2 })
  for (let index = 0; index < 5; index += 1) await store.readImageRequest(`ref-${index}`, LEGACY)
  assert.equal(info.length, 2)
  // Bounded logging must not bound the translation itself.
  assert.equal(store.calls.length, 5)
  assert.equal(store.calls[4].target.maxImageBytes, 2 * 1024 * 1024)
})

test('a failure inside the store is passed on rather than swallowed', async () => {
  const store = new ThrowingStore()
  mountTranslation(store, normalizeConfig())
  // A wrapper that answered instead of rejecting would hide the store's own
  // INVALID_ATTACHMENT_REF for the shapes this plugin deliberately leaves alone.
  await assert.rejects(() => store.readImageRequest('ref-1', LEGACY), /ATTACHMENT_NOT_FOUND/)
})

test('disposal removes the own property and the prototype method answers again', async () => {
  const { store, dispose } = mount()
  dispose()
  assert.equal(Object.hasOwn(store, 'readImageRequest'), false)
  await store.readImageRequest('ref-1', LEGACY)
  // Straight through the prototype: the legacy object arrives untranslated.
  assert.equal(store.calls[0].target, LEGACY)
})

test('a nested mount restores the outer wrapper instead of the prototype', async () => {
  const store = new FakeStore()
  const disposeOuter = mountTranslation(store, normalizeConfig({ report: false }))
  const outerWrapper = store.readImageRequest
  const disposeInner = mountTranslation(store, normalizeConfig({ report: false }))
  assert.notEqual(store.readImageRequest, outerWrapper)
  disposeInner()
  // The inner disposer must put the outer wrapper back, not delete the property.
  assert.equal(store.readImageRequest, outerWrapper)
  disposeOuter()
  assert.equal(Object.hasOwn(store, 'readImageRequest'), false)
})

test('a stale disposer cannot remove a wrapper installed after it', async () => {
  // Both mounts must sit on the same store: that is the only arrangement in which
  // a stale disposer could reach a newer wrapper at all.
  const store = new FakeStore()
  const disposeStale = mountTranslation(store, normalizeConfig())
  mountTranslation(store, normalizeConfig())
  disposeStale()
  await store.readImageRequest('ref-1', LEGACY)
  assert.equal(store.calls[0].target.maxImageBytes, 2 * 1024 * 1024)
})

test('apply shadows the service instance even when the context hands back a view', async () => {
  const store = new FakeStore()
  const view = { [Symbol.for('cordis.original')]: store }
  const info = []
  const ctx = {
    attachments: view,
    logger: { info: (message) => info.push(message) },
    effect: () => {},
  }
  apply(ctx, {})
  // The own property belongs to the instance, not to the view the context resolved.
  assert.equal(Object.hasOwn(store, 'readImageRequest'), true)
  assert.equal(Object.hasOwn(view, 'readImageRequest'), false)
})

test('apply registers its disposer through the context effect', () => {
  const store = new FakeStore()
  const { ctx, disposers } = makeContext(store)
  apply(ctx, {})
  assert.equal(disposers.length, 1)
  assert.equal(typeof disposers[0], 'function')
  disposers[0]()
  assert.equal(Object.hasOwn(store, 'readImageRequest'), false)
})

test('an unrecognized mode still translates', async () => {
  const store = new FakeStore()
  const { ctx } = makeContext(store)
  apply(ctx, { mode: 'transalte' })
  await store.readImageRequest('ref-1', LEGACY)
  assert.equal(store.calls[0].target.maxImageBytes, 2 * 1024 * 1024)
})
