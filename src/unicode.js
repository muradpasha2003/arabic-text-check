"use strict";
/* Character knowledge, all of it derived from the Unicode data by
 * tools/build-unicode-data.py. Nothing in this file is a hand-typed table. */

const data = require("../data/unicode.json");

const cp = (hex) => parseInt(hex, 16);

const shapedLetters = new Map();
for (const [hex, rec] of Object.entries(data.shaped_letters)) {
  shapedLetters.set(cp(hex), rec);
}

const dualJoining = new Set(data.dual_joining.map(cp));
const rightJoining = new Set(data.right_joining.map(cp));
const arabicLetters = new Set(data.arabic_letters.map(cp));
const transparent = new Set(data.transparent.map(cp));
const multiLetterLigatures = new Set(data.multi_letter_ligatures.map(cp));
const arabicBlocks = data.arabic_blocks.map(([lo, hi]) => [cp(lo), cp(hi)]);

const ZWNJ = 0x200c;
const ZWJ = 0x200d;
const TATWEEL = 0x0640;
const VARIATION_SELECTOR_16 = 0xfe0f;
const OBJECT_REPLACEMENT = 0xfffc;

const isShapedLetter = (c) => shapedLetters.has(c);
const isMultiLetterLigature = (c) => multiLetterLigatures.has(c);
const isArabicLetter = (c) => arabicLetters.has(c) || shapedLetters.has(c);
const isTransparent = (c) => transparent.has(c);
const inArabicBlocks = (c) => arabicBlocks.some(([lo, hi]) => c >= lo && c <= hi);

/* Joining, as read off the positional forms each letter has. Tatweel joins in
 * both directions and ZWJ is join-causing; a letter we have no positional form
 * for is treated as unknown, which is why the joiner rule never fires on it. */
const joinsForward = (c) => c === TATWEEL || c === ZWJ || dualJoining.has(c);
const joinsBackward = (c) => c === TATWEEL || c === ZWJ || dualJoining.has(c) || rightJoining.has(c);
const joiningKnown = (c) => c === TATWEEL || dualJoining.has(c) || rightJoining.has(c);

/* Pictographic neighbours: a ZWJ between two of these is an emoji sequence
 * (family, profession, flag) and is doing exactly its job. */
function isPictographic(c) {
  return (
    (c >= 0x1f000 && c <= 0x1faff) ||
    (c >= 0x2600 && c <= 0x27bf) ||
    (c >= 0x2190 && c <= 0x21ff) ||
    (c >= 0x2b00 && c <= 0x2bff) ||
    (c >= 0xfe00 && c <= 0xfe0f) ||
    (c >= 0x1f1e6 && c <= 0x1f1ff) ||
    (c >= 0xe0020 && c <= 0xe007f) ||
    c === 0x20e3 ||
    c === OBJECT_REPLACEMENT
  );
}

const isDigit = (c) =>
  (c >= 0x30 && c <= 0x39) || (c >= 0x0660 && c <= 0x0669) || (c >= 0x06f0 && c <= 0x06f9);

function digitSet(c) {
  if (c >= 0x30 && c <= 0x39) return "ascii";
  if (c >= 0x0660 && c <= 0x0669) return "arabic-indic";
  if (c >= 0x06f0 && c <= 0x06f9) return "extended-arabic-indic";
  return null;
}

const isNumericSeparator = (c) =>
  c === 0x2e || c === 0x2c || c === 0x066b || c === 0x066c || c === 0x2019 || c === 0x27;

function hex(c, pad = 4) {
  return "U+" + c.toString(16).toUpperCase().padStart(pad, "0");
}

/* The logical-order text a run of presentation forms was shaped from. */
function logicalOf(run) {
  const out = [];
  for (const c of run) {
    const rec = shapedLetters.get(c);
    if (!rec) {
      out.push(String.fromCodePoint(c));
      continue;
    }
    for (const base of rec.bases) out.push(String.fromCodePoint(cp(base)));
  }
  return out.join("");
}

module.exports = {
  data,
  ZWNJ,
  ZWJ,
  TATWEEL,
  VARIATION_SELECTOR_16,
  shapedLetters,
  isShapedLetter,
  isMultiLetterLigature,
  isArabicLetter,
  isTransparent,
  inArabicBlocks,
  joinsForward,
  joinsBackward,
  joiningKnown,
  isPictographic,
  isDigit,
  digitSet,
  isNumericSeparator,
  hex,
  logicalOf,
};
