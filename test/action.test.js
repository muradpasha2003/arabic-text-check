"use strict";
/* Run with: npm test   (node --test test/) */

const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const { scanText } = require("../src/rules");
const u = require("../src/unicode");
const { checkDependencies } = require("../src/deps");
const { toAnnotation, toSarif } = require("../src/report");

const ROOT = path.join(__dirname, "..");
const clean = path.join(__dirname, "fixtures", "clean");
const dirty = path.join(__dirname, "fixtures", "dirty");

const run = (args, opts = {}) =>
  spawnSync(process.execPath, [path.join(ROOT, "src", "main.js"), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "", ...opts.env },
  });

test("inputs arrive under the names GitHub actually sets", () => {
  const { envInput } = require("../src/main");
  const action = require("fs").readFileSync(path.join(ROOT, "action.yml"), "utf8");
  const names = [...action.matchAll(/^ {2}([a-z0-9-]+):$/gm)].map((m) => m[1]);
  assert.ok(names.includes("fail-on"), "action.yml declares fail-on");
  for (const name of names) {
    const key = "INPUT_" + name.toUpperCase().replace(/ /g, "_");
    const saved = process.env[key];
    process.env[key] = "sentinel";
    assert.strictEqual(envInput(name), "sentinel", `${name} must be read from ${key}`);
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
});

test("the Unicode tables come from the data files, not from a guess", () => {
  assert.ok(u.isShapedLetter(0xfe91), "U+FE91 BEH INITIAL FORM is a shaped letter");
  assert.ok(u.isShapedLetter(0xfe70), "U+FE70 is a positional form of a mark");
  assert.ok(!u.isShapedLetter(0xfdfa), "U+FDFA is a phrase ligature, not a shaped letter");
  assert.ok(!u.isShapedLetter(0xfdf2), "U+FDF2 ALLAH ligature is intentional and not flagged");
  assert.ok(u.isMultiLetterLigature(0xfdfa), "and it is recorded as a ligature");
  assert.ok(u.joinsForward(0x0628) && u.joinsBackward(0x0628), "BEH is dual-joining");
  assert.ok(!u.joinsForward(0x0627), "ALEF is right-joining: it cannot join forward");
  assert.ok(u.joinsBackward(0x0627), "but it does join backward");
  assert.ok(!u.joinsForward(0x0621) && !u.joinsBackward(0x0621), "HAMZA does not join");
});

test("clean Arabic produces no findings", () => {
  const out = run(["--path", clean, "--json"]);
  assert.strictEqual(out.status, 0, out.stderr);
  const json = JSON.parse(out.stdout);
  assert.deepStrictEqual(json.findings, []);
  assert.ok(json.scanned.withArabic >= 2);
});

test("a pasted shaped word is one finding naming the logical text", () => {
  const text = 'const s = "\uFEE1\uFEE0\uFEE3\uFEDC";';
  const { findings } = scanText(text, { path: "x.ts" });
  assert.strictEqual(findings.length, 1);
  assert.strictEqual(findings[0].rule, "presentation-forms");
  assert.strictEqual(findings[0].line, 1);
  assert.strictEqual(findings[0].column, 12);
  assert.match(findings[0].message, /the shaped form of/);
  assert.match(findings[0].message, /U\+FEE1/);
});

test("a shaped character inside a word does not swallow the rest of the line", () => {
  const text = 'x = "\u0645\u0631\u062d\u0628\u0627" + "\uFEE1";';
  const { findings } = scanText(text, { path: "x.ts" });
  assert.strictEqual(findings.length, 1);
  assert.strictEqual(findings[0].column, 16);
});

test("ZWJ and ZWNJ are reported only when they do nothing", () => {
  // a join that would happen and is broken, a join that is forced, an emoji
  // sequence, and a ZWJ at the end of a word that forces the initial form
  const good = scanText(
    'a = "\u0628\u200C\u0628"; b = "\u0628\u200D\u0628"; c = "👨\u200D👩"; d = "\u0642\u200D";',
    { path: "x.ts" }
  ).findings;
  assert.deepStrictEqual(good, []);

  const bad = scanText('a = "\u0627\u200C\u0628";', { path: "x.ts" }).findings;
  assert.strictEqual(bad.length, 1);
  assert.strictEqual(bad[0].rule, "joiner");
  assert.strictEqual(bad[0].severity, "warning", "inside a word it is a warning");
  assert.match(bad[0].message, /U\+0627/);

  // A ZWJ before a letter has an effect (it forces that letter's final or
  // medial form), so a stray one is only a no-op between things that cannot
  // join at all: here an alef, which cannot join forward, and a space.
  const stray = scanText('a = "\u0627\u200D ";', { path: "x.ts" }).findings;
  assert.strictEqual(stray.length, 1);
  assert.strictEqual(stray[0].severity, "notice", "next to a space it is only a notice");
  assert.match(stray[0].message, /U\+0020/);
});

test("decorative kashida is left alone and padding is not", () => {
  const ok = scanText('a = "\u0645\u0640\u0640\u0640\u0631\u062d\u0628\u0627";', { path: "x.ts" }).findings;
  assert.deepStrictEqual(ok, []);

  const pad = scanText('a = "\u0640\u0640\u0640\u0640";', { path: "x.ts" }).findings;
  assert.strictEqual(pad.length, 1);
  assert.strictEqual(pad[0].rule, "tatweel");
  assert.strictEqual(pad[0].severity, "notice");

  // "بـ Google" is correct Arabic: a tatweel before a space is not reported
  const prefix = scanText('a = "\u0628\u0640 Google";', { path: "x.ts" }).findings;
  assert.deepStrictEqual(prefix, []);
});

test("two adjacent character-class ranges are not a mixed number", () => {
  const cls = scanText('a = /[\u0660-\u0669\u06F0-\u06F9]/;', { path: "x.ts" }).findings;
  assert.deepStrictEqual(cls, []);
});

test("digit systems are only reported when one number mixes them", () => {
  assert.deepStrictEqual(scanText('a = "\u0661\u0662\u0663"; b = "123"; c = "\u0661\u0662 \u0663";', { path: "x.ts" }).findings, []);
  const mixed = scanText('a = "\u0661\u06623";', { path: "x.ts" }).findings;
  assert.strictEqual(mixed.length, 1);
  assert.strictEqual(mixed[0].rule, "digits");
  const version = scanText('a = "v1.2\u0663";', { path: "x.ts" }).findings;
  assert.strictEqual(version.length, 1);
});

test("columns count code points, not UTF-16 units", () => {
  const text = 'a = "😀\u0661\u0662\u06623";';
  const { findings } = scanText(text, { path: "x.ts" });
  assert.strictEqual(findings.length, 1);
  // the emoji is one code point, so the number starts at column 7
  assert.strictEqual(findings[0].column, 7);
});

test("dependency check reports the failing vectors and stays quiet otherwise", () => {
  const { findings, stats } = checkDependencies({ roots: [dirty] });
  const byLib = Object.fromEntries(findings.map((f) => [f.data.library, f]));
  assert.ok(byLib.naqqash, "naqqash is measured failing");
  assert.match(byLib.naqqash.message, /zwj-001/);
  assert.ok(byLib["js-arabic-reshaper"]);
  assert.ok(byLib.pyarabicshaping);
  assert.ok(byLib["python-bidi"], "the bidi measurement is reported too");
  assert.ok(!byLib["left-pad"], "an unmeasured package is never judged");
  assert.ok(stats.censusOnly >= 0);
});

test("a measured-clean dependency produces no finding", () => {
  const dir = path.join(__dirname, "fixtures", "pyproject");
  const { findings } = checkDependencies({ roots: [dir] });
  assert.deepStrictEqual(findings, []);
});

test("fail-on none exits 0 even with findings", () => {
  const out = run(["--path", dirty, "--fail-on", "none", "--quiet"]);
  assert.strictEqual(out.status, 0, out.stderr);
});

test("fail-on warning exits 1 when there is a warning", () => {
  const out = run(["--path", dirty, "--fail-on", "warning", "--quiet"]);
  assert.strictEqual(out.status, 1, out.stderr);
});

test("fail-on error exits 0 when there are only warnings", () => {
  const out = run(["--path", dirty, "--fail-on", "error", "--quiet"]);
  assert.strictEqual(out.status, 0, out.stderr);
});

test("rules can be turned off by name", () => {
  const out = run(["--path", dirty, "--rules", "digits", "--json"]);
  const json = JSON.parse(out.stdout);
  assert.deepStrictEqual([...new Set(json.findings.map((f) => f.rule))], ["digits"]);
});

test("a path that does not exist is an error, not an empty pass", () => {
  const out = run(["--path", "no/such/directory", "--json"]);
  assert.strictEqual(out.status, 78);
  assert.match(out.stderr, /path not found/);
});

test("an unknown rule is a configuration error, not a silent pass", () => {
  const out = run(["--path", clean, "--rules", "typo-rule"]);
  assert.strictEqual(out.status, 78);
  assert.match(out.stderr, /unknown rule/);
});

test("annotations escape the characters GitHub treats as syntax", () => {
  const line = toAnnotation({ path: "a,b:c.ts", line: 3, column: 4, endColumn: 5, rule: "digits", severity: "warning", message: "50% of\nit, really" });
  assert.match(line, /^::warning /);
  assert.match(line, /file=a%2Cb%3Ac\.ts/);
  assert.match(line, /50%25 of%0Ait, really$/);
});

test("SARIF is well formed enough for code scanning", () => {
  const { findings } = scanText('a = "\u0661\u06623";', { path: "x.ts" });
  const sarif = toSarif(findings);
  assert.strictEqual(sarif.version, "2.1.0");
  assert.strictEqual(sarif.runs[0].results.length, 1);
  assert.strictEqual(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine, 1);
  assert.strictEqual(sarif.runs[0].tool.driver.rules[0].id, "digits");
});

test("a file with many findings of one rule folds them into one line", () => {
  const text = Array.from({ length: 30 }, () => 'a = "\u0661\u06623";').join("\n");
  const { findings, collapsed } = scanText(text, { path: "x.ts", maxPerRulePerFile: 5 });
  assert.strictEqual(findings.length, 1);
  assert.strictEqual(collapsed, 29);
  assert.match(findings[0].message, /and 29 more like this in this file/);
});

test("a data file gets a notice, a code file a warning", () => {
  const shaped = '{"x":"\uFEC7\u0644\u0645"}';
  const pasted = 'a = "\uFEE1\uFEE0";';
  assert.strictEqual(scanText(shaped, { path: "t.json" }).findings[0].severity, "notice");
  assert.strictEqual(scanText(shaped, { path: "tests/fixture.json" }).findings[0].severity, "notice");
  assert.strictEqual(scanText(pasted, { path: "src/a.ts" }).findings[0].severity, "warning");
  assert.strictEqual(scanText(pasted, { path: "src/a.test.ts" }).findings[0].severity, "notice");
  // a single shaped character with no Arabic around it may be a glyph id
  assert.strictEqual(scanText('a = "\uFEC7";', { path: "src/glyphs.ts" }).findings[0].severity, "notice");
  // two shaped characters in a row are a shaped word, and shaped words are pasted
  assert.strictEqual(scanText(pasted, { path: "src/glyphs.ts" }).findings[0].severity, "warning");
});
