import assert from 'node:assert/strict'
import test from 'node:test'

import {
  formatTranslation,
  inject,
  name,
  normalizeConfig,
  translateTarget,
} from '../lib/index.js'

/** A legacy target as a pre-rename image plugin builds it: one byte limit, 2 MiB. */
const LEGACY = { width: 2048, height: 2048, maxBytes: 2 * 1024 * 1024 }

test('the plugin is a namespace plugin the loader mounts by name', () => {
  assert.equal(name, 'image-target-compat')
  assert.deepEqual(inject, ['attachments'])
  assert.equal(Object.hasOwn(globalThis, 'name'), false)
})

test('defaults translate, report, and log at most five lines', () => {
  const settings = normalizeConfig()
  assert.equal(settings.mode, 'translate')
  assert.equal(settings.report, true)
  assert.equal(settings.maxLogged, 5)
})

test('an unrecognized mode reads as translate, not as off', () => {
  assert.equal(normalizeConfig({ mode: 'transalte' }).mode, 'translate')
  assert.equal(normalizeConfig({ mode: undefined }).mode, 'translate')
})

test('a negative or fractional maxLogged fails at load rather than disabling', () => {
  assert.throws(() => normalizeConfig({ maxLogged: -1 }), /maxLogged.*non-negative integer/)
  assert.throws(() => normalizeConfig({ maxLogged: 1.5 }), /maxLogged.*non-negative integer/)
  assert.equal(normalizeConfig({ maxLogged: 0 }).maxLogged, 0)
})

test('the reported shape gains both fields and keeps the old value', () => {
  const verdict = translateTarget(LEGACY)
  assert.equal(verdict.kind, 'translated')
  assert.deepEqual(verdict.target, {
    width: 2048,
    height: 2048,
    maxImageBytes: 2 * 1024 * 1024,
    imageTargetBytes: 2 * 1024 * 1024,
  })
  assert.equal(verdict.translation.maxBytes, 2 * 1024 * 1024)
  assert.equal(verdict.translation.maxImageBytes, 2 * 1024 * 1024)
})

test('the preferred target reuses the hard limit when the caller sent none', () => {
  const verdict = translateTarget(LEGACY)
  assert.equal(verdict.kind, 'translated')
  assert.equal(verdict.translation.derivedTarget, true)
  assert.equal(verdict.translation.clamped, false)
  assert.equal(verdict.translation.imageTargetBytes, verdict.translation.maxImageBytes)
})

test('the retired field is not forwarded beside its replacement', () => {
  const verdict = translateTarget(LEGACY)
  assert.equal(verdict.kind, 'translated')
  assert.equal(Object.hasOwn(verdict.target, 'maxBytes'), false)
})

test('fields this plugin does not model survive the translation', () => {
  const verdict = translateTarget({ ...LEGACY, futureField: 'kept' })
  assert.equal(verdict.kind, 'translated')
  assert.equal(verdict.target.futureField, 'kept')
})

test('a caller that declares the current hard limit is left alone', () => {
  const modern = { width: 8, height: 8, maxImageBytes: 1024, imageTargetBytes: 512 }
  const verdict = translateTarget(modern)
  assert.equal(verdict.kind, 'untouched')
  assert.equal(verdict.reason, 'modern')
})

test('a declared but unusable maxImageBytes is left for the core to name', () => {
  // Presence, not validity: a broken current-shape target is a different defect,
  // and the core's message about that field is the one that should surface.
  const verdict = translateTarget({ width: 8, height: 8, maxImageBytes: 0, maxBytes: 1024 })
  assert.equal(verdict.kind, 'untouched')
  assert.equal(verdict.reason, 'modern')
})

test('an unusable maxBytes is not turned into a usable one', () => {
  for (const maxBytes of [0, -1, 1.5, Number.NaN, '2048', null, undefined]) {
    const verdict = translateTarget({ width: 8, height: 8, maxBytes })
    assert.equal(verdict.kind, 'untouched')
    assert.equal(verdict.reason, 'unusable-max-bytes')
  }
})

test('dimensions this plugin cannot use are left to the core as well', () => {
  for (const dimensions of [{}, { width: 8 }, { height: 8 }, { width: 0, height: 8 }, { width: 8, height: 2.5 }]) {
    const verdict = translateTarget({ ...dimensions, maxBytes: 1024 })
    assert.equal(verdict.kind, 'untouched')
    assert.equal(verdict.reason, 'unusable-dimensions')
  }
})

test('a caller-supplied preferred target is preserved when it fits', () => {
  const verdict = translateTarget({ ...LEGACY, imageTargetBytes: 512 * 1024 })
  assert.equal(verdict.kind, 'translated')
  assert.equal(verdict.translation.imageTargetBytes, 512 * 1024)
  assert.equal(verdict.translation.derivedTarget, false)
  assert.equal(verdict.translation.clamped, false)
})

test('a preferred target above the hard limit is clamped instead of rejected', () => {
  // The core refuses imageTargetBytes > maxImageBytes with its own error; without
  // the clamp the caller would trade one rejection for another.
  const verdict = translateTarget({ ...LEGACY, imageTargetBytes: 8 * 1024 * 1024 })
  assert.equal(verdict.kind, 'translated')
  assert.equal(verdict.translation.imageTargetBytes, 2 * 1024 * 1024)
  assert.equal(verdict.translation.clamped, true)
  assert.equal(verdict.translation.derivedTarget, false)
})

test('an unusable preferred target falls back to the hard limit', () => {
  const verdict = translateTarget({ ...LEGACY, imageTargetBytes: 0 })
  assert.equal(verdict.kind, 'translated')
  assert.equal(verdict.translation.derivedTarget, true)
  assert.equal(verdict.translation.imageTargetBytes, 2 * 1024 * 1024)
})

test('anything that is not an object passes through', () => {
  for (const target of [null, undefined, 'legacy', 42, true]) {
    const verdict = translateTarget(target)
    assert.equal(verdict.kind, 'untouched')
    assert.equal(verdict.reason, 'not-an-object')
  }
})

test("the caller's own object is never mutated", () => {
  const target = { ...LEGACY }
  const before = JSON.stringify(target)
  translateTarget(target)
  assert.equal(JSON.stringify(target), before)
  assert.equal(target.maxBytes, 2 * 1024 * 1024)
  assert.equal(Object.hasOwn(target, 'maxImageBytes'), false)
})

test('the log line names the retired field and both of its replacements', () => {
  const verdict = translateTarget(LEGACY)
  const line = formatTranslation(verdict.translation, 'translate')
  assert.match(line, /translated a legacy image request target/)
  assert.match(line, /maxBytes=2097152 -> maxImageBytes=2097152/)
  assert.match(line, /imageTargetBytes=2097152/)
  assert.match(line, /imageTargetBytes was absent/)
})

test('report mode says it would translate rather than that it did', () => {
  const verdict = translateTarget(LEGACY)
  assert.match(formatTranslation(verdict.translation, 'report'), /would translate/)
  assert.doesNotMatch(formatTranslation(verdict.translation, 'report'), /^image-target-compat: translated/)
})

test('the clamped note appears only for a clamped target', () => {
  const clamped = translateTarget({ ...LEGACY, imageTargetBytes: 8 * 1024 * 1024 })
  const derived = translateTarget(LEGACY)
  assert.match(formatTranslation(clamped.translation, 'translate'), /was clamped/)
  assert.doesNotMatch(formatTranslation(derived.translation, 'translate'), /was clamped/)
})
