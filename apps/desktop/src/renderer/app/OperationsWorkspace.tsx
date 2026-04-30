import { type ReactElement } from "react";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import { ExecutionRunsWorkspace } from "./ExecutionRunsWorkspace";

export interface OperationsWorkspaceProps {
  readonly composerStarId: string | null;
  readonly stars: readonly ProjectStar[];
  readonly catalogRoot?: string;
}

export function OperationsWorkspace(props: OperationsWorkspaceProps): ReactElement {
  return (
    <div data-component="andromeda-operations-workspace">
      <ExecutionRunsWorkspace
        catalog={props.stars.map((star) => star.catalogEntry)}
        composerStarId={props.composerStarId}
        {...(props.catalogRoot !== undefined ? { catalogRoot: props.catalogRoot } : {})}
      />
    </div>
  );
}
