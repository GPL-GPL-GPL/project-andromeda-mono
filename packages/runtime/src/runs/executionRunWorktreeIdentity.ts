export const EXECUTION_RUN_WORKTREE_KEY_PREFIX = "execution-run" as const;

const EXECUTION_RUN_WORKTREE_KEY_SEPARATOR = "--node-" as const;

export interface ExecutionRunNodeWorktreeIdentity {
  readonly executionRunId: string;
  readonly executionNodeId: string;
}

export function executionRunNodeWorktreeKey(
  executionRunId: string,
  executionNodeId: string
): string {
  return `${EXECUTION_RUN_WORKTREE_KEY_PREFIX}-${executionRunId}${EXECUTION_RUN_WORKTREE_KEY_SEPARATOR}${executionNodeId}`;
}

export function parseExecutionRunNodeWorktreeKey(
  value: string
): ExecutionRunNodeWorktreeIdentity | null {
  const prefix = `${EXECUTION_RUN_WORKTREE_KEY_PREFIX}-`;
  if (!value.startsWith(prefix)) {
    return null;
  }
  const body = value.slice(prefix.length);
  const separatorIndex = body.indexOf(EXECUTION_RUN_WORKTREE_KEY_SEPARATOR);
  if (separatorIndex <= 0) {
    return null;
  }
  const executionRunId = body.slice(0, separatorIndex);
  const executionNodeId = body.slice(
    separatorIndex + EXECUTION_RUN_WORKTREE_KEY_SEPARATOR.length
  );
  if (executionRunId.length === 0 || executionNodeId.length === 0) {
    return null;
  }
  return { executionRunId, executionNodeId };
}
