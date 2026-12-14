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
import type { Context } from '@deepseek-ai/cordis';
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "image-target-compat";
/**
 * The attachment store must be mounted before this plugin installs: it wraps
 * one of the store's methods, and a plugin that reads a service without
 * declaring it throws `cannot get property ... without inject`.
 */
export declare const inject: string[];
/** What the loader entry may pass. */
export interface Config {
    /** `translate` bridges the legacy shape; `report` only counts it; `off` mounts nothing. */
    mode?: 'translate' | 'report' | 'off';
    /** Whether each translation gets a log line, bounded by `maxLogged`; defaults to `true`. */
    report?: boolean;
    /** Translations logged per mount before logging stops; defaults to `5`. */
    maxLogged?: number;
}
/** Resolved configuration. */
export interface Settings {
    readonly mode: 'translate' | 'report' | 'off';
    readonly report: boolean;
    readonly maxLogged: number;
}
/** A request target as it arrived, possibly in the pre-rename shape. */
export interface ReceivedTarget {
    readonly width?: unknown;
    readonly height?: unknown;
    readonly maxBytes?: unknown;
    readonly maxImageBytes?: unknown;
    readonly imageTargetBytes?: unknown;
}
/** The target forwarded after translation. */
export interface TranslatedTarget {
    readonly width: number;
    readonly height: number;
    readonly maxImageBytes: number;
    readonly imageTargetBytes: number;
}
/** What the translation did, in the terms the caller wrote. */
export interface Translation {
    /** The legacy `maxBytes` the caller sent. */
    readonly maxBytes: number;
    /** The hard limit that replaced it. */
    readonly maxImageBytes: number;
    /** The preferred target forwarded beside it. */
    readonly imageTargetBytes: number;
    /** Whether a caller-supplied `imageTargetBytes` exceeded `maxBytes` and had to be clamped. */
    readonly clamped: boolean;
    /** Whether the caller supplied no usable `imageTargetBytes`, so the hard limit was reused. */
    readonly derivedTarget: boolean;
}
/** The verdict on one received target. */
export type TargetVerdict = {
    readonly kind: 'translated';
    readonly target: TranslatedTarget;
    readonly translation: Translation;
} | {
    readonly kind: 'untouched';
    readonly reason: 'modern' | 'not-an-object' | 'unusable-max-bytes' | 'unusable-dimensions';
};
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
export declare function translateTarget(target: unknown): TargetVerdict;
/**
 * The line a deployment log carries for one translated target.
 * @param translation - what the translation did.
 * @param mode - the resolved mode, so a report-only mount says so.
 * @returns one line naming the retired field and the two that replaced it.
 */
export declare function formatTranslation(translation: Translation, mode: 'translate' | 'report'): string;
/**
 * Resolve configuration. An unrecognized mode reads as `translate`, not as
 * `off`: a typo should not quietly stop bridging a name the core now rejects.
 * @param config - what the loader entry passed.
 * @returns the resolved settings.
 */
export declare function normalizeConfig(config?: Config): Settings;
/** The shape of the store method this plugin wraps. */
interface ReadImageRequest {
    (ref: unknown, target: unknown, signal?: AbortSignal): Promise<unknown>;
}
/** The slice of the attachment service this plugin needs. */
interface AttachmentsLike {
    readImageRequest: ReadImageRequest;
}
/** What a mount reports through. */
export interface Observer {
    onTranslated?: (translation: Translation) => void;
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
export declare function mountTranslation(store: AttachmentsLike, settings: Settings, observer?: Observer): () => void;
/**
 * Install the translation for as long as this plugin is mounted.
 * @param ctx - the plugin context.
 * @param config - what the loader entry passed.
 */
export declare function apply(ctx: Context, config?: Config): void;
export {};
//# sourceMappingURL=index.d.ts.map