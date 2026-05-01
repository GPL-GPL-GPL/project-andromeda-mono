import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";

import type {
  AtlasBlockKind,
  AtlasWorkflowIndex,
  AtlasWorkflowVersionArtifact
} from "@andromeda/workflow-atlas";

import { AtlasCanvasRenderer, type AtlasBlockRef } from "./atlasRenderer";
import {
  createInitialAtlasViewState,
  fitAtlasViewToBounds,
  resetAtlasView,
  zoomAtlasView,
  type AtlasViewState
} from "./atlasViewState";
import {
  getVersionEntry,
  getWorkflowEntry,
  listRendererBlocks,
  loadWorkflowIndex,
  loadWorkflowVersionArtifact,
  resolveSelectedBlock,
  selectCurrentVersionEntry,
  selectDefaultWorkflowEntry,
  type AtlasSelectedBlock
} from "./data/atlasData";
import { MermaidPreview } from "./mermaidPreview";

interface AppProps {
  readonly initialIndex?: AtlasWorkflowIndex;
  readonly initialArtifact?: AtlasWorkflowVersionArtifact;
}

type StageMode = "atlas" | "mermaid";

export function App({ initialIndex, initialArtifact }: AppProps): ReactElement {
  const initialWorkflow = initialIndex === undefined ? null : selectDefaultWorkflowEntry(initialIndex);
  const initialVersion = initialWorkflow === null ? null : selectCurrentVersionEntry(initialWorkflow);
  const [index, setIndex] = useState<AtlasWorkflowIndex | null>(initialIndex ?? null);
  const [artifact, setArtifact] = useState<AtlasWorkflowVersionArtifact | null>(initialArtifact ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [artifactError, setArtifactError] = useState<string | null>(null);
  const [workflowId, setWorkflowId] = useState<string>(initialWorkflow?.workflowId ?? "");
  const [versionId, setVersionId] = useState<string>(initialVersion?.id ?? "");
  const [selectedBlock, setSelectedBlock] = useState<AtlasBlockRef | null>(null);
  const [view, setView] = useState<AtlasViewState>(() => createInitialAtlasViewState());
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [fittedArtifactKey, setFittedArtifactKey] = useState<string | null>(null);
  const [stageMode, setStageMode] = useState<StageMode>("atlas");

  useEffect(() => {
    if (initialIndex !== undefined) {
      return;
    }

    let cancelled = false;
    loadWorkflowIndex()
      .then((loadedIndex) => {
        if (cancelled) {
          return;
        }
        const defaultWorkflow = selectDefaultWorkflowEntry(loadedIndex);
        const defaultVersion = defaultWorkflow === null ? null : selectCurrentVersionEntry(defaultWorkflow);
        setIndex(loadedIndex);
        setWorkflowId(defaultWorkflow?.workflowId ?? "");
        setVersionId(defaultVersion?.id ?? "");
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialIndex]);

  const workflow = useMemo(
    () => (index !== null && workflowId.length > 0 ? getWorkflowEntry(index, workflowId) : null),
    [index, workflowId]
  );

  useEffect(() => {
    if (workflow === null) {
      return;
    }

    const currentVersion = selectCurrentVersionEntry(workflow);
    setVersionId(currentVersion?.id ?? "");
  }, [workflow]);

  const version = useMemo(
    () => (workflow !== null && versionId.length > 0 ? getVersionEntry(workflow, versionId) : null),
    [workflow, versionId]
  );

  useEffect(() => {
    if (version === null || initialArtifact !== undefined) {
      return;
    }

    let cancelled = false;
    setArtifact(null);
    setArtifactError(null);
    loadWorkflowVersionArtifact(version.artifactPath)
      .then((loadedArtifact) => {
        if (!cancelled) {
          setArtifact(loadedArtifact);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setArtifactError(error instanceof Error ? error.message : String(error));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialArtifact, version]);

  useEffect(() => {
    if (artifact === null) {
      setSelectedBlock(null);
      return;
    }

    const firstNode = artifact.layout.nodes[0];
    setSelectedBlock(firstNode === undefined ? null : { kind: "node", id: firstNode.id });
    setView(resetAtlasView());
    setFittedArtifactKey(null);
  }, [artifact]);

  useEffect(() => {
    if (artifact === null || canvasSize.width <= 0 || canvasSize.height <= 0) {
      return;
    }

    const artifactKey = `${artifact.workflowId}:${artifact.versionId}`;
    if (fittedArtifactKey === artifactKey) {
      return;
    }

    setView(fitAtlasViewToBounds(artifact.layout.bounds, canvasSize));
    setFittedArtifactKey(artifactKey);
  }, [artifact, canvasSize, fittedArtifactKey]);

  const selectedAssessment = useMemo(
    () => (artifact === null ? null : resolveSelectedBlock(artifact, selectedBlock)),
    [artifact, selectedBlock]
  );
  const blocks = useMemo(() => (artifact === null ? [] : listRendererBlocks(artifact)), [artifact]);
  const selectBlock = useCallback((kind: AtlasBlockKind, id: string) => {
    setSelectedBlock({ kind, id });
  }, []);

  if (loadError !== null) {
    return <ShellMessage title="Workflow Atlas failed to load" body={loadError} />;
  }

  if (index === null || workflow === null || version === null) {
    return <ShellMessage title="Workflow Atlas" body="Loading workflow index..." />;
  }

  const activeArtifact = artifact;

  return (
    <main className="atlasShell">
      <header className="atlasTopbar">
        <div>
          <p className="eyebrow">Mermaid-first workflow audit platform</p>
          <h1>Workflow Atlas</h1>
        </div>
        <div className="selectors" aria-label="Workflow selectors">
          <label>
            Workflow
            <select value={workflow.workflowId} onChange={(event) => setWorkflowId(event.target.value)}>
              {index.workflows.map((candidate) => (
                <option key={candidate.workflowId} value={candidate.workflowId}>
                  {candidate.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Version
            <select value={version.id} onChange={(event) => setVersionId(event.target.value)}>
              {workflow.versions.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.id}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      <section className="atlasMain">
        <aside className="atlasPanel blockPanel">
          <PanelHeading
            title="Blocks"
            detail={
              activeArtifact === null
                ? "loading"
                : `${activeArtifact.graph.nodes.length} nodes / ${activeArtifact.graph.edges.length} edges`
            }
          />
          {activeArtifact === null ? (
            <p className="emptyState">Loading selected workflow artifact...</p>
          ) : (
            <div className="blockScroller">
              <BlockGroup title="Subgraphs">
                {blocks
                  .filter((block) => block.kind === "subgraph")
                  .map((block) => (
                    <BlockButton
                      block={block}
                      key={`${block.kind}:${block.id}`}
                      selected={selectedBlock?.kind === block.kind && selectedBlock.id === block.id}
                      onSelect={selectBlock}
                    />
                  ))}
              </BlockGroup>
              <BlockGroup title="Nodes">
                {blocks
                  .filter((block) => block.kind === "node")
                  .map((block) => (
                    <BlockButton
                      block={block}
                      key={`${block.kind}:${block.id}`}
                      selected={selectedBlock?.kind === block.kind && selectedBlock.id === block.id}
                      onSelect={selectBlock}
                    />
                  ))}
              </BlockGroup>
              <BlockGroup title="Edges">
                {blocks
                  .filter((block) => block.kind === "edge")
                  .map((block) => (
                    <BlockButton
                      block={block}
                      key={`${block.kind}:${block.id}`}
                      selected={selectedBlock?.kind === block.kind && selectedBlock.id === block.id}
                      onSelect={selectBlock}
                    />
                  ))}
              </BlockGroup>
            </div>
          )}
        </aside>

        <section className="diagramStage">
          <div className="diagramToolbar">
            <div>
              <h2>{workflow.title}</h2>
              <p>{workflow.domain} / {workflow.owner}</p>
            </div>
            <div className="toolbarActions">
              <div className="segmentedControl" aria-label="Atlas view mode">
                <button
                  type="button"
                  data-selected={stageMode === "atlas"}
                  onClick={() => setStageMode("atlas")}
                >
                  Atlas
                </button>
                <button
                  type="button"
                  data-selected={stageMode === "mermaid"}
                  onClick={() => setStageMode("mermaid")}
                >
                  Mermaid
                </button>
              </div>
              <button type="button" onClick={() => setView((current) => zoomAtlasView(current, 1 / 1.18))}>
                Zoom out
              </button>
              <button type="button" onClick={() => setView((current) => zoomAtlasView(current, 1.18))}>
                Zoom in
              </button>
              <button
                type="button"
                onClick={() =>
                  activeArtifact === null
                    ? setView(resetAtlasView())
                    : setView(fitAtlasViewToBounds(activeArtifact.layout.bounds, canvasSize))
                }
              >
                Fit
              </button>
              <button type="button" onClick={() => setView(resetAtlasView())}>
                Reset
              </button>
              <output>{Math.round(view.scale * 100)}%</output>
            </div>
          </div>
          {artifactError !== null ? (
            <pre className="renderError">{artifactError}</pre>
          ) : activeArtifact === null ? (
            <div className="loadingStage">Loading artifact...</div>
          ) : stageMode === "atlas" ? (
            <AtlasCanvasRenderer
              artifact={activeArtifact}
              selectedBlock={selectedBlock}
              view={view}
              onViewChange={setView}
              onSelectBlock={setSelectedBlock}
              onViewportSizeChange={setCanvasSize}
            />
          ) : (
            <MermaidPreview mermaid={activeArtifact.mermaid} />
          )}
        </section>

        <aside className="atlasPanel assessmentPanel">
          <PanelHeading
            title="Assessment"
            detail={
              activeArtifact === null
                ? "loading"
                : `${activeArtifact.findings.length} finding${activeArtifact.findings.length === 1 ? "" : "s"}`
            }
          />
          {selectedAssessment === null ? (
            <p className="emptyState">Select a block to inspect metadata and findings.</p>
          ) : (
            <BlockAssessment assessment={selectedAssessment} />
          )}
        </aside>
      </section>
    </main>
  );
}

function BlockButton({
  block,
  selected,
  onSelect
}: {
  readonly block: ReturnType<typeof listRendererBlocks>[number];
  readonly selected: boolean;
  readonly onSelect: (kind: AtlasBlockKind, id: string) => void;
}): ReactElement {
  return (
    <button
      className="blockButton"
      data-selected={selected}
      type="button"
      onClick={() => onSelect(block.kind, block.id)}
    >
      <span>{block.kind} / line {block.line}</span>
      <strong>{block.title}</strong>
      <em>{block.findingCount} findings</em>
    </button>
  );
}

function BlockAssessment({ assessment }: { readonly assessment: AtlasSelectedBlock }): ReactElement {
  const metadataEntries = Object.entries(assessment.metadata ?? {});

  return (
    <div className="assessmentStack">
      <div className="selectedBlock">
        <p>{assessment.kind}</p>
        <h3>{assessment.title}</h3>
        <span>{assessment.summary}</span>
      </div>
      <section>
        <h4>Metadata</h4>
        {metadataEntries.length === 0 ? (
          <p className="emptyState">No metadata attached.</p>
        ) : (
          <dl className="metadataList">
            {metadataEntries.map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{formatMetadataValue(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <section>
        <h4>Findings</h4>
        {assessment.findings.length === 0 ? (
          <p className="emptyState">No findings for this block.</p>
        ) : (
          <ul className="findingList">
            {assessment.findings.map((finding) => (
              <li key={finding.id} data-severity={finding.severity}>
                <strong>{finding.severity}</strong>
                <span>{finding.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function PanelHeading({ title, detail }: { readonly title: string; readonly detail: string }): ReactElement {
  return (
    <div className="panelHeading">
      <h2>{title}</h2>
      <span>{detail}</span>
    </div>
  );
}

function BlockGroup({
  title,
  children
}: {
  readonly title: string;
  readonly children: ReactElement | readonly ReactElement[];
}): ReactElement {
  return (
    <section className="blockGroup">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function ShellMessage({ title, body }: { readonly title: string; readonly body: string }): ReactElement {
  return (
    <main className="shellMessage">
      <h1>{title}</h1>
      <p>{body}</p>
    </main>
  );
}

function formatMetadataValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.join(", ");
  }
  return String(value);
}
