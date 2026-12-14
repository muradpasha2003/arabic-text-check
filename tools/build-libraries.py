#!/usr/bin/env python3
"""Build data/libraries.json, the table the action checks dependencies against.

    python3 tools/build-libraries.py --kit /path/to/arabic-shaping-conformance

Inputs, all of them produced by real runs rather than typed by hand:

  data/measurements.json   per-vector results from tools/measure.py
  <kit>/results/weekly.jsonl   versions, homepages and the bidi conformance runs
  <kit>/results/census.json    every package the census looked at, measured or not

Output: data/libraries.json. A library appears under "measured" only when a run
produced a row for it. A package that is in the census but was never measured is
listed under "census" with no verdict, so the action can say "known, not
measured" and never "clean".
"""
import argparse
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "libraries.json")
MEASUREMENTS = os.path.join(ROOT, "data", "measurements.json")

KIT = {
    "repo": "https://github.com/muradpasha2003/arabic-shaping-conformance",
    "site": "https://muradpasha2003.github.io/arabic-shaping-conformance/",
    "results": "https://github.com/muradpasha2003/arabic-shaping-conformance/blob/main/RESULTS.md",
    "bidi_results": "https://github.com/muradpasha2003/arabic-shaping-conformance/blob/main/bidi/RESULTS.md",
}


def shorten(text, limit):
    """First sentence of a vector's rule, trimmed at a word boundary."""
    text = " ".join(text.split())
    first = text.split(". ")[0].rstrip(".")
    if len(first) <= limit:
        return first + "."
    cut = first[:limit].rsplit(" ", 1)[0]
    return cut + "..."


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kit", required=True)
    ap.add_argument("--out", default=OUT)
    args = ap.parse_args()

    measurements = load(MEASUREMENTS)
    weekly = [json.loads(line) for line in open(os.path.join(args.kit, "results", "weekly.jsonl"), encoding="utf-8") if line.strip()]
    census = load(os.path.join(args.kit, "results", "census.json"))
    vectors = {v["id"]: v for v in load(os.path.join(args.kit, "vectors", "vectors.json"))["vectors"]}

    # The JS adapters are pinned in the kit's own adapters/js/package.json, which
    # is where their measured version comes from when the weekly log has no row.
    pinned = {}
    try:
        pinned_path = os.path.join(args.kit, "adapters", "js", "package.json")
        for name, ver in load(pinned_path).get("dependencies", {}).items():
            pinned[("npm", name)] = ver
    except (FileNotFoundError, KeyError, ValueError):
        pass
    census_home = {
        (c["registry"], c["name"]): c.get("homepage", "")
        for c in census["candidates"]
    }

    # version, homepage and date per (registry, library) from the kit's own log
    meta = {}
    bidi = []
    for row in weekly:
        if row.get("kind") == "bidi":
            bidi.append(row)
            continue
        key = (row.get("registry"), row["library"])
        meta[key] = row
        if row.get("registry") is None:
            # rows written before the census carried a registry still name the
            # library; match them on the name alone rather than lose the version
            meta.setdefault(("name-only", row["library"]), row)

    measured = []
    for run in measurements["runs"]:
        if run.get("status") != "tested":
            continue
        key = (run["registry"], run["library"])
        m = meta.get(key, {})
        loose = meta.get(("name-only", run["library"]), {})
        entry = {
            "registry": run["registry"],
            "name": run["library"],
            "kind": "shaping",
            # exact row, then the pinned version, then a row written before the
            # census carried a registry
            "version": m.get("version") or pinned.get(key, "") or loose.get("version", ""),
            "date": m.get("date") or loose.get("date", ""),
            "homepage": m.get("homepage") or census_home.get(key, "") or loose.get("homepage", ""),
            "entry": run.get("entry", ""),
            "vectors": run["vectors"],
            "pass": run["pass"],
            "fail": run["fail"],
            "unsupported": run["unsupported"],
            "disputed_misses": run["disputed_misses"],
            "failing": [
                {
                    "id": f["id"],
                    "category": f["category"],
                    "why": shorten(vectors[f["id"]]["rule"], 140),
                }
                for f in run["failing"]
            ],
        }
        measured.append(entry)

    # The bidi engines are a different measurement (Unicode's own 91,610-case
    # file, not our 37 vectors), so they are kept apart and never mixed into a
    # pass/fail count that means something else.
    bidi_rows = []
    for row in bidi:
        name = row["library"].split(",")[0].strip()
        if name.lower().startswith("icu"):
            continue  # a C library, not something a manifest declares
        version = ""
        m = re.match(r"^" + re.escape(name) + r"\s+([^,\s]+)", row["version"])
        if m:
            version = m.group(1)
        bidi_rows.append(
            {
                "registry": "pypi" if name.startswith("python-bidi") else "npm",
                "name": name,
                "path": row["library"].split(",", 1)[1].strip() if "," in row["library"] else "",
                "version": version,
                "date": row["date"],
                "basis": row["basis"],
                "cases": row["cases"],
                "mismatches": row["mismatches"],
            }
        )

    measured_names = {(m["registry"], m["name"]) for m in measured} | {(b["registry"], b["name"]) for b in bidi_rows}
    known = []
    for cand in census["candidates"]:
        if cand.get("bucket") not in ("shaping", "bidi"):
            continue
        key = (cand["registry"], cand["name"])
        if key in measured_names:
            continue
        known.append(
            {
                "registry": cand["registry"],
                "name": cand["name"],
                "bucket": cand["bucket"],
                "version": cand.get("version", ""),
                "homepage": cand.get("homepage", ""),
            }
        )

    out = {
        "generated": "tools/build-libraries.py",
        "kit": KIT,
        "vectors": {"count": len(vectors), "unicode_version": load(os.path.join(args.kit, "vectors", "vectors.json")).get("unicode_version")},
        "measured_on": max((m["date"] for m in measured if m.get("date")), default=""),
        "measured": sorted(measured, key=lambda r: (r["registry"], r["name"])),
        "bidi": sorted(bidi_rows, key=lambda r: (r["registry"], r["name"])),
        "census": sorted(known, key=lambda r: (r["registry"], r["name"])),
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(
        "wrote %s: %d measured shaping libraries, %d bidi engines, %d census-only packages"
        % (args.out, len(out["measured"]), len(out["bidi"]), len(out["census"]))
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
