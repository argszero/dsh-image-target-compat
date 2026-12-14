/**
 * Legacy `ImageRequestTarget` compatibility for third-party image plugins.
 *
 * The 0.2.3 line split the single request byte limit into a hard limit and a
 * preferred target: `maxBytes` became `maxImageBytes` plus `imageTargetBytes`,
 * and `validateTarget()` rejects the old shape with
 * `Image request maxImageBytes must be a positive integer.`
 * (`packages/attachment/attachment-local/src/request-image.ts:63`, code
 * `INVALID_ATTACHMENT_REF`). The project documented the migration in
 * `docs/upgrade-guide/v0.2.2-rc.5/pi-image-resize-defaults/guide.md`, which
 * tells `ImageRequestTarget` consumers to replace `maxBytes`.
 *
 * A third-party image plugin built against the older line still sends
 * `{ width, height, maxBytes }`. Text requests keep working, every image
 * request fails, and the error names a field that plugin never wrote — so the
 * failure reads as a core defect rather than as a stale dependency.
 *
 * This plugin translates the legacy shape at the one method that accepts it,
 * `readImageRequest`. It is a bridge for the plugins that skipped the guide,
 * not a second contract: the core keeps its validation, and a target that is
 * wrong for any other reason is passed through untouched so the core's own
 * message stays authoritative.
 *
 * @module @argszero/dsh-image-target-compat
 */

import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'image-target-compat'

/**
 * The attachment store must be mounted before this plugin installs: it wraps
 * one of the store's methods, and a plugin that reads a service without
 * declaring it throws `cannot get property ... without inject`.
 */
export const inject = ['attachments']

/** How many translations are logged before logging stops for this mount. */
const DEFAULT_MAX_LOGGED = 5

/** What the loader entry may pass. */
export interface Config {
  /** `translate` bridges the legacy shape; `report` only counts it; `off` mounts nothing. */
  mode?: 'translate' | 'report' | 'off'
  /** Whether each translation gets a log line, bounded by `maxLogged`; defaults to `true`. */
  report?: boolean
  /** Translations logged per mount before logging stops; defaults to `5`. */
  maxLogged?: number
}

/** Resolved configuration. */
export interface Settings {
  readonly mode: 'translate' | 'report' | 'off'
  readonly report: boolean
  readonly maxLogged: number
}

/** A request target as it arrived, possibly in the pre-rename shape. */
export interface ReceivedTarget {
  readonly width?: unknown
  readonly height?: unknown
  readonly maxBytes?: unknown
  readonly maxImageBytes?: unknown
  readonly imageTargetBytes?: unknown
}

/** The target forwarded after translation. */
export interface TranslatedTarget {
  readonly width: number
  readonly height: number
  readonly maxImageBytes: number
  readonly imageTargetBytes: number
}

/** What the translation did, in the terms the caller wrote. */
export interface Translation {
  /** The legacy `maxBytes` the caller sent. */
  readonly maxBytes: number
  /** The hard limit that replaced it. */
  readonly maxImageBytes: number
  /** The preferred target forwarded beside it. */
  readonly imageTargetBytes: number
  /** Whether a caller-supplied `imageTargetBytes` exceeded `maxBytes` and had to be clamped. */
  readonly clamped: boolean
  /** Whether the caller supplied no usable `imageTargetBytes`, so the hard limit was reused. */
  readonly derivedTarget: boolean
}

/** The verdict on one received target. */
export type TargetVerdict =
  | { readonly kind: 'translated'; readonly target: TranslatedTarget; readonly translation: Translation }
  | {
    readonly kind: 'untouched'
    readonly reason: 'modern' | 'not-an-object' | 'unusable-max-bytes' | 'unusable-dimensions'
  }

/**
 * A positive safe integer, or undefined for anything else.
 * @param value - the received field.
 * @returns the number when it can be used as a limit.
 */
function limitOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * Translate one received request target from the pre-rename shape.
 *
 * A translation happens only when the caller sent a usable legacy `maxBytes`,
 * no `maxImageBytes`, and usable dimensions. Every other shape is returned
 * untouched: this plugin exists to bridge one rename, and answering a different
 * defect with a translation would hide the core's own message.
 * @param target - the target the caller passed to `readImageRequest`.
 * @returns the translated target, or the reason it was left alone.
 */
export function translateTarget(target: unknown): TargetVerdict {
  if (target === null || typeof target !== 'object') return { kind: 'untouched', reason: 'not-an-object' }
  const received = target as ReceivedTarget
  // A caller that declares the current hard limit at all has already migrated, so
  // it needs nothing: the rename is the only shape this plugin bridges. This is a
  // presence test rather than a validity test on purpose — an unusable
  // `maxImageBytes` is a different mistake, and the core's own message names it.
  if (Object.hasOwn(received, 'maxImageBytes')) return { kind: 'untouched', reason: 'modern' }
  const maxBytes = limitOf(received.maxBytes)
  if (maxBytes === undefined) return { kind: 'untouched', reason: 'unusable-max-bytes' }
  const width = limitOf(received.width)
  const height = limitOf(received.height)
  if (width === undefined || height === undefined) return { kind: 'untouched', reason: 'unusable-dimensions' }
  const preferred = limitOf(received.imageTargetBytes)
  // The pre-rename type carried one limit and no preferred target, so reusing the
  // hard limit as the target reproduces the old behaviour exactly: nothing is
  // reduced toward a target that did not exist. A caller that did send a target
  // keeps it, clamped to the hard limit the core enforces.
  const imageTargetBytes = preferred === undefined ? maxBytes : Math.min(preferred, maxBytes)
  const rest: Record<string, unknown> = { ...(target as Record<string, unknown>) }
  // The retired field is dropped rather than forwarded beside its replacement, so
  // a later reader cannot mistake the stale one for the effective limit.
  delete rest['maxBytes']
  return {
    kind: 'translated',
    target: { ...rest, width, height, maxImageBytes: maxBytes, imageTargetBytes },
    translation: {
      maxBytes,
      maxImageBytes: maxBytes,
      imageTargetBytes,
      clamped: preferred !== undefined && preferred > maxBytes,
      derivedTarget: preferred === undefined,
    },
  }
}

/**
 * The line a deployment log carries for one translated target.
 * @param translation - what the translation did.
 * @param mode - the resolved mode, so a report-only mount says so.
 * @returns one line naming the retired field and the two that replaced it.
 */
export function formatTranslation(translation: Translation, mode: 'translate' | 'report'): string {
  const verdict = mode === 'report' ? 'would translate' : 'translated'
  const note = translation.clamped
    ? '; the caller imageTargetBytes exceeded maxBytes and was clamped'
    : translation.derivedTarget
      ? '; imageTargetBytes was absent, so the hard limit is reused as the preferred target'
      : ''
  return `image-target-compat: ${verdict} a legacy image request target`
    + ` (maxBytes=${translation.maxBytes} -> maxImageBytes=${translation.maxImageBytes}`
    + `, imageTargetBytes=${translation.imageTargetBytes})${note}`
}

/**
 * Resolve configuration. An unrecognized mode reads as `translate`, not as
 * `off`: a typo should not quietly stop bridging a name the core now rejects.
 * @param config - what the loader entry passed.
 * @returns the resolved settings.
 */
export function normalizeConfig(config: Config = {}): Settings {
  const mode = config.mode === 'report' || config.mode === 'off' ? config.mode : 'translate'
  const maxLogged = config.maxLogged ?? DEFAULT_MAX_LOGGED
  if (config.maxLogged !== undefined && (!Number.isSafeInteger(maxLogged) || maxLogged < 0)) {
    throw new Error(`image-target-compat: \`maxLogged\` must be a non-negative integer, got ${String(config.maxLogged)}`)
  }
  return { mode, report: config.report ?? true, maxLogged }
}

/** The shape of the store method this plugin wraps. */
interface ReadImageRequest {
  (ref: unknown, target: unknown, signal?: AbortSignal): Promise<unknown>
}

/** The slice of the attachment service this plugin needs. */
interface AttachmentsLike {
  readImageRequest: ReadImageRequest
}

/** What a mount reports through. */
export interface Observer {
  onTranslated?: (translation: Translation) => void
}

/**
 * Install the translation on one attachment store.
 *
 * The wrapper is an own property of the service instance, so every caller
 * reaches it whatever view resolved the service. Disposal restores the previous
 * state: the inherited prototype method when there was no own property, and the
 * previous own value when an outer mount had installed one.
 * @param store - the attachment service instance.
 * @param settings - resolved configuration.
 * @param observer - receives one call per translated target.
 * @returns the disposer that restores the store.
 */
export function mountTranslation(
  store: AttachmentsLike,
  settings: Settings,
  observer: Observer = {},
): () => void {
  const hadOwn = Object.hasOwn(store, 'readImageRequest')
  const previous = hadOwn ? store.readImageRequest : undefined
  const original: ReadImageRequest = store.readImageRequest

  const wrapper = async function readImageRequest(
    this: unknown,
    ref: unknown,
    target: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const verdict = translateTarget(target)
    if (verdict.kind === 'untouched') return original.call(store, ref, target, signal)
    // The observer is a programmatic hook, so it sees every translation; bounding
    // the log volume is the mounting site's business, not the wrapper's.
    observer.onTranslated?.(verdict.translation)
    if (settings.mode === 'report') return original.call(store, ref, target, signal)
    return original.call(store, ref, verdict.target, signal)
  }

  Object.defineProperty(store, 'readImageRequest', {
    value: wrapper,
    writable: true,
    configurable: true,
    enumerable: false,
  })

  return () => {
    // Only this mount's own wrapper is removed. Identity is the test, not a brand
    // on the function: every wrapper this plugin installs would carry the same
    // brand, so a brand cannot tell an outer mount's wrapper from this one, and a
    // stale disposer would delete the newer wrapper and remove the translation
    // entirely. A wrapper installed after this one is left for its own disposer.
    if (store.readImageRequest !== wrapper) return
    if (hadOwn && previous !== undefined) {
      Object.defineProperty(store, 'readImageRequest', {
        value: previous,
        writable: true,
        configurable: true,
        enumerable: false,
      })
      return
    }
    delete (store as Partial<AttachmentsLike>).readImageRequest
  }
}

/**
 * Install the translation for as long as this plugin is mounted.
 * @param ctx - the plugin context.
 * @param config - what the loader entry passed.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const settings = normalizeConfig(config)
  if (settings.mode === 'off') return
  const view = (ctx as unknown as { attachments: AttachmentsLike }).attachments
  // A traced view rebinds `ctx` and the services it touches; the method has to be
  // shadowed on the instance every view resolves to.
  const store = (view as unknown as { [key: symbol]: AttachmentsLike | undefined })[Symbol.for('cordis.original')] ?? view
  let logged = 0
  const dispose = mountTranslation(store, settings, {
    onTranslated: (translation) => {
      if (!settings.report || logged >= settings.maxLogged) return
      logged += 1
      const mode = settings.mode === 'report' ? 'report' : 'translate'
      ctx.logger.info(formatTranslation(translation, mode))
    },
  })
  // `effect` registers the returned disposer against this fiber, so unmounting the
  // plugin restores the store instead of leaving a wrapper behind.
  ctx.effect(() => dispose)
}
