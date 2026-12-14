"use strict";
/* Walking a repository: which files are text we can read, and which are noise. */

const fs = require("fs");
const path = require("path");

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".icns", ".tif", ".tiff",
  ".pdf", ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".jar", ".war",
  ".ttf", ".otf", ".woff", ".woff2", ".eot", ".ttc",
  ".mp3", ".mp4", ".m4a", ".wav", ".ogg", ".flac", ".webm", ".mov", ".avi",
  ".wasm", ".so", ".dylib", ".dll", ".exe", ".o", ".a", ".class", ".pyc", ".pyo",
  ".sqlite", ".db", ".bin", ".dat", ".pack", ".idx", ".glb", ".gltf", ".blend",
  ".psd", ".ai", ".sketch", ".fig", ".heic", ".avif",
]);

const LOCKFILES = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json",
  "poetry.lock", "Pipfile.lock", "Cargo.lock", "composer.lock", "Gemfile.lock",
  "go.sum", "packages.lock.json", "uv.lock", "bun.lockb",
]);

const ALWAYS_SKIP_DIRS = new Set([
  ".git", ".hg", ".svn", "node_modules", "bower_components", ".venv", "venv",
  "env", "__pycache__", ".mypy_cache", ".pytest_cache", ".tox", ".next", ".nuxt",
  ".svelte-kit", "dist", "build", "target", "out", "vendor", ".gradle", ".idea",
  ".cache", "coverage", ".terraform", ".serverless", "Pods", ".dart_tool",
]);

/* Minimal glob: ** crosses directories, * stays inside one segment, ? is one
 * character. A pattern without a slash also matches the file's base name. */
function globToRegExp(pattern) {
  let p = pattern.trim();
  if (!p) return null;
  let anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  let re = "";
  for (let i = 0; i < p.length; i += 1) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        i += 1;
        if (p[i + 1] === "/") {
          i += 1;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(c)) {
      re += "\\" + c;
    } else {
      re += c;
    }
  }
  return new RegExp("^" + (anchored ? "" : "(?:.*/)?") + re + (p.endsWith("/") ? ".*" : "") + "$");
}

function compileIgnore(patterns) {
  return (patterns || [])
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith("#"))
    .map(globToRegExp)
    .filter(Boolean);
}

function isIgnored(relPath, base, matchers) {
  for (const re of matchers) {
    if (re.test(relPath) || re.test(base)) return true;
  }
  return false;
}

function looksTextual(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i += 1) if (buf[i] === 0) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

/**
 * Yield {path, rel, text} for every readable text file under the given roots.
 * Paths in the result are relative to `cwd`, with forward slashes, so a finding
 * points at the file the way GitHub and the maintainer name it.
 */
function* walkFiles({ roots, cwd = process.cwd(), ignore = [], maxBytes = 2 * 1024 * 1024, followLinks = false }) {
  const matchers = compileIgnore(ignore);
  const seen = new Set();

  function* visit(absPath) {
    let stat;
    try {
      stat = fs.statSync(absPath);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      let entries;
      try {
        entries = fs.readdirSync(absPath, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) {
        const child = path.join(absPath, entry.name);
        const rel = path.relative(cwd, child).split(path.sep).join("/");
        if (entry.isDirectory()) {
          if (ALWAYS_SKIP_DIRS.has(entry.name)) continue;
          if (isIgnored(rel + "/", entry.name, matchers)) continue;
          yield* visit(child);
        } else if (entry.isFile() || (entry.isSymbolicLink() && followLinks)) {
          if (LOCKFILES.has(entry.name)) continue;
          if (BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
          if (isIgnored(rel, entry.name, matchers)) continue;
          if (seen.has(rel)) continue;
          let size;
          try {
            size = fs.statSync(child).size;
          } catch {
            continue;
          }
          if (size > maxBytes) continue;
          let buf;
          try {
            buf = fs.readFileSync(child);
          } catch {
            continue;
          }
          if (!looksTextual(buf)) continue;
          seen.add(rel);
          yield { path: rel, abs: child, text: buf.toString("utf8") };
        }
      }
    } else if (stat.isFile()) {
      const rel = path.relative(cwd, absPath).split(path.sep).join("/");
      if (isIgnored(rel, path.basename(absPath), matchers)) return;
      if (stat.size > maxBytes) return;
      let buf;
      try {
        buf = fs.readFileSync(absPath);
      } catch {
        return;
      }
      if (!looksTextual(buf)) return;
      seen.add(rel);
      yield { path: rel, abs: absPath, text: buf.toString("utf8") };
    }
  }

  for (const root of roots) {
    const abs = path.resolve(cwd, root);
    yield* visit(abs);
  }
}

module.exports = { walkFiles, compileIgnore, globToRegExp, BINARY_EXTENSIONS, LOCKFILES, ALWAYS_SKIP_DIRS };
