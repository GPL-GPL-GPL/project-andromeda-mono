import { describe, expect, it } from "vitest";

import { DEFAULT_RETENTION_CONFIG } from "./retentionConfig";

describe("DEFAULT_RETENTION_CONFIG", () => {
  it("matches the documented Phase 7 defaults (worktree=30d, audit=90d, usage=365d)", () => {
    expect(DEFAULT_RETENTION_CONFIG.worktreeTtlDays).toBe(30);
    expect(DEFAULT_RETENTION_CONFIG.auditLogTtlDays).toBe(90);
    expect(DEFAULT_RETENTION_CONFIG.usageTtlDays).toBe(365);
  });
});
