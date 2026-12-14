"use strict";
/* Getting a finding in front of a maintainer: a workflow annotation they can
 * click, a job summary they can read, and optionally SARIF for code scanning. */

const fs = require("fs");
const { RULES } = require("./rules");
const libraries = require("../data/libraries.json");

const SEVERITY_ORDER = { notice: 1, warning: 2, error: 3 };
const SARIF_LEVEL = { notice: "note", warning: "warning", error: "error" };

const escapeData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escapeProp = (s) => escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

function toAnnotation(f) {
  const props = [
    `file=${escapeProp(f.path)}`,
    `line=${f.line}`,
    `col=${f.column}`,
    `endColumn=${f.endColumn || f.column}`,
    `title=${escapeProp(RULES[f.rule] ? RULES[f.rule].title : f.rule)}`,
  ].join(",");
  return `::${f.severity} ${props}::${escapeData(f.message)}`;
}

function toSarif(findings, { version = "0.1.0" } = {}) {
  const usedRules = [...new Set(findings.map((f) => f.rule))];
  const ruleIndex = new Map(usedRules.map((r, i) => [r, i]));
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "arabic-text-check",
            informationUri: "https://github.com/muradpasha2003/arabic-text-check",
            version,
            rules: usedRules.map((id) => ({
              id,
              name: RULES[id] ? RULES[id].title.replace(/[^A-Za-z0-9]+/g, "") : id,
              shortDescription: { text: RULES[id] ? RULES[id].title : id },
              fullDescription: { text: RULES[id] ? RULES[id].description : "" },
              helpUri: RULES[id] ? RULES[id].helpUri : undefined,
              defaultConfiguration: { level: SARIF_LEVEL[RULES[id] ? RULES[id].severity : "warning"] },
            })),
          },
        },
        results: findings.map((f) => ({
          ruleId: f.rule,
          ruleIndex: ruleIndex.get(f.rule),
          level: SARIF_LEVEL[f.severity] || "warning",
          message: { text: f.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.path },
                region: { startLine: f.line, startColumn: f.column, endColumn: f.endColumn || f.column },
              },
            },
          ],
        })),
      },
    ],
  };
}

function countBy(findings, key) {
  const out = {};
  for (const f of findings) {
    const k = typeof key === "function" ? key(f) : f[key];
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

function summaryMarkdown({ findings, stats, depStats, scanned, enabledRules, title }) {
  const bySeverity = countBy(findings, "severity");
  const byRule = countBy(findings, "rule");
  const lines = [];
  lines.push(`## ${title || "Arabic text check"}`);
  lines.push("");
  if (!findings.length) {
    lines.push(`No findings in ${scanned.files} files (${scanned.withArabic} containing Arabic script).`);
  } else {
    const bits = ["error", "warning", "notice"]
      .filter((s) => bySeverity[s])
      .map((s) => `${bySeverity[s]} ${s}${bySeverity[s] === 1 ? "" : "s"}`);
    lines.push(`${bits.join(", ")} in ${scanned.files} files (${scanned.withArabic} containing Arabic script).`);
    lines.push("");
    lines.push("| Rule | Findings | What it means |");
    lines.push("| --- | --- | --- |");
    for (const [rule, n] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) {
      lines.push(`| \`${rule}\` | ${n} | ${RULES[rule] ? RULES[rule].title : ""} |`);
    }
  }
  if (depStats && depStats.declared) {
    lines.push("");
    lines.push(
      `Dependencies: ${depStats.declared} declared in ${depStats.manifests} manifest(s); ` +
        `${depStats.measured} measured by the conformance kit (${depStats.failing + depStats.bidiMismatch} failing, ${depStats.clean} clean); ` +
        `${depStats.censusOnly} in the census but not measured, so no verdict.` +
        (libraries.measured_on ? ` Measured on ${libraries.measured_on}.` : "")
    );
  }
  const shown = findings.slice(0, 20);
  if (shown.length) {
    lines.push("");
    lines.push("### Findings");
    lines.push("");
    for (const f of shown) {
      lines.push(`- \`${f.path}:${f.line}:${f.column}\` ${f.message}`);
    }
    if (findings.length > shown.length) {
      lines.push(`- ...and ${findings.length - shown.length} more (see the annotations, or the SARIF file if enabled).`);
    }
  }
  lines.push("");
  lines.push(
    "What this does not catch: it does not shape anything, does not run your code, and cannot see whether your renderer draws correctly. " +
      "It reads text and manifests only. See the action's README for the full list."
  );
  return lines.join("\n") + "\n";
}

function writeSummary(markdown, { summaryPath }) {
  if (!summaryPath) return false;
  try {
    fs.appendFileSync(summaryPath, markdown, "utf8");
    return true;
  } catch {
    return false;
  }
}

function printText(findings, { stream = process.stdout } = {}) {
  for (const f of findings) {
    stream.write(`${f.path}:${f.line}:${f.column}: ${f.severity} ${f.rule}: ${f.message}\n`);
  }
}

module.exports = {
  SEVERITY_ORDER,
  toAnnotation,
  toSarif,
  summaryMarkdown,
  writeSummary,
  printText,
  countBy,
};
