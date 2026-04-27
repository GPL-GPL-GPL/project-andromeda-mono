import { describe, expect, it } from "vitest";

import { isPathIgnoredByPatterns, suggestGitignore } from "./gitignoreSuggestion";

const baseStack = {
  languages: [] as readonly string[],
  frameworks: [] as readonly string[],
  packageManagers: [] as readonly string[],
  runtimes: [] as readonly string[]
};

describe("suggestGitignore", () => {
  it("emits a baseline universal section when no languages are detected", () => {
    const body = suggestGitignore({ stack: baseStack });
    expect(body).toContain(".env");
    expect(body).toContain("*.log");
    expect(body).toContain(".DS_Store");
    // No language section header should appear.
    expect(body).not.toContain("# Python");
    expect(body).not.toContain("# JavaScript");
  });

  it("includes a Python section when python is detected", () => {
    const body = suggestGitignore({ stack: { ...baseStack, languages: ["Python"] } });
    expect(body).toContain("# Python");
    expect(body).toContain("__pycache__/");
    expect(body).toContain(".venv/");
  });

  it("merges TypeScript + Python without duplicating overlapping patterns like build/ or dist/", () => {
    const body = suggestGitignore({
      stack: { ...baseStack, languages: ["TypeScript", "Python"] }
    });
    // Both sections include `build/` and `dist/`; should appear only once.
    const buildOccurrences = body.split("\n").filter((line) => line === "build/").length;
    const distOccurrences = body.split("\n").filter((line) => line === "dist/").length;
    expect(buildOccurrences).toBe(1);
    expect(distOccurrences).toBe(1);
  });

  it("is deterministic for the same input", () => {
    const a = suggestGitignore({ stack: { ...baseStack, languages: ["Rust", "Python"] } });
    const b = suggestGitignore({ stack: { ...baseStack, languages: ["Rust", "Python"] } });
    expect(a).toBe(b);
  });
});

describe("isPathIgnoredByPatterns", () => {
  const patterns = ["node_modules/", "*.log", ".env", ".env.local", "target/"];

  it("matches directory patterns at any nesting depth", () => {
    expect(isPathIgnoredByPatterns("node_modules/foo/bar.js", patterns)).toBe(true);
    expect(isPathIgnoredByPatterns("packages/x/node_modules/foo.js", patterns)).toBe(true);
  });

  it("matches glob patterns by basename", () => {
    expect(isPathIgnoredByPatterns("server.log", patterns)).toBe(true);
    expect(isPathIgnoredByPatterns("logs/server.log", patterns)).toBe(true);
  });

  it("matches plain patterns at any depth", () => {
    expect(isPathIgnoredByPatterns(".env", patterns)).toBe(true);
    expect(isPathIgnoredByPatterns("apps/desktop/.env", patterns)).toBe(true);
    expect(isPathIgnoredByPatterns(".env.local", patterns)).toBe(true);
  });

  it("does not match unrelated files", () => {
    expect(isPathIgnoredByPatterns("src/index.ts", patterns)).toBe(false);
    expect(isPathIgnoredByPatterns("README.md", patterns)).toBe(false);
  });

  it("normalizes Windows-style backslashes before matching", () => {
    expect(isPathIgnoredByPatterns("packages\\x\\node_modules\\foo.js", patterns)).toBe(true);
  });
});
