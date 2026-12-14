#!/usr/bin/env python3
"""Generate data/unicode.json from the Unicode Character Database.

    python3 tools/build-unicode-data.py            # rewrite data/unicode.json
    python3 tools/build-unicode-data.py --check    # exit 1 if it is out of date

Nothing here is hand-typed. Every table is derived from the decompositions in
UnicodeData.txt, the same way the conformance kit derives its expected values,
so the action and the vectors cannot drift apart:

  * a character is a *shaped letter* when its decomposition is one Arabic
    letter (or letter + mark) in one positional form: <isolated>, <final>,
    <initial> or <medial>. That is exactly what a shaper produces, so it is
    exactly what a source file should not contain.
  * a letter's joining behaviour is read off the positional forms it has:
    initial or medial -> dual-joining, final only -> right-joining, isolated
    only -> non-joining. No joining-type table is copied from anywhere.

The ligatures that decompose to whole words or phrases (U+FDF2 ALLAH, U+FDFA
sallallahu alayhi wa sallam, U+FDFD bismillah) are not shaped letters and are
never flagged. They are listed separately so the README can say so out loud.
"""
import argparse
import json
import os
import sys
import unicodedata

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "unicode.json")

TAGS = {"<isolated>": "isolated", "<final>": "final", "<initial>": "initial", "<medial>": "medial"}

# The blocks Arabic-script text lives in. Kept explicit so a Unicode update
# cannot silently widen the scan into unrelated scripts.
ARABIC_BLOCKS = [
    (0x0600, 0x06FF),  # Arabic
    (0x0750, 0x077F),  # Arabic Supplement
    (0x0870, 0x089F),  # Arabic Extended-B
    (0x08A0, 0x08FF),  # Arabic Extended-A
    (0xFB50, 0xFDFF),  # Arabic Presentation Forms-A
    (0xFE70, 0xFEFF),  # Arabic Presentation Forms-B
]


def in_arabic_blocks(cp):
    return any(lo <= cp <= hi for lo, hi in ARABIC_BLOCKS)


def decomposition(cp):
    d = unicodedata.decomposition(chr(cp))
    if not d:
        return None
    parts = d.split()
    if parts[0] in TAGS:
        return TAGS[parts[0]], [int(p, 16) for p in parts[1:]]
    return None


def build():
    shaped = {}
    ligatures = []
    for lo, hi in ARABIC_BLOCKS:
        for cp in range(lo, hi + 1):
            dec = decomposition(cp)
            if not dec:
                continue
            tag, bases = dec
            # A shaped letter is the positional form of one letter (or of a
            # mark drawn on a space). Anything that decomposes to a whole word
            # or phrase is a ligature, not a shaped letter, and is not flagged.
            core = [b for b in bases if b != 0x20]
            if not (1 <= len(core) <= 2) or not all(in_arabic_blocks(b) for b in core):
                ligatures.append(cp)
                continue
            shaped[cp] = {"form": tag, "bases": core}

    # Joining behaviour, read off the positional forms a letter has.
    seen = {}
    for rec in shaped.values():
        if len(rec["bases"]) != 1:
            continue
        base = rec["bases"][0]
        if unicodedata.category(chr(base)) != "Lo":
            continue  # marks are transparent, handled below
        seen.setdefault(base, set()).add(rec["form"])

    dual, right, nonjoin = [], [], []
    for base, forms in seen.items():
        if "initial" in forms or "medial" in forms:
            dual.append(base)
        elif "final" in forms:
            right.append(base)
        else:
            nonjoin.append(base)

    # Transparent: combining marks inside the Arabic blocks. They keep a join
    # alive and take no part in it. Tatweel is excluded: it joins.
    transparent = [
        cp
        for lo, hi in ARABIC_BLOCKS
        if hi < 0xFB50
        for cp in range(lo, hi + 1)
        if unicodedata.category(chr(cp)) in ("Mn", "Me") and cp != 0x0640
    ]

    return {
        "unicode_version": unicodedata.unidata_version,
        "generated_by": "tools/build-unicode-data.py",
        "derivation": {
            "shaped_letters": "UnicodeData.txt single-letter positional decompositions in the Arabic blocks",
            "joining": "initial or medial form present -> dual, final only -> right, isolated only -> non-joining",
        },
        "shaped_letters": {
            "%04X" % cp: {"form": rec["form"], "bases": ["%04X" % b for b in rec["bases"]]}
            for cp, rec in sorted(shaped.items())
        },
        "multi_letter_ligatures": sorted("%04X" % c for c in ligatures),
        "dual_joining": sorted("%04X" % c for c in dual),
        "right_joining": sorted("%04X" % c for c in right),
        "non_joining": sorted("%04X" % c for c in nonjoin),
        "transparent": sorted("%04X" % c for c in transparent),
        "arabic_blocks": [["%04X" % lo, "%04X" % hi] for lo, hi in ARABIC_BLOCKS],
        # Every letter in the Arabic blocks, including the ones that have no
        # positional forms and so never appear in shaped_letters.
        "arabic_letters": sorted(
            "%04X" % cp
            for lo, hi in ARABIC_BLOCKS
            if hi < 0xFB50
            for cp in range(lo, hi + 1)
            if unicodedata.category(chr(cp)) == "Lo"
        ),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    data = build()
    text = json.dumps(data, indent=1, ensure_ascii=True, sort_keys=True) + "\n"
    if args.check:
        try:
            current = open(OUT, encoding="utf-8").read()
        except FileNotFoundError:
            current = ""
        try:
            recorded = json.loads(current)["unicode_version"]
        except (ValueError, KeyError):
            recorded = ""
        if recorded and recorded != data["unicode_version"]:
            # Python carries its own copy of the database, so the same script
            # run on a newer interpreter produces different tables. Say which
            # version made the file instead of failing with a bare diff.
            print(
                "data/unicode.json was generated with Unicode %s; this Python has Unicode %s. "
                "Run the generator with a Python that carries %s (3.10 for Unicode 13), or "
                "regenerate and commit the result." % (recorded, data["unicode_version"], recorded)
            )
            return 1
        if current != text:
            print("data/unicode.json is out of date; run tools/build-unicode-data.py")
            return 1
        print("data/unicode.json matches Unicode %s" % data["unicode_version"])
        return 0
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write(text)
    print(
        "wrote data/unicode.json: %d shaped letters, %d dual, %d right, %d non-joining, "
        "%d transparent, %d multi-letter ligatures (Unicode %s)"
        % (
            len(data["shaped_letters"]),
            len(data["dual_joining"]),
            len(data["right_joining"]),
            len(data["non_joining"]),
            len(data["transparent"]),
            len(data["multi_letter_ligatures"]),
            data["unicode_version"],
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
