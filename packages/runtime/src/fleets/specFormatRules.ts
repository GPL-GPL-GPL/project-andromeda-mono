export const SPEC_FORMAT_RULES = `# Parallel-prompt spec format

A spec is a markdown file. Each parallel lane is one section, defined by an H2.

## Required structure per lane

\`\`\`markdown
## Lane <ID> — <human title>

### Scope

Free prose describing what the lane does.

### File boundary

Allowed:
- \`path/to/file.ts\`
- \`path/to/dir/\` (trailing slash means whole-directory ownership)

Must not modify: anything else.

### Dependencies

One of:
- \`None.\` (no deps)
- \`Hard dep on Lane <ID>\` (gates the DAG; lane waits for that lane)
- \`Soft dep on Lane <ID>: <reason>\` (advisory; does NOT gate the DAG)

### Agent brief

> Blockquoted prose. This is the prompt the agent receives.
> Multi-paragraph is fine - separate paragraphs with a \`>\` blank line.
\`\`\`

## Hard rules the parser enforces

1. Lane ID must be unique. IDs are alphanumeric (e.g. \`0\`, \`3a\`).
2. \`Hard dep on Lane <ID>\` references must resolve to a real lane.
3. Owned paths must not overlap between lanes.
4. The hard-dep DAG must be acyclic.

## Soft vs. hard deps

Hard deps gate wave assignment - the lane waits for its hard-dep lane to merge
before spawning. Soft deps are informational only; they show up in the lane's
team-context.md so the agent knows about coordination, but they do not affect
when the lane runs. Use a hard dep when the depending lane literally cannot
compile without the other; otherwise use a soft dep.

## Sections the parser ignores

- The opening prose / Goal / Acceptance criteria block before the first
  \`## Lane\` heading.
- \`## Lane decomposition\` (a meta-heading; not a lane).
- Any H2 after the last lane (e.g. \`## Merge / spawn order\`,
  \`## Collision risk register\`, \`## Future Lane\`).

## Authoring tips

- One concern per lane. If a lane owns paths in 3 unrelated subtrees, split it.
- The Agent brief is what your agent sees - write it to be self-contained.
- Reference the spec file from the brief if you want the agent to read more
  context (it can; the worktree includes the docs/ directory).
- A lane may produce an empty diff (no work needed). That's a valid run.
` as const;
