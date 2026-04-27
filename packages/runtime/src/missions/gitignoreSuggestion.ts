import type { ProjectCatalogEntry } from "@andromeda/shared/domain/types";

/**
 * Build a stack-aware `.gitignore` body for `git init` of a previously
 * untracked project. Lives in `runtime/missions/` so the worktreeManager
 * + IPC handlers (the only callers) can both consume it without a cross
 * package import.
 *
 * Goals:
 *   - Exclude well-known build outputs and caches per detected language
 *     so the auto-init commit doesn't capture node_modules / target / .venv.
 *   - Always exclude common secret/log/macOS noise so a user without a
 *     project-tuned .gitignore can't accidentally commit `.env` or AWS keys.
 *
 * Non-goals:
 *   - Enumerate every plausible ignore pattern. The user can extend the
 *     `.gitignore` after init; this is a baseline, not a final policy.
 */

interface GitignoreSection {
  readonly title: string;
  readonly patterns: readonly string[];
}

const UNIVERSAL_SECTION: GitignoreSection = {
  title: "Secrets and host noise (Andromeda baseline)",
  patterns: [
    ".env",
    ".env.local",
    ".env.*.local",
    "*.log",
    "*.pem",
    "*.key",
    "secrets.json",
    ".DS_Store",
    "Thumbs.db"
  ]
};

const LANGUAGE_SECTIONS: Readonly<Record<string, GitignoreSection>> = {
  javascript: {
    title: "JavaScript / Node",
    patterns: ["node_modules/", "dist/", "build/", "out/", ".next/", "coverage/", "*.tsbuildinfo"]
  },
  typescript: {
    title: "TypeScript / Node",
    patterns: ["node_modules/", "dist/", "build/", "out/", ".next/", "coverage/", "*.tsbuildinfo"]
  },
  python: {
    title: "Python",
    patterns: ["__pycache__/", "*.pyc", "*.pyo", ".venv/", "venv/", "env/", ".pytest_cache/", ".mypy_cache/", ".ruff_cache/", "*.egg-info/", "dist/", "build/"]
  },
  rust: {
    title: "Rust / Cargo",
    patterns: ["target/", "Cargo.lock"]
  },
  go: {
    title: "Go",
    patterns: ["bin/", "vendor/"]
  },
  java: {
    title: "Java / JVM",
    patterns: [".gradle/", "build/", "target/", "*.class", ".idea/"]
  },
  csharp: {
    title: "C# / .NET",
    patterns: ["bin/", "obj/", "*.user", "*.suo"]
  }
};

export interface GitignoreSuggestionInput {
  readonly stack: ProjectCatalogEntry["stack"];
}

/**
 * Pure function — returns a deterministic `.gitignore` body for the given
 * detected stack. Sections appear in stable order so two calls on the same
 * input produce byte-identical output (useful for snapshot tests + the
 * preview affordance).
 */
export function suggestGitignore(input: GitignoreSuggestionInput): string {
  const lines: string[] = [];
  const seen = new Set<string>();

  function appendSection(section: GitignoreSection): void {
    lines.push(`# ${section.title}`);
    for (const pattern of section.patterns) {
      if (!seen.has(pattern)) {
        lines.push(pattern);
        seen.add(pattern);
      }
    }
    lines.push("");
  }

  // Language sections come first so they appear at the top of the file —
  // gives the user a clear "we detected python, here are the python rules"
  // story before the universal section.
  const languageKeys = new Set<string>();
  for (const language of input.stack.languages) {
    const key = language.toLowerCase();
    if (key in LANGUAGE_SECTIONS) {
      languageKeys.add(key);
    }
  }
  // Stable iteration order: alphabetical so output is deterministic.
  for (const key of [...languageKeys].sort()) {
    const section = LANGUAGE_SECTIONS[key];
    if (section !== undefined) {
      appendSection(section);
    }
  }

  appendSection(UNIVERSAL_SECTION);

  return lines.join("\n").replace(/\n+$/u, "\n");
}

/**
 * Match a relative path against the suggested gitignore. Used by the
 * preview IPC to filter the file list. Conservative: pattern matching
 * is glob-lite (no `**`, no character classes). Mirrors the patterns
 * we actually emit, not the full gitignore spec.
 */
export function isPathIgnoredByPatterns(
  relativePath: string,
  patterns: readonly string[]
): boolean {
  const normalized = relativePath.replace(/\\/gu, "/");
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (pattern.length === 0 || pattern.startsWith("#")) {
      continue;
    }
    if (matchesPattern(normalized, pattern)) {
      return true;
    }
  }
  return false;
}

function matchesPattern(relativePath: string, pattern: string): boolean {
  // Directory pattern (trailing slash): match any path that has the
  // directory as a segment. e.g. `node_modules/` matches both
  // `node_modules/foo/bar.js` (top-level) and
  // `packages/x/node_modules/foo.js` (nested).
  if (pattern.endsWith("/")) {
    const directory = pattern.slice(0, -1);
    if (relativePath === directory || relativePath.startsWith(`${directory}/`)) {
      return true;
    }
    return relativePath.includes(`/${directory}/`);
  }
  // Glob `*`: convert to a permissive segment regex.
  if (pattern.includes("*")) {
    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
      .replace(/\*/gu, "[^/]*");
    const regex = new RegExp(`(^|/)${escaped}$`, "u");
    return regex.test(relativePath);
  }
  // Plain pattern: match exact basename or full relative path.
  if (relativePath === pattern) {
    return true;
  }
  const segments = relativePath.split("/");
  return segments.includes(pattern);
}
