import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createProjectScanner } from "./scanner";

describe("FilesystemProjectScanner", () => {
  it("creates newly discovered projects as dormant", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "andromeda-scanner-"));
    try {
      await mkdir(path.join(root, "alpha"));

      const entries = await createProjectScanner().scan(root);

      expect(entries).toHaveLength(1);
      expect(entries[0]?.name).toBe("alpha");
      expect(entries[0]?.lifecycle).toBe("dormant");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
