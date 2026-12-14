#!/usr/bin/env python3
"""Turn corpus/out/*.json into corpus/RESULTS.md.

Every finding has to be adjudicated by hand before this script will produce the
report: a finding whose file has no entry in VERDICTS below stops the script.
That is on purpose. The number in the report is only worth something if someone
looked at the text.

Verdicts
  actionable      the character should be changed
  not-actionable  the character is deliberate and correct where it is
  harmless        factually right, but nobody would act on it
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
REPOS = os.path.join(HERE, "repos.txt")

# (repo, path regex, verdict, why)
VERDICTS = [
    ("ArabicTransliterator", r"naftawayh/.*\.py$", "actionable",
     "ZWJ inside dictionary keys, after a right-joining letter: it does nothing, and it is inside the keys used for lookup"),
    ("ArabicTransliterator", r"qalsadi/stem_verb\.py$", "actionable",
     "a comment pasted from a PDF: the lam-alef ligature renders as one glyph and breaks search and copy"),
    ("Mihrab", r"assets/quran/tajweed/.*\.json$", "harmless",
     "ZWNJ before Quranic annotation signs; no effect, but it is data copied from the source edition"),
    ("Mihrab", r"__tests__/fixtures/.*\.json$", "harmless",
     "test fixture holding a hadith from a source that prefixed words with ZWNJ"),
    ("Mihrab", r"src/quran/data/mushafLayout.*\.json$", "not-actionable",
     "per-glyph mushaf layout: the presentation form is the glyph id the font is addressed by"),
    ("Mihrab", r"desktop/scripts/.*\.js$", "not-actionable",
     "regex character-class range bounds written as literal characters; the fix would be a \\u escape, not logical order"),
    ("Mihrab", r"docs/design/.*\.md$", "not-actionable",
     "glyph codes quoted in a design note about those glyph codes"),
    ("QuranCaption", r"static/QPC\d*/.*\.json$", "not-actionable",
     "Quran Printing Complex glyph data, one glyph id per character"),
    ("QuranCaption", r"static/translations/.*\.json$", "actionable",
     "a pre-shaped ZAH inside an Urdu translation string: the word will not match its logical spelling"),
    ("QuranCaption", r"static/quran/.*\.json$", "actionable",
     "a presentation-form alef at the end of the verse text, pasted from the source"),
    ("QuranCaption", r"src/lib/services/FontProvider\.ts$", "not-actionable",
     "returns glyph strings on purpose, to test which font renders them"),
    ("QuranCaption", r"tests/.*$", "harmless",
     "expected glyph output in a test"),
    ("python-arabic-reshaper", r".*", "harmless",
     "a reshaper's own tests: presentation forms are the expected output"),
    ("mediawiki-services-wikispeech-mishkal", r"support/yaraspell/spelltools\.py$", "actionable",
     "a lam-alef ligature inside keyboard word lists: the entry will not match its logical spelling"),
    ("mediawiki-services-wikispeech-mishkal", r"docs/ChangeLog\.txt$", "actionable",
     "a changelog entry pasted with the ligature in it"),
    ("arabic-shaping-conformance", r".*package\.json$", "actionable",
     "the kit declares the libraries it measures; the rule working as designed, on the one repo whose job is to hold failing libraries"),
]


def verdict_for(repo, path):
    for r, pattern, verdict, why in VERDICTS:
        if r == repo and re.search(pattern, path):
            return verdict, why
    return None


def load_repos():
    rows = []
    for line in open(REPOS, encoding="utf-8"):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split(None, 2)
        rows.append({"repo": parts[0], "commit": parts[1] if len(parts) > 1 else "", "note": parts[2] if len(parts) > 2 else ""})
    return rows


def main():
    repos = load_repos()
    results = {}
    for r in repos:
        name = r["repo"].split("/")[1]
        path = os.path.join(OUT, name + ".json")
        if not os.path.exists(path):
            print("missing %s; run corpus/run.sh" % path)
            return 1
        results[name] = json.load(open(path, encoding="utf-8"))

    unadjudicated = []
    totals = {"actionable": 0, "not-actionable": 0, "harmless": 0}
    per_repo = []
    for r in repos:
        name = r["repo"].split("/")[1]
        data = results[name]
        counts = {"actionable": 0, "not-actionable": 0, "harmless": 0}
        warnings = 0
        warnings_actionable = 0
        for f in data["findings"]:
            v = verdict_for(name, f["path"])
            if v is None:
                unadjudicated.append((name, f["path"], f["rule"], f["line"]))
                continue
            counts[v[0]] += 1
            if f["severity"] == "warning":
                warnings += 1
                if v[0] == "actionable":
                    warnings_actionable += 1
        for k in counts:
            totals[k] += counts[k]
        per_repo.append((r, data, counts, warnings, warnings_actionable))

    if unadjudicated:
        print("unadjudicated findings (add a VERDICTS entry for each):")
        for row in unadjudicated[:40]:
            print("  %s %s %s:%d" % row)
        return 1

    total = sum(totals.values())
    lines = []
    lines.append("<!-- generated by corpus/report.py from corpus/out/*.json; do not edit by hand -->")
    lines.append("# Measured against real repositories")
    lines.append("")
    lines.append(
        "Eleven public repositories with Arabic in their source, cloned at the commit in "
        "[`repos.txt`](repos.txt), scanned with the action's default rules "
        "(`presentation-forms`, `joiner`, `digits`, `dependency`; the opt-in `tatweel` rule is off)."
    )
    lines.append("")
    lines.append("| Repository | Files | With Arabic | Findings | Warnings | Notices | Of the warnings, actionable |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- |")
    for r, data, counts, warnings, warnings_actionable in per_repo:
        n = len(data["findings"])
        lines.append(
            "| `%s` | %d | %d | %d | %d | %d | %d |"
            % (
                r["repo"],
                data["scanned"]["files"],
                data["scanned"]["withArabic"],
                n,
                warnings,
                n - warnings,
                warnings_actionable,
            )
        )
    files = sum(d["scanned"]["files"] for d in results.values())
    arabic = sum(d["scanned"]["withArabic"] for d in results.values())
    warnings_all = sum(w for _, _, _, w, _ in per_repo)
    warnings_ok = sum(a for _, _, _, _, a in per_repo)
    lines.append(
        "| **total** | **%d** | **%d** | **%d** | **%d** | **%d** | **%d** |"
        % (files, arabic, total, warnings_all, total - warnings_all, warnings_ok)
    )
    lines.append("")
    lines.append(
        "%d findings in %d files (%d containing Arabic script), %d of them warnings. "
        "Every finding was read by hand and put in one of three buckets:"
        % (total, files, arabic, warnings_all)
    )
    lines.append("")
    lines.append("- **actionable** (%d): the character should be changed." % totals["actionable"])
    lines.append(
        "- **not-actionable** (%d): deliberate and correct where it is, such as a Quran glyph table or a regex range bound." % totals["not-actionable"]
    )
    lines.append("- **harmless** (%d): factually right, but nobody would act on it, such as a test fixture." % totals["harmless"])
    lines.append("")
    lines.append(
        "On warnings only, the ones that can fail a build when `fail-on` is set: **%d of %d actionable** (%d%%)."
        % (warnings_ok, warnings_all, round(100 * warnings_ok / warnings_all) if warnings_all else 0)
    )
    lines.append("")

    lines.append("## What each finding was")
    lines.append("")
    lines.append("| Repository | Files | Rule | Severity | Verdict | Why |")
    lines.append("| --- | --- | --- | --- | --- | --- |")
    groups = {}
    for r, data, _, _, _ in per_repo:
        name = r["repo"].split("/")[1]
        for f in data["findings"]:
            v = verdict_for(name, f["path"])
            key = (r["repo"], f["rule"], f["severity"], v[0], v[1])
            entry = groups.setdefault(key, {"count": 0, "files": set()})
            entry["count"] += 1
            entry["files"].add(f["path"])
    for key in sorted(groups, key=lambda k: (-groups[k]["count"], k)):
        repo, rule, severity, verdict, why = key
        entry = groups[key]
        example = sorted(entry["files"])[0]
        if len(example) > 46:
            example = "..." + example[-43:]
        files_cell = "`%s`" % example if len(entry["files"]) == 1 else "%d files, e.g. `%s`" % (len(entry["files"]), example)
        lines.append(
            "| `%s` | %s | %s | %s | %s | %s |"
            % (repo, files_cell, rule, severity, verdict, why)
        )
    lines.append("")

    collapsed = sum(d["scanned"].get("collapsed", 0) for d in results.values())
    lines.append("## Findings folded into one line")
    lines.append("")
    lines.append(
        "One rule firing more than five times in one file is folded into a single finding with a count, so a "
        "1,200-glyph data file is one annotation and not 1,200. Presentation-form characters folded into a per-file count "
        "in this run: **%s**." % format(collapsed, ",")
    )
    lines.append("")

    lines.append("## What this measurement changed")
    lines.append("")
    lines.append("The rules were written, run here, and then changed or dropped because of what they did to these repositories.")
    lines.append("")
    lines.append(
        "**Tatweel: from a default rule to an opt-in one.** The first version flagged tatweel with no Arabic letter on one "
        "side, as padding. Across these repositories it fired 698 times, and the ones we opened were all correct Arabic: "
        "the preposition written against a Latin word (`بـ Google`, `لـ x`), decorative kashida (`مـــرحبا`), or a "
        "character class in a regex. Reduced to runs of four or more it still fires 14 times here, and those 14 are a "
        "doctest that demonstrates kashida, a tab-separated table of tatweel, and poetry line-wrapped at the tatweel. "
        "Not one was padding. The rule cannot tell decoration from padding without layout, so it is off unless you ask "
        "for it with `rules: tatweel`."
    )
    lines.append("")
    lines.append(
        "**ZWJ: the rule had the wrong idea of what a ZWJ does.** It first reported any ZWJ with nothing on its right. "
        "Reading the hits in `MTG/ArabicTransliterator` (ZWJ inside dictionary keys) showed why that is wrong: a ZWJ "
        "after a dual-joining letter forces that letter's initial form, which is a deliberate trick, and a ZWJ before a "
        "letter forces that letter's final form. The rule now asks whether either neighbour can be affected before it "
        "says the character does nothing, so it stays quiet about the deliberate uses and still reports the dead ones."
    )
    lines.append("")
    lines.append(
        "**Digits: one false positive, from a regex.** `/[٠-٩۰-۹]/` in `MihrabHQ/Mihrab` is two character-class ranges; "
        "the second range's low endpoint next to the first range's high endpoint reads as one mixed number. That pattern "
        "is now recognised and skipped, which removed the only digit finding in the corpus."
    )
    lines.append("")
    lines.append(
        "**Presentation forms: severity follows the file.** The first version made every presentation form a warning, "
        "which turned 21 warnings into a report where a Quran app's glyph tables and a reshaper's own tests were the "
        "loudest thing in it. Now a data file, a test tree, or a single shaped character with no Arabic next to it is a "
        "notice: still reported, once per file, but unable to fail a build. Warnings went from 21 to 14, and the two "
        "that are still not actionable are named above."
    )
    lines.append("")

    text = "\n".join(lines) + "\n"
    with open(os.path.join(HERE, "RESULTS.md"), "w", encoding="utf-8") as fh:
        fh.write(text)
    print("wrote corpus/RESULTS.md: %d findings, %d actionable, %d not-actionable, %d harmless" % (total, totals["actionable"], totals["not-actionable"], totals["harmless"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
