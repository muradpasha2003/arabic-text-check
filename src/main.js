#!/usr/bin/env node
"use strict";
/* Entry point for the action and for local use.
 *
 *   GitHub Actions: every input arrives as INPUT_<NAME>; annotations go to
 *   stdout, the summary to $GITHUB_STEP_SUMMARY, outputs to $GITHUB_OUTPUT.
 *
 *   Locally: node src/main.js --path . --fail-on warning
 */

const fs = require("fs");
const path = require("path");

const { scanText, RULES, DEFAULT_RULES } = require("./rules");
const { walkFiles } = require("./scan");
const { checkDependencies } = require("./deps");
const report = require("./report");

const VERSION = require("../package.json").version;

/* GitHub exposes an input as INPUT_<NAME>, uppercased, with spaces turned into
 * underscores and hyphens left alone: the input `fail-on` arrives as
 * INPUT_FAIL-ON, not INPUT_FAIL_ON. */
function envInput(name) {
  const key = "INPUT_" + name.toUpperCase().replace(/ /g, "_");
  const value = process.env[key];
  return value === undefined || value === "" ? undefined : value;
}

function parseArgs(argv) {
  const args = { paths: [], rest: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const take = () => argv[++i];
    switch (a) {
      case "--path":
      case "--paths":
        args.paths.push(take());
        break;
      case "--rules":
        args.rules = take();
        break;
      case "--ignore":
        args.ignore = take();
        break;
      case "--fail-on":
        args.failOn = take();
        break;
      case "--sarif-file":
        args.sarifFile = take();
        break;
      case "--max-file-size-kb":
        args.maxFileSizeKb = take();
        break;
      case "--max-per-rule-per-file":
      case "--max-per-file":
        args.maxPerFile = take();
        break;
      case "--max-findings":
        args.maxFindings = take();
        break;
      case "--max-annotations":
        args.maxAnnotations = take();
        break;
      case "--no-annotations":
        args.annotations = "false";
        break;
      case "--no-summary":
        args.summary = "false";
        break;
      case "--no-deps":
        args.deps = "false";
        break;
      case "--json":
        args.json = true;
        break;
      case "--quiet":
        args.quiet = true;
        break;
      case "--version":
        args.version = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        if (a.startsWith("--")) args.rest.push(a);
        else args.paths.push(a);
    }
  }
  return args;
}

const splitList = (value) =>
  String(value || "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

function resolveRules(spec) {
  const all = Object.keys(RULES);
  // "default" leaves the opt-in rules out; "all" turns everything on.
  if (!spec || spec.trim() === "" || spec.trim() === "default") return DEFAULT_RULES;
  if (spec.trim() === "all") return all;
  const tokens = splitList(spec);
  const enabled = new Set();
  for (const token of tokens) {
    if (token === "all") all.forEach((r) => enabled.add(r));
    else if (token === "default") DEFAULT_RULES.forEach((r) => enabled.add(r));
    else if (token.startsWith("-") || token.startsWith("!")) enabled.delete(token.slice(1));
    else if (all.includes(token)) enabled.add(token);
    else throw new Error(`unknown rule "${token}"; known rules: ${all.join(", ")}`);
  }
  return all.filter((r) => enabled.has(r));
}

function truthy(value, dflt) {
  if (value === undefined) return dflt;
  return !/^(false|no|off|0)$/i.test(String(value).trim());
}

function config() {
  const argv = parseArgs(process.argv.slice(2));
  const inAction = Boolean(process.env.GITHUB_ACTIONS);
  const pick = (envName, argValue, dflt) => {
    if (inAction) return envInput(envName) !== undefined ? envInput(envName) : dflt;
    return argValue !== undefined ? argValue : dflt;
  };

  const pathsRaw = inAction
    ? envInput("paths") || "."
    : argv.paths.length
      ? argv.paths.join("\n")
      : ".";
  return {
    inAction,
    argv,
    version: Boolean(argv.version),
    help: Boolean(argv.help),
    json: Boolean(argv.json),
    quiet: Boolean(argv.quiet),
    paths: splitList(pathsRaw).map((p) => p.replace(/^\.\//, "") || "."),
    rules: resolveRules(pick("rules", argv.rules, "default")),
    ignore: splitList(pick("ignore", argv.ignore, "")),
    failOn: String(pick("fail-on", argv.failOn, "none")).toLowerCase(),
    annotations: truthy(pick("annotations", argv.annotations, "true"), true),
    summary: truthy(pick("summary", argv.summary, "true"), true),
    deps: truthy(pick("deps", argv.deps, "true"), true),
    sarifFile: pick("sarif-file", argv.sarifFile, ""),
    maxFileSizeKb: Number(pick("max-file-size-kb", argv.maxFileSizeKb, "2048")),
    maxPerFile: Number(pick("max-per-rule-per-file", argv.maxPerFile, "5")),
    maxFindings: Number(pick("max-findings", argv.maxFindings, "500")),
    maxAnnotations: Number(pick("max-annotations", argv.maxAnnotations, "10")),
  };
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${name}=${value}\n`, "utf8");
  } catch {
    /* an output that cannot be written must not fail the check */
  }
}

function main() {
  let cfg;
  try {
    cfg = config();
  } catch (err) {
    process.stderr.write(`arabic-text-check: ${err.message}\n`);
    return 78;
  }
  if (cfg.help) {
    process.stdout.write(
      "usage: node src/main.js [paths...] [--rules default|all|rule,-rule] [--fail-on none|notice|warning|error]\n" +
        "       [--ignore glob] [--sarif-file path] [--json] [--no-deps] [--max-per-rule-per-file N]\n"
    );
    return 0;
  }
  if (cfg.version) {
    process.stdout.write(VERSION + "\n");
    return 0;
  }
  if (!["none", "notice", "warning", "error"].includes(cfg.failOn)) {
    process.stderr.write(`arabic-text-check: --fail-on must be none, notice, warning or error (got "${cfg.failOn}")\n`);
    return 78;
  }

  const roots = cfg.paths.length ? cfg.paths : ["."];
  // A path that does not exist must not turn into a green run that scanned
  // nothing: a typo in `paths` would otherwise disable the check silently.
  const missing = roots.filter((r) => !fs.existsSync(r));
  if (missing.length) {
    const message = `path not found: ${missing.join(", ")} (working directory ${process.cwd()})`;
    if (cfg.inAction) process.stdout.write(`::error title=Arabic text check::${message}\n`);
    process.stderr.write(`arabic-text-check: ${message}\n`);
    return 78;
  }
  const textRules = cfg.rules.filter((r) => r !== "dependency");
  const findings = [];
  const scanned = { files: 0, withArabic: 0, bytes: 0 };
  const arabicRe = /[\u0600-\u06FF\u0750-\u077F\u0870-\u089F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u200C\u200D]/;

  const started = Date.now();
  for (const file of walkFiles({
    roots,
    cwd: process.cwd(),
    ignore: cfg.ignore,
    maxBytes: Math.max(1, cfg.maxFileSizeKb) * 1024,
  })) {
    scanned.files += 1;
    scanned.bytes += file.text.length;
    const hasArabic = arabicRe.test(file.text);
    if (hasArabic) scanned.withArabic += 1;
    if (!hasArabic || textRules.length === 0) continue;
    const result = scanText(file.text, { path: file.path, enabled: textRules, maxPerRulePerFile: cfg.maxPerFile });
    findings.push(...result.findings);
    if (result.collapsed) scanned.collapsed = (scanned.collapsed || 0) + result.collapsed;
  }

  let depStats = null;
  if (cfg.deps && cfg.rules.includes("dependency")) {
    const { findings: depFindings, stats } = checkDependencies({ roots, ignore: cfg.ignore });
    depStats = stats;
    findings.push(...depFindings);
  }

  findings.sort((a, b) =>
    a.path === b.path ? a.line - b.line || a.column - b.column : a.path < b.path ? -1 : 1
  );

  const truncated = findings.length > cfg.maxFindings;
  const shown = truncated ? findings.slice(0, cfg.maxFindings) : findings;

  const bySeverity = report.countBy(shown, "severity");
  const counts = {
    findings: findings.length,
    errors: bySeverity.error || 0,
    warnings: bySeverity.warning || 0,
    notices: bySeverity.notice || 0,
  };

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);

  if (cfg.json) {
    process.stdout.write(
      JSON.stringify({ version: VERSION, scanned, counts, depStats, findings: shown, truncated }, null, 2) + "\n"
    );
  } else if (cfg.inAction && cfg.annotations) {
    for (const f of shown.slice(0, cfg.maxAnnotations)) process.stdout.write(report.toAnnotation(f) + "\n");
    if (shown.length > cfg.maxAnnotations) {
      process.stdout.write(
        `::notice title=Arabic text check::${shown.length - cfg.maxAnnotations} more finding(s) are in the job summary. GitHub shows at most 10 warning annotations per step.\n`
      );
    }
  } else if (!cfg.quiet) {
    report.printText(shown, { stream: process.stdout });
  }

  if (!cfg.json && !cfg.quiet && !cfg.inAction) {
    process.stdout.write(
      `\n${counts.findings} finding(s) in ${scanned.files} files (${scanned.withArabic} with Arabic script) in ${elapsed}s\n`
    );
  }

  if (cfg.summary && !cfg.json) {
    const markdown = report.summaryMarkdown({
      findings: shown,
      stats: counts,
      depStats,
      scanned,
      title: "Arabic text check",
    });
    const summaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (summaryPath) report.writeSummary(markdown, { summaryPath });
    else if (cfg.inAction) process.stdout.write(markdown + "\n");
  }

  if (cfg.sarifFile) {
    try {
      fs.writeFileSync(cfg.sarifFile, JSON.stringify(report.toSarif(shown, { version: VERSION }), null, 2) + "\n", "utf8");
    } catch (err) {
      process.stderr.write(`arabic-text-check: could not write SARIF to ${cfg.sarifFile}: ${err.message}\n`);
    }
  }

  setOutput("findings", counts.findings);
  setOutput("errors", counts.errors);
  setOutput("warnings", counts.warnings);
  setOutput("notices", counts.notices);
  setOutput("files-scanned", scanned.files);

  const threshold = report.SEVERITY_ORDER[cfg.failOn] || 0;
  const failing = shown.some((f) => report.SEVERITY_ORDER[f.severity] >= threshold);
  if (threshold > 0 && failing && cfg.inAction) {
    process.stdout.write(
      `::error title=Arabic text check::findings at or above "${cfg.failOn}" and fail-on is set to "${cfg.failOn}".\n`
    );
  }
  return threshold > 0 && failing ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { main, resolveRules, config, envInput };
