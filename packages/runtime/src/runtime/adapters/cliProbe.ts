import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 5_000;

/**
 * Locate a CLI binary on the user's PATH.
 *
 * Uses `where.exe` on Windows and `which` on POSIX. Returns the absolute path
 * to the first match, or `null` when the binary is unavailable. Unexpected
 * lookup failures (anything other than the lookup utility's "not found" exit
 * code) are logged via `console.error` so the main-process terminal surfaces
 * environment-level problems (PATH corruption, EPERM, missing where.exe).
 */
export async function locateBinary(name: string, logScope: string): Promise<string | null> {
  const isWindows = process.platform === "win32";
  const lookupCommand = isWindows ? "where.exe" : "which";

  try {
    const { stdout } = await execFileAsync(lookupCommand, [name], {
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true
    });

    const firstLine = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);

    return firstLine ?? null;
  } catch (error) {
    if (isUnexpectedLookupFailure(error)) {
      console.error(`[${logScope}] binary lookup failed for ${name}`, error);
    }
    return null;
  }
}

/**
 * Run `<binary> --version` to confirm the located executable can be invoked.
 *
 * We do not parse the version string here — the format varies between Codex
 * and Claude releases — but a successful exit is a strong signal the binary
 * is wired up correctly. Failures are logged for diagnostics.
 */
export async function probeVersion(binaryPath: string, logScope: string): Promise<boolean> {
  try {
    await execFileAsync(binaryPath, ["--version"], {
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true
    });
    return true;
  } catch (error) {
    console.error(`[${logScope}] version probe failed at ${binaryPath}`, error);
    return false;
  }
}

function isUnexpectedLookupFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return true;
  }

  const errno = (error as { code?: unknown }).code;

  // Exit code 1 from where.exe / which means "binary not found"; that's the
  // expected outcome for an absent runtime, not a fault.
  return errno !== 1 && errno !== "1";
}
