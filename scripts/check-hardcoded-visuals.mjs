import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const projectRoot = process.cwd();

const candidateExtensions = new Set([
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".glsl"
]);

const ignoredDirectories = new Set([
  ".git",
  ".github",
  "coverage",
  "dist",
  "docs",
  "node_modules",
  "out",
  "build",
  "playwright-report",
  "test-results"
]);

// Visual definitions live in shared. The color-check walks the whole monorepo
// and only allows literals inside these specific files.
const allowedVisualDefinitionFiles = new Set([
  path.normalize("packages/shared/src/design/tokens.ts"),
  path.normalize("packages/shared/src/design/material-recipes.ts"),
  path.normalize("scripts/check-hardcoded-visuals.mjs"),
  path.normalize("tests/scripts/checkHardcodedVisuals.test.ts")
]);

const visualLiteralPatterns = [
  {
    name: "hex color literal",
    pattern: /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g
  },
  {
    name: "CSS color function",
    pattern: /\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\s*\(/g
  },
  {
    name: "named CSS color literal",
    pattern:
      /(?<![-\w])(?:aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blue|brown|chartreuse|coral|crimson|cyan|fuchsia|gold|gray|green|grey|indigo|ivory|khaki|lavender|lime|magenta|maroon|navy|olive|orange|orchid|pink|plum|purple|red|salmon|silver|tan|teal|transparent|turquoise|violet|white|yellow)(?![-\w])/gi
  },
  {
    name: "shader vector color literal",
    pattern:
      /\bvec[34]\s*\(\s*(?:0?\.\d+|1(?:\.0+)?)\s*,\s*(?:0?\.\d+|1(?:\.0+)?)\s*,\s*(?:0?\.\d+|1(?:\.0+)?)(?:\s*,\s*(?:0?\.\d+|1(?:\.0+)?))?\s*\)/g
  }
];

async function collectCandidateFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) {
        files.push(...(await collectCandidateFiles(path.join(directory, entry.name))));
      }
      continue;
    }

    if (entry.isFile() && candidateExtensions.has(path.extname(entry.name))) {
      files.push(path.join(directory, entry.name));
    }
  }

  return files;
}

function toRelativePath(filePath) {
  return path.normalize(path.relative(projectRoot, filePath));
}

function getLineAndColumn(source, index) {
  const precedingSource = source.slice(0, index);
  const lines = precedingSource.split(/\r?\n/);
  const line = lines.length;
  const column = (lines.at(-1)?.length ?? 0) + 1;

  return { line, column };
}

function isObjectPropertyKey(source, index, valueLength) {
  const followingSource = source.slice(index + valueLength);
  if (/^\s*:/.test(followingSource)) {
    return true;
  }

  const precedingSource = source.slice(0, index);
  const followsAssignment = /^\s*=(?!=)/.test(followingSource);
  const precedesMemberAccess = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.$/.test(precedingSource);
  return followsAssignment && precedesMemberAccess;
}

const violations = [];
const files = await collectCandidateFiles(projectRoot);

for (const file of files) {
  const relativePath = toRelativePath(file);

  if (allowedVisualDefinitionFiles.has(relativePath)) {
    continue;
  }

  const source = await readFile(file, "utf8");

  for (const { name, pattern } of visualLiteralPatterns) {
    pattern.lastIndex = 0;

    for (const match of source.matchAll(pattern)) {
      const matchIndex = match.index ?? 0;
      const matchedValue = match[0];

      if (isObjectPropertyKey(source, matchIndex, matchedValue.length)) {
        continue;
      }

      const { line, column } = getLineAndColumn(source, matchIndex);

      violations.push({
        file: relativePath,
        line,
        column,
        name,
        value: matchedValue
      });
    }
  }
}

if (violations.length > 0) {
  console.error("Hardcoded visual values must live in semantic design tokens or material recipes.");

  for (const violation of violations) {
    console.error(
      `${violation.file}:${violation.line}:${violation.column} ${violation.name}: ${violation.value}`
    );
  }

  process.exitCode = 1;
}
