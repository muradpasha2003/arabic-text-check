# Arabic text check

A GitHub Action that reads a repository's Arabic text and its dependency manifests and tells a
maintainer what is wrong with the Arabic in it: text that was pasted in already shaped, joiners
that do nothing, numbers that mix digit systems, and shaping libraries that fail the conformance
vectors they were measured against.

It runs in about a second, needs no build step, installs nothing from your project, and makes no
network calls. It reads files and reports; it does not shape anything.

```yaml
- uses: actions/checkout@v5
- uses: muradpasha2003/arabic-text-check@v1
```

Findings show up as workflow annotations and in the job summary. By default they do **not** fail
the build.

## What an action can actually check

An action runs in a repository it does not control, so it cannot inspect how that repository shapes
Arabic: it cannot call the renderer, and it will not install the project to find out. What it can do
is read the bytes. Four things in those bytes are checkable, and one of them needs data from outside
the repository.

| Rule | What it looks at | Default severity |
| --- | --- | --- |
| `presentation-forms` | Characters from U+FB50..U+FDFF and U+FE70..U+FEFF that are the positional form of one letter (U+FE91 is an initial BEH, U+FEFB is the lam-alef ligature) | warning in code and docs, notice in data and test files |
| `joiner` | U+200D and U+200C where neither neighbour can take part in a join, so the character changes nothing | warning inside a word, notice elsewhere |
| `digits` | One number that mixes ASCII with Arabic-Indic or Extended Arabic-Indic digits | warning |
| `dependency` | `package.json`, `requirements*.txt`, `pyproject.toml` and `Pipfile` against the conformance kit's measured results | warning |
| `tatweel` (opt-in) | A run of four or more U+0640 | notice, off unless `rules: tatweel` |

Every finding carries a file, a line and a column, and says which character it is, because a
maintainer has to be able to act on it.

### The presentation-form rule, and why it is the useful one

A shaper turns logical-order Arabic (`م ر ح ب ا`, U+0645 U+0631 …) into positional glyphs
(U+FEE1 U+FEE0 …). When text goes through a PDF, a chat window or a screenshot and comes back as
source, it comes back shaped. That text cannot be searched, cannot be edited without breaking,
and re-shapes badly, and it is invisible in an editor because it renders correctly.

The rule does not guess. It uses the Unicode decompositions: a character is reported only when its
decomposition is *one* Arabic letter (or letter plus mark) in *one* positional form. That is exactly
what a shaper produces.

It deliberately says nothing about the characters that are intentional:

- **U+FDFA** (ﷺ) and the other phrase ligatures decompose to whole phrases, not to a letter, and are
  never reported. Neither is **U+FDF2** (الله).
- **Decorative kashida** (`مـــرحبا`) is not a mistake and is not reported.

### The dependency rule

The [Arabic shaping conformance kit](https://github.com/muradpasha2003/arabic-shaping-conformance)
holds 37 test vectors whose expected values are derived from the Unicode data files, and it runs
them against real implementations. This action ships those results, with the version that was
measured and the exact vector ids that failed, in `data/libraries.json`. When a repository declares
one of those libraries, the finding names the vectors:

```
`naqqash` 0.2.0 fails 2 of the 37 Arabic shaping conformance vectors: zwj-001 (zwnj-zwj),
zwj-002 (zwnj-zwj); 4 more it cannot do at all. Example: U+200D ZERO WIDTH JOINER has joining
type C (join-causing), so the BEHs on either side join through it: initial U+FE91 and final U+FE90.
Measured 2026-12-14: https://github.com/muradpasha2003/arabic-shaping-conformance/blob/main/RESULTS.md
```

A package that the census saw but never ran gets no verdict at all: it is counted in the summary
and nothing is claimed about it. That distinction is the whole point of the rule.

The bidi engines are measured differently (Unicode's own `BidiCharacterTest`, 91,610 cases) and are
reported as such, never mixed into the 37-vector counts.

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `paths` | `.` | Files or directories to scan, one per line or comma separated |
| `rules` | `default` | `default`, `all`, or rule names; prefix a name with `-` to drop it |
| `ignore` | *(empty)* | Glob patterns to skip; `**` crosses directories |
| `fail-on` | `none` | `none`, `notice`, `warning` or `error` |
| `annotations` | `true` | Write workflow annotations |
| `summary` | `true` | Write a job summary table |
| `sarif-file` | *(empty)* | Write SARIF 2.1.0 here, for `upload-sarif` |
| `deps` | `true` | Check dependency manifests |
| `max-file-size-kb` | `2048` | Skip bigger files |
| `max-per-rule-per-file` | `5` | Fold more than this many findings of one rule in one file into one line with a count |
| `max-findings` | `500` | Overall cap |
| `max-annotations` | `10` | Annotations written to the log; the rest are in the summary |

Outputs: `findings`, `errors`, `warnings`, `notices`, `files-scanned`.

### Turning it on without breaking anything

The default is `fail-on: none`: annotations and a summary, exit code 0. To make it fail, say so:

```yaml
- uses: muradpasha2003/arabic-text-check@v1
  with:
    fail-on: warning
```

Or run it on one directory first and widen later:

```yaml
- uses: muradpasha2003/arabic-text-check@v1
  with:
    paths: src/
    fail-on: warning
```

### SARIF

```yaml
- uses: muradpasha2003/arabic-text-check@v1
  with:
    sarif-file: arabic-text-check.sarif
- uses: github/codeql-action/upload-sarif@v3
  if: always()
  with:
    sarif_file: arabic-text-check.sarif
```

## What it does not catch

It reads text and manifests. It does not:

- **shape or render anything.** It cannot tell you that your renderer draws a lam-alef wrongly, or
  that a font is missing a glyph. For that, run the kit's vectors against your implementation
  (`node run.mjs --adapter "<your adapter>"`), which needs your code to run.
- **test bracket pairing or bidi ordering.** Those need the full `BidiCharacterTest` run in
  [`bidi/`](https://github.com/muradpasha2003/arabic-shaping-conformance/tree/main/bidi), not a
  static read. The action only reports what the kit measured about a library you depend on.
- **judge whether your Arabic is correct.** It flags characters, not words.
- **see text that is already escaped.** `"\uFEE1"` in source is not reported: it is a deliberate
  escape, and the code that produces the character is where the problem would be. Escapes also
  happen to be the right fix when the tool does report a literal.
- **know about presentation forms inside a build output**, a lockfile, a minified bundle or a binary:
  those are skipped.

### Known false positives

Measured against [eleven real repositories](corpus/RESULTS.md), not asserted:

- **Quran glyph data.** Apps that draw a mushaf glyph by glyph (QPC fonts) store the presentation
  form as the glyph id on purpose. These are reported as notices, once per file. If you ship such
  data, ignore it:

  ```yaml
  with:
    ignore: |
      static/QPC*/
      **/glyph*.json
  ```

- **A shaper's own tests.** A reshaper's test fixtures hold shaped text as the expected output.
  Test trees are notices for this reason; ignore them if they are noisy.

- **Character-class range bounds written as literal characters.** A regex like
  `[\uFB50-\uFBDF]` written with the characters themselves instead of escapes is a range, not pasted
  text. The right fix there is the `\u` escape, not logical order.

- **A repository whose job is to hold failing libraries.** The conformance kit itself declares
  `naqqash` and friends in order to measure them, and the dependency rule reports them, correctly.

On the corpus, 12 of the 14 warnings were actionable; the two that were not are in the list above.
The full adjudication, finding by finding, is in [`corpus/RESULTS.md`](corpus/RESULTS.md).

## Where the data comes from

Nothing in `data/` is typed by hand, and both generators fail loudly instead of guessing:

| File | Generated by | From |
| --- | --- | --- |
| `data/unicode.json` | `python3 tools/build-unicode-data.py` | UnicodeData.txt decompositions, via Python's `unicodedata` (Unicode 13.0.0, the version Python 3.10 carries; the file records it) |
| `data/measurements.json` | `python3 tools/measure.py --kit <kit>` | real runs of the kit's `run.mjs` against each library |
| `data/libraries.json` | `python3 tools/build-libraries.py --kit <kit>` | the measurements, the kit's `results/weekly.jsonl` and `results/census.json` |

`python3 tools/build-unicode-data.py --check` fails if the Unicode tables no longer match, and
`npm test` covers the rules against fixtures whose expected answers are written out by hand.

The dependency table is a snapshot. It says the version and the date it measured, and it never
claims a library is clean unless a run said so.

## Running it locally

```sh
git clone https://github.com/muradpasha2003/arabic-text-check
cd arabic-text-check
node src/main.js --path /path/to/repo            # human readable
node src/main.js --path . --json                 # machine readable
node src/main.js --path . --fail-on warning      # exit 1 on a warning
npm test
```

## Privacy

No telemetry, no analytics, no network access at all. The action reads files under the paths you
give it and writes to the log, the job summary, the outputs, and the SARIF file if you asked for
one. Nothing else leaves the runner.

## License

MIT. The vectors and the measurements are facts about the Unicode Standard and about public
packages; the rules, the runner and this action are ours.
