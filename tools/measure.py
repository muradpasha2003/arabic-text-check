#!/usr/bin/env python3
"""Measure real implementations against the conformance kit's vectors.

    python3 tools/measure.py --kit /path/to/arabic-shaping-conformance \
                             [--npm-dir /path/to/node_modules] [--out data/measurements.json]

The kit's runner does the measuring (run.mjs --json); this script only knows how
to start each implementation and records the answer, including the failing
vector ids. Nothing here guesses: a library that cannot be started is recorded
as not measured with the reason, and is then absent from the action's data
rather than claimed clean.

The output is checked in as data/measurements.json and merged into
data/libraries.json by tools/build-libraries.py.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

# name, registry, adapter command template, setup note, entry point called.
TARGETS = [
    # npm
    ("naqqash", "npm", "node {kit}/adapters/js/naqqash.mjs", "npm --prefix {kit}/adapters/js install", "default.shape"),
    ("arabic-persian-reshaper", "npm", "node {kit}/adapters/js/arabic-persian-reshaper.mjs", "npm --prefix {kit}/adapters/js install", "ArabicShaper.convertArabic"),
    ("arabic-reshaper", "npm", "node {kit}/adapters/js/javascript-arabic-reshaper.mjs", "npm --prefix {kit}/adapters/js install", "default.reshape"),
    ("js-arabic-reshaper", "npm", "node {npm}/auto.mjs js-arabic-reshaper", "npm install js-arabic-reshaper", "default.reshape"),
    ("@basharh/arabic-reshaper", "npm", "node {npm}/auto.mjs @basharh/arabic-reshaper", "npm install @basharh/arabic-reshaper", "default.convertArabic"),
    ("@devsamhan/arabic-bidi", "npm", "node {npm}/auto.mjs @devsamhan/arabic-bidi", "npm install @devsamhan/arabic-bidi", "default.reshape"),
    ("unicode-arabic-shaping", "npm", "node {npm}/auto.mjs unicode-arabic-shaping", "npm install unicode-arabic-shaping", "default.toPresentationForms"),
    # PyPI
    ("arabic-reshaper", "pypi", "python3 {kit}/adapters/arabic_reshaper/adapter.py", "pip install arabic-reshaper python-bidi", "arabic_reshaper.reshape"),
    ("pyarabicshaping", "pypi", "python3 {kit}/adapters/python/auto.py pyarabicshaping", "pip install pyarabicshaping", "module.arabic_shape"),
    ("devsamhan-arabic-bidi", "pypi", "python3 {kit}/adapters/python/auto.py devsamhan_arabic_bidi", "pip install devsamhan-arabic-bidi", "module.reshape"),
    ("kurdish-reshaper", "pypi", "python3 {kit}/adapters/python/auto.py kurdish_reshaper", "pip install kurdish-reshaper", "module.reshape"),
    ("nima-persianguard", "pypi", "python3 {kit}/adapters/python/auto.py nima_persianguard", "pip install nima-persianguard", "module.shape"),
]


def run(cmd, cwd=None):
    return subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True, text=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kit", required=True)
    ap.add_argument("--npm-dir", help="directory holding the auto.mjs shim and its node_modules")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "measurements.json"))
    ap.add_argument("--only", help="comma-separated library names")
    args = ap.parse_args()

    kit = os.path.abspath(args.kit)
    npm = os.path.abspath(args.npm_dir) if args.npm_dir else kit
    only = set(args.only.split(",")) if args.only else None
    rows = []
    for name, registry, adapter, setup, entry in TARGETS:
        if only and name not in only:
            continue
        cmd = adapter.format(kit=kit, npm=npm)
        res = run('node {kit}/run.mjs --adapter "{cmd}" --json'.format(kit=kit, cmd=cmd))
        row = {
            "library": name,
            "registry": registry,
            "entry": entry,
            "adapter": adapter,
            "setup": setup,
        }
        payload = None
        if res.stdout.strip():
            try:
                payload = json.loads(res.stdout)
            except json.JSONDecodeError:
                payload = None
        if payload is None:
            row["status"] = "not_measured"
            row["reason"] = (res.stderr.strip().splitlines() or ["no output"])[0][:300]
        else:
            row.update(
                status="tested",
                vectors=payload["vectors"],
                pass_=payload["pass"],
                fail=payload["fail"],
                unsupported=payload["unsupported"],
                disputed_misses=payload["disputed_misses"],
                failing=[
                    {"id": f["id"], "category": f["category"], "rule": f["rule"]}
                    for f in payload["failures"]
                    if not f["disputed"]
                ],
                disputed_failing=[f["id"] for f in payload["failures"] if f["disputed"]],
            )
            row["pass"] = row.pop("pass_")
        rows.append(row)
        print("%-26s %s" % (name, row.get("status")))

    out = {
        "generated": "recorded by tools/measure.py",
        "kit": {"vectors": 37, "vector_file": "vectors/vectors.json"},
        "runs": rows,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print("wrote", args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
