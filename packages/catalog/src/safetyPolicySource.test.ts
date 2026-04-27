import os from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import type { SettingsRepository } from "@andromeda/shared/db/repository";
import type { SafetyPolicy } from "@andromeda/shared/domain/types";

import {
  BUILT_IN_DEFAULT_SAFETY_POLICY,
  CompositeSafetyPolicySource,
  JsonFileSafetyPolicySource,
  SETTINGS_DEFAULT_POLICY_KEY,
  SETTINGS_PER_PROJECT_PREFIX,
  SettingsBackedSafetyPolicySource,
  defaultSafetyPoliciesFilePath
} from "./safetyPolicySource";

import type { SafetyPolicySource } from "./safetyPolicySource";

class InMemorySettingsRepository implements SettingsRepository {
  private readonly store = new Map<string, unknown>();

  public async get<T>(key: string): Promise<T | null> {
    if (!this.store.has(key)) {
      return null;
    }
    return this.store.get(key) as T;
  }

  public async set<T>(key: string, value: T): Promise<void> {
    this.store.set(key, value);
  }

  public async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  public async entries(): Promise<ReadonlyArray<readonly [string, unknown]>> {
    return Array.from(this.store.entries()).map(([k, v]) => [k, v] as const);
  }
}

function makeFilePolicy(overrides: Partial<SafetyPolicy> = {}): SafetyPolicy {
  return {
    id: "file-default",
    allowedPaths: [path.resolve("/tmp/work")],
    deniedCommands: ["rm"],
    approvalThresholds: ["destructive-write"],
    networkPolicy: "local-only",
    sandboxMode: "workspace-write",
    destructiveActionRules: ["confirm-before-rm-recursive"],
    ...overrides
  };
}

describe("BUILT_IN_DEFAULT_SAFETY_POLICY", () => {
  it("has the round-5 specified shape", () => {
    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.id).toBe("built-in-default");
    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.networkPolicy).toBe("local-only");
    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.sandboxMode).toBe("workspace-write");

    const home = os.homedir();
    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.allowedPaths).toContain(home);
    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.allowedPaths).toContain(path.join(home, "projects"));
    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.allowedPaths).toContain(path.join(home, "Documents"));

    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.deniedCommands).toEqual(
      expect.arrayContaining([
        "rm -rf /",
        "rm -rf ~",
        "regex:^sudo\\s",
        "regex:^shutdown",
        "regex:^reboot",
        "regex:^mkfs",
        "regex:^dd\\s.*of=/dev/"
      ])
    );

    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.approvalThresholds).toEqual(
      expect.arrayContaining([
        "destructive-write",
        "network-egress-public",
        "credential-access",
        "cross-project-write"
      ])
    );

    expect(BUILT_IN_DEFAULT_SAFETY_POLICY.destructiveActionRules).toEqual(
      expect.arrayContaining([
        "confirm-before-rm-recursive",
        "confirm-before-git-reset-hard"
      ])
    );
  });
});

describe("defaultSafetyPoliciesFilePath", () => {
  it("joins the appData root with agent-home/safety-policies.json", () => {
    const result = defaultSafetyPoliciesFilePath(path.resolve("/tmp/appdata"));
    expect(result).toBe(
      path.join(path.resolve("/tmp/appdata"), "agent-home", "safety-policies.json")
    );
  });
});

describe("JsonFileSafetyPolicySource.loadDefault", () => {
  it("reads and validates a well-formed JSON file", () => {
    const fileBody = JSON.stringify({ default: makeFilePolicy() });
    const source = new JsonFileSafetyPolicySource({
      filePath: "/fake/safety-policies.json",
      readFile: () => fileBody
    });
    const policy = source.loadDefault();
    expect(policy.id).toBe("file-default");
    expect(policy.allowedPaths).toEqual([path.resolve("/tmp/work")]);
  });

  it("throws when the file is missing", () => {
    const source = new JsonFileSafetyPolicySource({
      filePath: "/does/not/exist.json",
      readFile: () => {
        const error = new Error("ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
    });
    expect(() => source.loadDefault()).toThrow(/ENOENT/);
  });

  it("throws when the file is malformed JSON", () => {
    const source = new JsonFileSafetyPolicySource({
      filePath: "/fake/safety-policies.json",
      readFile: () => "{not valid json"
    });
    expect(() => source.loadDefault()).toThrow();
  });

  it("throws when the default policy is missing required fields", () => {
    const source = new JsonFileSafetyPolicySource({
      filePath: "/fake/safety-policies.json",
      readFile: () => JSON.stringify({ default: { id: "missing-fields" } })
    });
    expect(() => source.loadDefault()).toThrow(/required/);
  });
});

describe("JsonFileSafetyPolicySource.loadForProject", () => {
  it("applies a partial override on top of the file default", () => {
    const fileBody = JSON.stringify({
      default: makeFilePolicy(),
      perProject: {
        "p-special": {
          networkPolicy: "open",
          allowedPaths: [path.resolve("/tmp/special")]
        }
      }
    });
    const source = new JsonFileSafetyPolicySource({
      filePath: "/fake/safety-policies.json",
      readFile: () => fileBody
    });
    const policy = source.loadForProject("p-special");
    expect(policy.networkPolicy).toBe("open");
    expect(policy.allowedPaths).toEqual([path.resolve("/tmp/special")]);
    // Untouched fields fall back to default.
    expect(policy.deniedCommands).toEqual(["rm"]);
    expect(policy.sandboxMode).toBe("workspace-write");
    expect(policy.id).toBe("file-default");
  });

  it("returns the default unchanged when no per-project override exists", () => {
    const fileBody = JSON.stringify({ default: makeFilePolicy() });
    const source = new JsonFileSafetyPolicySource({
      filePath: "/fake/safety-policies.json",
      readFile: () => fileBody
    });
    const policy = source.loadForProject("p-unknown");
    expect(policy).toEqual(makeFilePolicy());
  });
});

describe("SettingsBackedSafetyPolicySource", () => {
  let settings: InMemorySettingsRepository;

  beforeEach(() => {
    settings = new InMemorySettingsRepository();
  });

  it("returns the built-in default when settings are empty", async () => {
    const source = new SettingsBackedSafetyPolicySource({ settings });
    await source.refresh();
    const policy = source.loadDefault();
    expect(policy.id).toBe(BUILT_IN_DEFAULT_SAFETY_POLICY.id);
  });

  it("returns the stored policy when settings are populated", async () => {
    const stored = makeFilePolicy({ id: "settings-default", networkPolicy: "open" });
    await settings.set(SETTINGS_DEFAULT_POLICY_KEY, stored);

    const source = new SettingsBackedSafetyPolicySource({ settings });
    await source.refresh();

    const policy = source.loadDefault();
    expect(policy.id).toBe("settings-default");
    expect(policy.networkPolicy).toBe("open");
  });

  it("merges per-project overrides on top of the cached default", async () => {
    const storedDefault = makeFilePolicy({ id: "settings-default" });
    await settings.set(SETTINGS_DEFAULT_POLICY_KEY, storedDefault);
    const projectId = "p-7";
    await settings.set<Partial<SafetyPolicy>>(
      `${SETTINGS_PER_PROJECT_PREFIX}${projectId}`,
      { networkPolicy: "offline" }
    );

    const source = new SettingsBackedSafetyPolicySource({ settings });
    await source.refresh();
    await source.refreshForProject(projectId);

    const policy = source.loadForProject(projectId);
    expect(policy.networkPolicy).toBe("offline");
    // sandboxMode falls through to the built-in default (used as the merge
    // base when a partial override is loaded against an empty cached default
    // — verify it's the partial wins / base fills semantic).
    expect(policy.sandboxMode).toBe("workspace-write");
  });
});

describe("CompositeSafetyPolicySource", () => {
  it("falls through when the first source throws", () => {
    const failing: SafetyPolicySource = {
      loadDefault(): SafetyPolicy {
        throw new Error("primary source unavailable");
      },
      loadForProject(): SafetyPolicy {
        throw new Error("primary source unavailable");
      }
    };
    const fallback: SafetyPolicySource = {
      loadDefault(): SafetyPolicy {
        return makeFilePolicy({ id: "fallback" });
      },
      loadForProject(): SafetyPolicy {
        return makeFilePolicy({ id: "fallback-project" });
      }
    };

    const composite = new CompositeSafetyPolicySource([failing, fallback]);
    expect(composite.loadDefault().id).toBe("fallback");
    expect(composite.loadForProject("p-1").id).toBe("fallback-project");
  });

  it("returns the first source's success without invoking later sources", () => {
    const calls: string[] = [];
    const first: SafetyPolicySource = {
      loadDefault(): SafetyPolicy {
        calls.push("first.loadDefault");
        return makeFilePolicy({ id: "first" });
      },
      loadForProject(projectId: string): SafetyPolicy {
        calls.push(`first.loadForProject(${projectId})`);
        return makeFilePolicy({ id: `first-${projectId}` });
      }
    };
    const second: SafetyPolicySource = {
      loadDefault(): SafetyPolicy {
        calls.push("second.loadDefault");
        return makeFilePolicy({ id: "second" });
      },
      loadForProject(projectId: string): SafetyPolicy {
        calls.push(`second.loadForProject(${projectId})`);
        return makeFilePolicy({ id: `second-${projectId}` });
      }
    };

    const composite = new CompositeSafetyPolicySource([first, second]);
    expect(composite.loadDefault().id).toBe("first");
    expect(composite.loadForProject("p-9").id).toBe("first-p-9");
    expect(calls).toEqual(["first.loadDefault", "first.loadForProject(p-9)"]);
  });

  it("falls back to the built-in default when every source throws", () => {
    const explode: SafetyPolicySource = {
      loadDefault(): SafetyPolicy {
        throw new Error("boom");
      },
      loadForProject(): SafetyPolicy {
        throw new Error("boom");
      }
    };
    const composite = new CompositeSafetyPolicySource([explode, explode]);
    expect(composite.loadDefault().id).toBe(BUILT_IN_DEFAULT_SAFETY_POLICY.id);
    expect(composite.loadForProject("p-anything").id).toBe(
      BUILT_IN_DEFAULT_SAFETY_POLICY.id
    );
  });
});
