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
/** Cordis plugin name used by loader diagnostics. */
export const name = 'image-target-compat';
/**
 * The attachment store must be mounted before this plugin installs: it wraps
 * one of the store's methods, and a plugin that reads a service without
 * declaring it throws `cannot get property ... without inject`.
 */
export const inject = ['attachments'];
/** How many translations are logged before logging stops for this mount. */
const DEFAULT_MAX_LOGGED = 5;
/**
 * A positive safe integer, or undefined for anything else.
 * @param value - the received field.
 * @returns the number when it can be used as a limit.
 */
function limitOf(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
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
export function translateTarget(target) {
    if (target === null || typeof target !== 'object')
        return { kind: 'untouched', reason: 'not-an-object' };
    const received = target;
    // A caller that declares the current hard limit at all has already migrated, so
    // it needs nothing: the rename is the only shape this plugin bridges. This is a
    // presence test rather than a validity test on purpose — an unusable
    // `maxImageBytes` is a different mistake, and the core's own message names it.
    if (Object.hasOwn(received, 'maxImageBytes'))
        return { kind: 'untouched', reason: 'modern' };
    const maxBytes = limitOf(received.maxBytes);
    if (maxBytes === undefined)
        return { kind: 'untouched', reason: 'unusable-max-bytes' };
    const width = limitOf(received.width);
    const height = limitOf(received.height);
    if (width === undefined || height === undefined)
        return { kind: 'untouched', reason: 'unusable-dimensions' };
    const preferred = limitOf(received.imageTargetBytes);
    // The pre-rename type carried one limit and no preferred target, so reusing the
    // hard limit as the target reproduces the old behaviour exactly: nothing is
    // reduced toward a target that did not exist. A caller that did send a target
    // keeps it, clamped to the hard limit the core enforces.
    const imageTargetBytes = preferred === undefined ? maxBytes : Math.min(preferred, maxBytes);
    const rest = { ...target };
    // The retired field is dropped rather than forwarded beside its replacement, so
    // a later reader cannot mistake the stale one for the effective limit.
    delete rest['maxBytes'];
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
    };
}
/**
 * The line a deployment log carries for one translated target.
 * @param translation - what the translation did.
 * @param mode - the resolved mode, so a report-only mount says so.
 * @returns one line naming the retired field and the two that replaced it.
 */
export function formatTranslation(translation, mode) {
    const verdict = mode === 'report' ? 'would translate' : 'translated';
    const note = translation.clamped
        ? '; the caller imageTargetBytes exceeded maxBytes and was clamped'
        : translation.derivedTarget
            ? '; imageTargetBytes was absent, so the hard limit is reused as the preferred target'
            : '';
    return `image-target-compat: ${verdict} a legacy image request target`
        + ` (maxBytes=${translation.maxBytes} -> maxImageBytes=${translation.maxImageBytes}`
        + `, imageTargetBytes=${translation.imageTargetBytes})${note}`;
}
/**
 * Resolve configuration. An unrecognized mode reads as `translate`, not as
 * `off`: a typo should not quietly stop bridging a name the core now rejects.
 * @param config - what the loader entry passed.
 * @returns the resolved settings.
 */
export function normalizeConfig(config = {}) {
    const mode = config.mode === 'report' || config.mode === 'off' ? config.mode : 'translate';
    const maxLogged = config.maxLogged ?? DEFAULT_MAX_LOGGED;
    if (config.maxLogged !== undefined && (!Number.isSafeInteger(maxLogged) || maxLogged < 0)) {
        throw new Error(`image-target-compat: \`maxLogged\` must be a non-negative integer, got ${String(config.maxLogged)}`);
    }
    return { mode, report: config.report ?? true, maxLogged };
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
export function mountTranslation(store, settings, observer = {}) {
    const hadOwn = Object.hasOwn(store, 'readImageRequest');
    const previous = hadOwn ? store.readImageRequest : undefined;
    const original = store.readImageRequest;
    const wrapper = async function readImageRequest(ref, target, signal) {
        const verdict = translateTarget(target);
        if (verdict.kind === 'untouched')
            return original.call(store, ref, target, signal);
        // The observer is a programmatic hook, so it sees every translation; bounding
        // the log volume is the mounting site's business, not the wrapper's.
        observer.onTranslated?.(verdict.translation);
        if (settings.mode === 'report')
            return original.call(store, ref, target, signal);
        return original.call(store, ref, verdict.target, signal);
    };
    Object.defineProperty(store, 'readImageRequest', {
        value: wrapper,
        writable: true,
        configurable: true,
        enumerable: false,
    });
    return () => {
        // Only this mount's own wrapper is removed. Identity is the test, not a brand
        // on the function: every wrapper this plugin installs would carry the same
        // brand, so a brand cannot tell an outer mount's wrapper from this one, and a
        // stale disposer would delete the newer wrapper and remove the translation
        // entirely. A wrapper installed after this one is left for its own disposer.
        if (store.readImageRequest !== wrapper)
            return;
        if (hadOwn && previous !== undefined) {
            Object.defineProperty(store, 'readImageRequest', {
                value: previous,
                writable: true,
                configurable: true,
                enumerable: false,
            });
            return;
        }
        delete store.readImageRequest;
    };
}
/**
 * Install the translation for as long as this plugin is mounted.
 * @param ctx - the plugin context.
 * @param config - what the loader entry passed.
 */
export function apply(ctx, config = {}) {
    const settings = normalizeConfig(config);
    if (settings.mode === 'off')
        return;
    const view = ctx.attachments;
    // A traced view rebinds `ctx` and the services it touches; the method has to be
    // shadowed on the instance every view resolves to.
    const store = view[Symbol.for('cordis.original')] ?? view;
    let logged = 0;
    const dispose = mountTranslation(store, settings, {
        onTranslated: (translation) => {
            if (!settings.report || logged >= settings.maxLogged)
                return;
            logged += 1;
            const mode = settings.mode === 'report' ? 'report' : 'translate';
            ctx.logger.info(formatTranslation(translation, mode));
        },
    });
    // `effect` registers the returned disposer against this fiber, so unmounting the
    // plugin restores the store instead of leaving a wrapper behind.
    ctx.effect(() => dispose);
}
