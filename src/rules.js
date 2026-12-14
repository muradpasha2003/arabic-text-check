"use strict";
/* The text rules. Each one answers a question a maintainer can act on, and each
 * one is written to stay quiet when the text is fine. */

const u = require("./unicode");

const RULES = {
  "presentation-forms": {
    severity: "warning",
    title: "Pre-shaped Arabic (Unicode presentation forms)",
    description:
      "A character in U+FB50..U+FDFF or U+FE70..U+FEFF whose decomposition is one Arabic letter in one positional form (isolated, final, initial, medial). A shaper produces these; source files should hold logical-order letters and let the renderer shape them.",
    helpUri: "https://github.com/muradpasha2003/arabic-shaping-conformance#the-rules-behind-the-vectors",
  },
  joiner: {
    severity: "warning",
    title: "Zero-width joiner or non-joiner that does nothing",
    description:
      "U+200D or U+200C inside Arabic text where neither neighbour can take part in a join, so the character has no effect on how the text is shaped.",
    helpUri: "https://github.com/muradpasha2003/arabic-shaping-conformance#the-rules-behind-the-vectors",
  },
  tatweel: {
    severity: "notice",
    optIn: true,
    title: "Long run of tatweel (U+0640)",
    description:
      "U+0640 TATWEEL in a run of four or more. Decoration and padding look identical in source, so this rule is off by default: it is opt-in through the rules input.",
    helpUri: "https://github.com/muradpasha2003/arabic-shaping-conformance#the-rules-behind-the-vectors",
  },
  digits: {
    severity: "warning",
    title: "Two digit systems inside one number",
    description:
      "One numeric token that mixes ASCII digits with Arabic-Indic (U+0660..U+0669) or Extended Arabic-Indic (U+06F0..U+06F9) digits. Usually a paste, and it breaks parsing and sorting.",
    helpUri: "https://github.com/muradpasha2003/arabic-shaping-conformance#the-rules-behind-the-vectors",
  },
  dependency: {
    severity: "warning",
    title: "Dependency measured failing conformance vectors",
    description:
      "A declared npm or PyPI dependency that the Arabic shaping conformance kit has measured and found failing non-disputed vectors, or a bidi engine measured against Unicode's BidiCharacterTest.",
    helpUri: "https://github.com/muradpasha2003/arabic-shaping-conformance#results",
  },
};

const ch = (c) => String.fromCodePoint(c);

/* A presentation form in code is a paste. In a data file it may be a glyph
 * code: Quran apps that draw a mushaf glyph by glyph store the presentation
 * form as the glyph id on purpose. So a data file gets a notice, not a warning,
 * and the finding still tells a maintainer what the character is. */
const DATA_FILE = /\.(json|jsonc|json5|txt|csv|tsv|xml|ya?ml|po|pot|srt|vtt|properties|resx)$/i;
/* Test and fixture trees hold the expected output of a shaper on purpose, so a
 * shaped character there is a notice: it still shows up in the summary, and it
 * cannot fail a build that has fail-on set to warning. */
const TEST_PATH =
  /(^|\/)(tests?|__tests__|spec|specs|fixtures?|testdata|test-data|__fixtures__|e2e)(\/|$)|[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]*\.py$/i;
const severityFor = (rule, path, base) => {
  const severity = base || RULES[rule].severity;
  if (rule === "presentation-forms" && (DATA_FILE.test(path || "") || TEST_PATH.test(path || ""))) return "notice";
  return severity;
};
const list = (arr) => arr.join(", ");

function presentationForms(cps, line) {
  const out = [];
  let i = 0;
  while (i < cps.length) {
    if (!u.isShapedLetter(cps[i])) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < cps.length && u.isShapedLetter(cps[j])) j += 1;
    const run = cps.slice(i, j);
    const codes = run.map((c) => u.hex(c));
    const logical = u.logicalOf(run);
    // A single shaped character with no Arabic next to it may be a glyph code
    // (a Quran font drawn glyph by glyph) rather than a paste, so it is only a
    // notice. A run of two or more is a shaped word, and shaped words in source
    // are pasted. A single one wedged inside logical Arabic is a paste too.
    const before = cps[i - 1];
    const after = cps[j];
    const nextToArabic =
      (before !== undefined && (u.isArabicLetter(before) || u.isTransparent(before))) ||
      (after !== undefined && (u.isArabicLetter(after) || u.isTransparent(after)));
    const severity = run.length === 1 && !nextToArabic ? "notice" : undefined;
    const shown = codes.length <= 6 ? list(codes) : list(codes.slice(0, 6)) + ", ...";
    out.push({
      rule: "presentation-forms",
      line,
      column: i + 1,
      endColumn: j + 1,
      ...(severity ? { severity } : {}),
      message:
        (run.length === 1 ? "1 pre-shaped character" : `${run.length} pre-shaped characters`) +
        ` (${shown}) — the shaped form of "${logical}". Store logical-order Arabic and let the renderer shape it.` +
        " Text pasted from a PDF, a chat window or a screenshot arrives shaped like this.",
      data: { logical },
    });
    i = j;
  }
  return out;
}

function joiners(cps, line) {
  const out = [];
  for (let i = 0; i < cps.length; i += 1) {
    const c = cps[i];
    if (c !== u.ZWJ && c !== u.ZWNJ) continue;
    const prev = cps[i - 1];
    const next = cps[i + 1];
    const prevArabic = prev !== undefined && u.isArabicLetter(prev);
    const nextArabic = next !== undefined && u.isArabicLetter(next);

    if (!prevArabic && !nextArabic) {
      // Emoji sequences and other scripts are not ours to judge.
      continue;
    }

    // ZWJ acts on the letter before it (forcing it to join forward) and on the
    // letter after it (forcing it to join backward), so it does something when
    // either neighbour can take part in a join. A ZWJ after a dual-joining
    // letter at the end of a word is a deliberate trick to get that letter's
    // initial form, not a mistake.
    // ZWNJ only does something when it breaks a join that would otherwise
    // happen, which needs both neighbours able to join.
    const works =
      c === u.ZWJ
        ? (prev !== undefined && u.joinsForward(prev)) || (next !== undefined && u.joinsBackward(next))
        : prev !== undefined && next !== undefined && u.joinsForward(prev) && u.joinsBackward(next);
    if (works) continue;

    // Both neighbours are letters, so this is a joiner inside a word that does
    // nothing: the subtler mistake, and worth a warning. Anything else is a
    // stray character next to a space, a quote or the end of the string.
    const insideWord = prevArabic && nextArabic;

    let why;
    if (prev === undefined) why = "it is the first character, so there is nothing on its left to join";
    else if (next === undefined) why = "it is the last character, so there is nothing on its right to join";
    else if (!prevArabic && !nextArabic) why = "neither neighbour is a letter";
    else if (!prevArabic) why = `${u.hex(prev)} "${ch(prev)}" on its left is not a letter that can join`;
    else if (!nextArabic) why = `${u.hex(next)} "${ch(next)}" on its right is not a letter that can join`;
    else if (!u.joinsForward(prev)) why = `${u.hex(prev)} "${ch(prev)}" on its left does not join to what follows it`;
    else why = `${u.hex(next)} "${ch(next)}" on its right does not join to what precedes it`;

    const name = c === u.ZWJ ? "ZWJ (U+200D)" : "ZWNJ (U+200C)";
    const effect =
      c === u.ZWJ ? "has no effect: a joiner with nothing to join" : "has no effect: it is not breaking a join";
    out.push({
      rule: "joiner",
      line,
      column: i + 1,
      endColumn: i + 2,
      severity: insideWord ? "warning" : "notice",
      message: `${name} ${effect}, because ${why}.`,
    });
  }
  return out;
}

function tatweels(cps, line) {
  // Tatweel with no letter on one side is *not* reported: writing a preposition
  // as "بـ Google" or "لـ x" is correct Arabic, and it is everywhere. What is
  // left is a long run, which is either decoration or padding and cannot be
  // told apart without layout, which is why this rule is opt-in.
  const out = [];
  let i = 0;
  while (i < cps.length) {
    if (cps[i] !== u.TATWEEL) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < cps.length && cps[j] === u.TATWEEL) j += 1;
    if (j - i >= 4) {
      out.push({
        rule: "tatweel",
        line,
        column: i + 1,
        endColumn: j + 1,
        message: `Run of ${j - i} tatweel (U+0640). If this is kashida it is decoration; if it is filling a width, it is padding that every copy of the string has to keep. Only you can tell which.`,
      });
    }
    i = j;
  }
  return out;
}

function digits(cps, line) {
  const out = [];
  let i = 0;
  while (i < cps.length) {
    if (!u.isDigit(cps[i])) {
      i += 1;
      continue;
    }
    let j = i;
    const seen = [];
    let lastDigit = i;
    while (j < cps.length) {
      const c = cps[j];
      if (u.isDigit(c)) {
        const set = u.digitSet(c);
        if (!seen.includes(set)) seen.push(set);
        lastDigit = j;
        j += 1;
        continue;
      }
      // A separator only stays inside the token when a digit follows it.
      if (u.isNumericSeparator(c) && j + 1 < cps.length && u.isDigit(cps[j + 1])) {
        j += 1;
        continue;
      }
      break;
    }
    // "[٠-٩۰-۹]" is two ranges in a character class, not a number: the second
    // range's low endpoint follows the first range's high endpoint.
    const isRangeJoin =
      i >= 2 && cps[i - 1] === 0x2d && u.isDigit(cps[i - 2]);
    if (seen.length > 1 && !isRangeJoin) {
      const token = cps.slice(i, lastDigit + 1).map(ch).join("");
      out.push({
        rule: "digits",
        line,
        column: i + 1,
        endColumn: lastDigit + 2,
        message: `"${token}" mixes ${list(seen)} digits inside one number. Pick one digit system per number; mixed digits do not parse, sort or compare.`,
        data: { token, sets: seen },
      });
    }
    i = lastDigit + 1;
  }
  return out;
}

const RUNNERS = {
  "presentation-forms": presentationForms,
  joiner: joiners,
  tatweel: tatweels,
  digits: digits,
};

/**
 * Scan one file's text. Returns { findings, collapsed } with 1-based line and
 * column numbers, columns counted in code points so a maintainer lands on the
 * character the message names.
 *
 * When one rule fires more than `maxPerRulePerFile` times in one file the
 * findings are folded into the first one with a count. A glyph table with
 * 1,200 presentation forms is one problem in one file, not 1,200 annotations.
 */
function scanText(text, { path, enabled = Object.keys(RUNNERS), maxPerRulePerFile = 5 }) {
  const perRule = new Map();
  const lines = text.split(/\r\n|\n|\r/);
  for (let n = 0; n < lines.length; n += 1) {
    const raw = lines[n];
    // Cheap bail-out: a line with nothing interesting in it cannot produce a
    // finding, and most lines are like that.
    if (!/[\u0600-\u06FF\u0750-\u077F\u0870-\u089F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u200C\u200D]/.test(raw)) {
      continue;
    }
    const cps = Array.from(raw, (c) => c.codePointAt(0));
    for (const name of enabled) {
      const runner = RUNNERS[name];
      if (!runner) continue;
      for (const f of runner(cps, n + 1)) {
        const severity = severityFor(f.rule, path, f.severity);
        const key = f.rule;
        if (!perRule.has(key)) perRule.set(key, []);
        perRule.get(key).push({ ...f, severity, path });
      }
    }
  }

  const findings = [];
  let collapsed = 0;
  for (const [, list] of perRule) {
    if (list.length <= maxPerRulePerFile) {
      findings.push(...list);
      continue;
    }
    const extra = list.length - 1;
    collapsed += extra;
    findings.push({
      ...list[0],
      message: `${list[0].message} …and ${extra} more like this in this file.`,
      data: { ...(list[0].data || {}), collapsed: extra },
    });
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column || (a.rule < b.rule ? -1 : 1));
  return { findings, collapsed };
}

const DEFAULT_RULES = Object.keys(RULES).filter((r) => !RULES[r].optIn);

module.exports = { RULES, RUNNERS, scanText, DEFAULT_RULES };
