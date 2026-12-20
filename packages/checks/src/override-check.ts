/**
 * Warnings for pnpm overrides that no longer do their job (neibaur-labs/agent-ops#325).
 * Signature-only stub: the implementation follows the tests.
 */
export function overrideWarnings(lockfile: string): readonly string[] {
  throw new Error(`not implemented (${String(lockfile.length)})`);
}
