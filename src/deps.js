"use strict";
/* Declared dependencies against what the conformance kit actually measured.
 *
 * Only measured libraries get a verdict. A package the census saw but never
 * ran is counted, never judged. */

const fs = require("fs");
const path = require("path");
const { ALWAYS_SKIP_DIRS, LOCKFILES } = require("./scan");

const libraries = require("../data/libraries.json");

const normalize = (registry, name) => {
  const n = String(name).trim().toLowerCase();
  return registry === "pypi" ? n.replace(/[-_.]+/g, "-") : n;
};

const index = new Map();
for (const entry of libraries.measured) {
  index.set(normalize(entry.registry, entry.name) + "|" + entry.registry, entry);
}
const bidiIndex = new Map();
for (const entry of libraries.bidi) {
  const key = normalize(entry.registry, entry.name) + "|" + entry.registry;
  if (!bidiIndex.has(key)) bidiIndex.set(key, []);
  bidiIndex.get(key).push(entry);
}
const censusIndex = new Map();
for (const entry of libraries.census) {
  censusIndex.set(normalize(entry.registry, entry.name) + "|" + entry.registry, entry);
}

/* ---------- manifest discovery ---------- */

function findManifests(rootDir, { ignore = [] } = {}) {
  const out = [];
  const seen = new Set();
  const ignoreMatchers = ignore.map((p) => {
    const escaped = p.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*");
    return new RegExp("^" + escaped + "$");
  });
  const skip = (rel, base) => ignoreMatchers.some((re) => re.test(rel) || re.test(base));

  function visit(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(process.cwd(), abs).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(entry.name)) continue;
        if (skip(rel + "/", entry.name)) continue;
        visit(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (LOCKFILES.has(entry.name)) continue;
      if (skip(rel, entry.name)) continue;
      const kind =
        entry.name === "package.json"
          ? "npm"
          : entry.name === "pyproject.toml"
            ? "pyproject"
            : entry.name === "Pipfile"
              ? "pipfile"
              : /^requirements.*\.txt$/i.test(entry.name)
                ? "requirements"
                : null;
      if (!kind) continue;
      if (seen.has(abs)) continue;
      seen.add(abs);
      let text;
      try {
        text = fs.readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      out.push({ path: rel, abs, kind, text });
    }
  }
  visit(path.resolve(rootDir));
  return out;
}

/* ---------- manifest parsing ---------- */

const lineOf = (text, index) => text.slice(0, Math.max(0, index)).split("\n").length;

function requirementName(spec) {
  const cleaned = spec.split(";")[0].trim();
  const m = cleaned.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(.*)$/);
  if (!m) return null;
  return { name: m[1], version: (m[3] || "").trim() };
}

function parseRequirements(text) {
  const deps = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const raw = line.replace(/#.*$/, "").trim();
    if (!raw) return;
    if (/^(-r|--requirement|-c|--constraint|-e|--editable|--index-url|--extra-index-url|--find-links|--no-)/i.test(raw)) return;
    if (/^(git\+|https?:|file:)/i.test(raw)) return;
    const parsed = requirementName(raw);
    if (!parsed) return;
    deps.push({ registry: "pypi", name: parsed.name, spec: parsed.version, line: i + 1 });
  });
  return deps;
}

function parsePackageJson(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const deps = [];
  for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const block = json[section];
    if (!block || typeof block !== "object") continue;
    for (const [name, spec] of Object.entries(block)) {
      const at = text.indexOf(`"${name}"`);
      deps.push({ registry: "npm", name, spec: String(spec), line: at === -1 ? 1 : lineOf(text, at) });
    }
  }
  return deps;
}

function parsePyproject(text) {
  const deps = [];
  // [project] dependencies = [ ... ] and optional-dependencies tables
  const arrayRe = /^[ \t]*dependencies[ \t]*=[ \t]*\[([\s\S]*?)\]/gm;
  let m;
  while ((m = arrayRe.exec(text)) !== null) {
    const startLine = lineOf(text, m.index);
    const items = m[1]
      .split("\n")
      .map((s) => s.trim().replace(/,$/, ""))
      .filter((s) => s && !s.startsWith("#"));
    items.forEach((item, k) => {
      const quoted = item.match(/^["'](.+)["']$/);
      const spec = quoted ? quoted[1] : item;
      const parsed = requirementName(spec);
      if (!parsed) return;
      deps.push({ registry: "pypi", name: parsed.name, spec: parsed.version, line: startLine + k });
    });
  }
  // [tool.poetry.dependencies] style tables: name = "^1.2" or { version = "..." }
  const sectionRe = /^[ \t]*\[(tool\.poetry\.(?:dev-)?dependencies|tool\.poetry\.group\.[^.]+\.dependencies)\][ \t]*$/gm;
  while ((m = sectionRe.exec(text)) !== null) {
    const rest = text.slice(m.index + m[0].length);
    const lines = rest.split("\n").slice(1);
    let offset = lineOf(text, m.index) + 1;
    for (const line of lines) {
      if (/^\s*\[/.test(line)) break;
      const km = line.match(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.+)$/);
      if (km) {
        const name = km[1];
        if (name.toLowerCase() !== "python") {
          const ver = (km[2].match(/["']([^"']+)["']/) || [])[1] || km[2];
          deps.push({ registry: "pypi", name, spec: ver, line: offset });
        }
      }
      offset += 1;
    }
  }
  return deps;
}

function parsePipfile(text) {
  const deps = [];
  const sectionRe = /^[ \t]*\[(packages|dev-packages)\][ \t]*$/gm;
  let m;
  while ((m = sectionRe.exec(text)) !== null) {
    const lines = text.slice(m.index + m[0].length).split("\n").slice(1);
    let offset = lineOf(text, m.index) + 1;
    for (const line of lines) {
      if (/^\s*\[/.test(line)) break;
      const km = line.match(/^\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)"?\s*=\s*(.+)$/);
      if (km) {
        const ver = (km[2].match(/["']([^"']+)["']/) || [])[1] || km[2].trim();
        deps.push({ registry: "pypi", name: km[1], spec: ver, line: offset });
      }
      offset += 1;
    }
  }
  return deps;
}

const PARSERS = {
  npm: parsePackageJson,
  requirements: parseRequirements,
  pyproject: parsePyproject,
  pipfile: parsePipfile,
};

/* ---------- checking ---------- */

function listVectors(entry, limit = 4) {
  const ids = entry.failing.slice(0, limit).map((f) => `${f.id} (${f.category})`);
  const more = entry.failing.length > limit ? ` and ${entry.failing.length - limit} more` : "";
  return ids.join(", ") + more;
}

function describeVersion(entry, spec) {
  if (!spec) return "";
  const exact = spec.replace(/^[=~^]+/, "").trim();
  if (!exact || !entry.version) return "";
  if (exact !== entry.version) return ` You declare ${spec}; the measurement is at ${entry.version}.`;
  return "";
}

function checkDependency(dep, entry, bidi) {
  const where = `\`${dep.name}\``;
  if (entry && entry.fail > 0) {
    const message =
      `${where}${entry.version ? ` ${entry.version}` : ""} fails ${entry.fail} of the ${entry.vectors} Arabic shaping conformance vectors: ` +
      `${listVectors(entry)}` +
      (entry.unsupported ? `; ${entry.unsupported} more it cannot do at all` : "") +
      `. Example: ${entry.failing[0].why}` +
      `${describeVersion(entry, dep.spec)} Measured ${entry.date || "recently"}: ${libraries.kit.results}`;
    return { rule: "dependency", severity: "warning", line: dep.line, column: 1, endColumn: 1, message, data: { library: entry.name, vectors: entry.failing.map((f) => f.id) } };
  }
  if (bidi && bidi.length) {
    const bad = bidi.filter((b) => b.mismatches > 0);
    const good = bidi.filter((b) => b.mismatches === 0);
    if (bad.length) {
      const cases = bad[0].cases.toLocaleString("en-US");
      const message =
        `${where} ${bad[0].version || ""} is measured against Unicode's own BidiCharacterTest (${cases} cases): ` +
        `${bad[0].path ? `the ${bad[0].path} ` : ""}mismatches ${bad[0].mismatches.toLocaleString("en-US")} of them, ` +
        `every one a case containing a bracket pair.` +
        (good.length
          ? ` The ${good.map((g) => g.path || "other").join(" and ")} matches all ${cases}.`
          : "") +
        ` If you call that path, bracket groups will reorder wrongly. ${libraries.kit.bidi_results}`;
      return { rule: "dependency", severity: "warning", line: dep.line, column: 1, endColumn: 1, message, data: { library: dep.name, bidi: true } };
    }
  }
  return null;
}

/**
 * Check every manifest under the roots. Returns {findings, stats}.
 */
function checkDependencies({ roots, ignore = [] }) {
  const findings = [];
  const stats = { manifests: 0, declared: 0, measured: 0, failing: 0, clean: 0, censusOnly: 0, bidiMismatch: 0 };
  const seen = new Set();

  for (const root of roots) {
    for (const manifest of findManifests(root, { ignore })) {
      stats.manifests += 1;
      const deps = PARSERS[manifest.kind](manifest.text);
      for (const dep of deps) {
        const key = normalize(dep.registry, dep.name) + "|" + dep.registry;
        const dedupe = `${manifest.path}|${key}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        stats.declared += 1;
        const entry = index.get(key);
        const bidi = bidiIndex.get(key);
        if (entry) {
          stats.measured += 1;
          if (entry.fail > 0) stats.failing += 1;
          else stats.clean += 1;
        } else if (bidi) {
          stats.measured += 1;
          if (bidi.some((b) => b.mismatches > 0)) stats.bidiMismatch += 1;
          else stats.clean += 1;
        } else if (censusIndex.has(key)) {
          stats.censusOnly += 1;
        }
        const finding = checkDependency(dep, entry, bidi);
        if (finding) findings.push({ ...finding, path: manifest.path });
      }
    }
  }
  return { findings, stats };
}

module.exports = { checkDependencies, findManifests, PARSERS, libraries };
