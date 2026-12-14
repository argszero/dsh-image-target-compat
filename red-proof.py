"""Red proof for @argszero/dsh-image-target-compat.

Each arm copies the built plugin into its own scratch directory, applies one
exact string replacement to lib/index.js (asserting the string occurs exactly
once), runs the suite there, and records which test names failed. A0 is the
unmutated control: if A0 is not green the harness itself is wrong and every
other arm is meaningless.
"""
import json
import os
import re
import shutil
import subprocess
import sys

SRC = os.path.dirname(os.path.abspath(__file__))
SCRATCH = os.path.join(SRC, "redarm")
LIB = os.path.join("lib", "index.js")

# (arm, behaviour the arm is meant to neuter, old, new)
ARMS = [
    ("A0-control", "nothing — the unmutated build", None, None),

    ("A1-modern-left-alone",
     "a caller that declares the current hard limit is left alone",
     "    if (Object.hasOwn(received, 'maxImageBytes'))\n"
     "        return { kind: 'untouched', reason: 'modern' };",
     "    if (false)\n"
     "        return { kind: 'untouched', reason: 'modern' };"),

    ("A2-unusable-max-bytes",
     "an unusable maxBytes is not turned into a usable one",
     "    if (maxBytes === undefined)\n"
     "        return { kind: 'untouched', reason: 'unusable-max-bytes' };",
     "    if (false)\n"
     "        return { kind: 'untouched', reason: 'unusable-max-bytes' };"),

    ("A3-unusable-dimensions",
     "dimensions this plugin cannot use are left to the core as well",
     "    if (width === undefined || height === undefined)\n"
     "        return { kind: 'untouched', reason: 'unusable-dimensions' };",
     "    if (false)\n"
     "        return { kind: 'untouched', reason: 'unusable-dimensions' };"),

    ("A4-derived-target",
     "the preferred target reuses the hard limit when the caller sent none",
     "    const imageTargetBytes = preferred === undefined ? maxBytes : Math.min(preferred, maxBytes);",
     "    const imageTargetBytes = preferred === undefined ? 1 : Math.min(preferred, maxBytes);"),

    ("A5-clamp",
     "a preferred target above the hard limit is clamped instead of rejected",
     ": Math.min(preferred, maxBytes);",
     ": preferred;"),

    ("A6-retired-field-dropped",
     "the retired field is not forwarded beside its replacement",
     "    delete rest['maxBytes'];",
     "    void rest;"),

    ("A7-caller-not-mutated",
     "the caller's own object is never mutated",
     "    const rest = { ...target };",
     "    const rest = target;"),

    ("A8-mode-off",
     "mode off mounts nothing at all",
     "    if (settings.mode === 'off')\n        return;",
     "    if (false)\n        return;"),

    ("A9-report-does-not-translate",
     "report mode counts a target without changing it",
     "        if (settings.mode === 'report')\n"
     "            return original.call(store, ref, target, signal);",
     "        if (false)\n"
     "            return original.call(store, ref, target, signal);"),

    ("A10-observer",
     "a translation is reported once per call, not twice",
     "        observer.onTranslated?.(verdict.translation);",
     "        void verdict;"),

    ("A11-log-bounded",
     "maxLogged bounds how many lines one mount writes",
     "            if (!settings.report || logged >= settings.maxLogged)",
     "            if (!settings.report)"),

    ("A12-reporting-off",
     "reporting off keeps the translation and drops the log line",
     "            if (!settings.report || logged >= settings.maxLogged)",
     "            if (logged >= settings.maxLogged)"),

    ("A13-disposer-identity",
     "a stale disposer cannot remove a wrapper installed after it",
     "        if (store.readImageRequest !== wrapper)\n            return;",
     "        if (false)\n            return;"),

    ("A14-outer-wrapper-restored",
     "a nested mount restores the outer wrapper instead of the prototype",
     "        if (hadOwn && previous !== undefined) {",
     "        if (false) {"),

    ("A15-effect-registration",
     "apply registers its disposer through the context effect",
     "    ctx.effect(() => dispose);",
     "    void dispose;"),

    ("A16-instance-resolution",
     "apply shadows the service instance even when the context hands back a view",
     "    const store = view[Symbol.for('cordis.original')] ?? view;",
     "    const store = view;"),

    ("A17-unknown-mode",
     "an unrecognized mode reads as translate, not as off",
     "    const mode = config.mode === 'report' || config.mode === 'off' ? config.mode : 'translate';",
     "    const mode = config.mode === 'report' || config.mode === 'off' ? config.mode : 'off';"),

    ("A18-max-logged-validation",
     "a negative or fractional maxLogged fails at load rather than disabling",
     "        throw new Error(`image-target-compat: \\`maxLogged\\` must be a non-negative integer, "
     "got ${String(config.maxLogged)}`);",
     "        void 0;"),

    ("A19-signal-forwarded",
     "the reference and the cancellation signal pass through untouched",
     "        return original.call(store, ref, verdict.target, signal);",
     "        return original.call(store, ref, verdict.target);"),

    ("A20-untranslated-identity",
     "a current-shape call reaches the store as the very object the caller sent",
     "        if (verdict.kind === 'untouched')\n"
     "            return original.call(store, ref, target, signal);",
     "        if (verdict.kind === 'untouched')\n"
     "            return original.call(store, ref, { ...target }, signal);"),

    ("A21-clamped-flag",
     "the clamped note appears only for a clamped target",
     "            clamped: preferred !== undefined && preferred > maxBytes,",
     "            clamped: false,"),

    ("A22-derived-flag",
     "the preferred target reuses the hard limit when the caller sent none",
     "            derivedTarget: preferred === undefined,",
     "            derivedTarget: false,"),

    ("A23-inject-declared",
     "the plugin is a namespace plugin the loader mounts by name",
     "export const inject = ['attachments'];",
     "export const inject = [];"),
]


def build_tree(arm, old, new):
    """Copy the built plugin into a fresh scratch dir and apply one mutation."""
    root = os.path.join(SCRATCH, arm)
    if os.path.exists(root):
        shutil.rmtree(root)
    os.makedirs(root)
    shutil.copytree(os.path.join(SRC, "lib"), os.path.join(root, "lib"))
    shutil.copytree(os.path.join(SRC, "test"), os.path.join(root, "test"))
    shutil.copy2(os.path.join(SRC, "package.json"), os.path.join(root, "package.json"))
    if old is None:
        return root
    path = os.path.join(root, LIB)
    with open(path, encoding="utf-8") as handle:
        source = handle.read()
    occurrences = source.count(old)
    if occurrences != 1:
        raise SystemExit(f"{arm}: pattern occurs {occurrences} times, expected exactly 1")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(source.replace(old, new))
    return root


def run(root):
    """Run the suite in one scratch tree and read its verdict."""
    env = dict(os.environ)
    env["PATH"] = "/Users/argszero/.asdf/installs/nodejs/26.5.0/bin:" + env["PATH"]
    proc = subprocess.run(
        ["node", "--test", "test/rule.spec.mjs", "test/plugin.spec.mjs"],
        cwd=root, capture_output=True, text=True, env=env,
    )
    out = proc.stdout + proc.stderr
    counts = {}
    for key in ("tests", "pass", "fail"):
        match = re.search(rf"^\u2139 {key} (\d+)$", out, re.MULTILINE)
        counts[key] = int(match.group(1)) if match else -1
    failed = []
    seen = set()
    for line in out.splitlines():
        match = re.match(r"^\u2716 (.+?) \(\d", line)
        if match and match.group(1) not in seen:
            seen.add(match.group(1))
            failed.append(match.group(1))
    if not counts or counts.get("tests", -1) < 0:
        raise SystemExit(f"could not read a verdict from:\n{out[-4000:]}")
    return counts, failed, out


def main():
    os.makedirs(SCRATCH, exist_ok=True)
    report = []
    for arm, behaviour, old, new in ARMS:
        root = build_tree(arm, old, new)
        counts, failed, out = run(root)
        report.append({"arm": arm, "behaviour": behaviour, "counts": counts, "failed": failed})
        print(f"\n{'=' * 78}\n{arm}  —  {behaviour}")
        print(f"  tests={counts['tests']} pass={counts['pass']} fail={counts['fail']}")
        for name in failed:
            print(f"  RED: {name}")
        if counts["fail"] == 0:
            print("  ** 0 RED — this arm did not reach the behaviour it claims **")
        with open(os.path.join(SCRATCH, arm + ".log"), "w", encoding="utf-8") as handle:
            handle.write(out)
    control = report[0]
    print(f"\n{'=' * 78}\nSUMMARY")
    print(f"control A0: {control['counts']['pass']}/{control['counts']['tests']} pass, "
          f"{control['counts']['fail']} fail")
    zero = [row["arm"] for row in report[1:] if row["counts"]["fail"] == 0]
    total_red = sum(len(row["failed"]) for row in report[1:])
    for row in report[1:]:
        print(f"  {row['arm']:<32} red={len(row['failed']):<3} "
              f"fail={row['counts']['fail']:<3} {row['behaviour']}")
    print(f"arms with zero red: {zero or 'none'}")
    print(f"named failures across arms: {total_red}")
    with open(os.path.join(SCRATCH, "report.json"), "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)
    if control["counts"]["fail"] != 0:
        sys.exit("control arm is not green — the harness is wrong")
    if zero:
        sys.exit("an arm produced no failure for the behaviour it claims")


if __name__ == "__main__":
    main()
