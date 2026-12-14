# @argszero/dsh-image-target-compat

A third-party image plugin built before DSH 0.2.3 sends an image request target the core now rejects. This bridges it, so images work again without waiting for that plugin's next release.

## The gap

The 0.2.3 line split one request byte limit into two: `maxBytes` became `maxImageBytes` (a hard limit) plus `imageTargetBytes` (a preferred target). `validateTarget()` refuses the retired shape at `packages/attachment/attachment-local/src/request-image.ts:63`:

```
Image request maxImageBytes must be a positive integer.        (INVALID_ATTACHMENT_REF)
```

The project documented the migration — `docs/upgrade-guide/v0.2.2-rc.5/pi-image-resize-defaults/guide.md:21` tells `ImageRequestTarget` consumers to replace `maxBytes` and supply `imageTargetBytes` — but a plugin that skipped that guide cannot be fixed from the outside.

The failure is hard to read from the inside, which is what makes it worth a plugin. A stale image plugin usually builds its target only when a cold-start cache is empty, so text requests keep working, every image request fails, and the message names a field the plugin's author never wrote. Reported in Discussion #15565 against `dsh-volcengine-plugin@0.8.5`, where `INVALID_ATTACHMENT_REF` and a passing text path made the core look broken.

## What it does

It shadows `readImageRequest` on the attachment service and translates the legacy target there, at the one method that accepts it:

| the caller sent | what the store receives |
| --- | --- |
| `{ width, height, maxBytes }` | `{ width, height, maxImageBytes: maxBytes, imageTargetBytes: maxBytes }` |
| `{ width, height, maxBytes, imageTargetBytes: n }`, `n ≤ maxBytes` | the same, with `n` kept |
| `{ width, height, maxBytes, imageTargetBytes: n }`, `n > maxBytes` | `n` clamped to `maxBytes` |
| `{ width, height, maxImageBytes: … }` | unchanged — the same object, not a copy |
| anything unusable | unchanged, so the core's own message stays authoritative |

Reusing the hard limit as the preferred target is deliberate: the pre-rename type carried one limit and no preferred target, so nothing is reduced toward a target that did not exist, and the result matches what the plugin got before the rename.

## Install

```sh
dsh plugin add github:argszero/dsh-image-target-compat#v0.1.0
```

No npm release; the git channel is the distribution channel. Mounted, it starts working at the next image request.

## Configuration

Every key is optional.

| key | default | meaning |
| --- | --- | --- |
| `mode` | `'translate'` | `'translate'` bridges the legacy shape; `'report'` counts it and changes nothing; `'off'` mounts nothing |
| `report` | `true` | one log line per translation, bounded by `maxLogged` |
| `maxLogged` | `5` | translations logged per mount before logging stops; `0` silences the lines and keeps the translations |

```yaml
- insert:
    - id: image-target-compat
      name: '@argszero/dsh-image-target-compat'
      config:
        mode: report
```

An unrecognized `mode` reads as `translate`, not as `off`: a typo should not quietly stop bridging a name the core rejects. A negative or fractional `maxLogged` throws at load rather than disabling the plugin.

`mode: report` is the measurement to reach for before trusting the bridge — it logs what it would have translated and leaves the failure in place, so the count is evidence rather than a claim.

## What it deliberately does not do

- **It does not change the core contract.** `validateTarget()` keeps rejecting the retired shape for anyone who sends it after migration; this plugin translates at the boundary instead of teaching the core the old spelling.
- **It does not invent dimensions.** A target without usable `width`/`height` is passed through, because the core's message about those fields is the more precise one.
- **It does not translate a target that already declares `maxImageBytes`.** That caller has migrated; an unusable value there is a different defect and the core should name it.
- **It does not cover direct `readRequestImageFile` / `requestImageVariantId` callers.** The guide already requires those to pass resolved resize controls, and they never touch the store method this plugin wraps.
- **It does not silently repair a plugin.** Every translation is one log line, bounded, naming the retired field and both replacements, so a stale dependency becomes visible instead of staying invisible.
- **It does not survive its own unmount.** Unloading restores the store: the inherited method when there was no own property, and an outer plugin's wrapper when there was one. A wrapper installed after this one is left in place.

## Tests

39 cases across `test/rule.spec.mjs` and `test/plugin.spec.mjs`. The suite pins the identities that matter — a target needing no translation reaches the store as the very object the caller sent — and the disposal order: an inner mount restores an outer wrapper rather than the prototype, and a stale disposer cannot remove a wrapper installed after it.

## Licence

MIT.
