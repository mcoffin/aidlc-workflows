# AI-DLC on opencode2 (OpenCode V2 beta)

`dist/opencode2/` is one of the framework's harness distributions, for the
**OpenCode V2 beta** (`opencode2` — a SEPARATE binary from the stable
`opencode` V1 CLI; the two can coexist as binaries, but their project installs
cannot be overlaid because both own `.aidlc/`, `.opencode/`, `opencode.json`,
and `AGENTS.md`). One deterministic core, many harnesses: the engine, state
machine, audit log, graph, swarm referee, and learnings gate are
byte-identical across every distribution — only the shell differs. The tree
is **generated** from `core/` + `harness/opencode2/` by
`bun scripts/package.ts opencode2`; never hand-edit it (the drift guard
fails CI).

This distribution emits **native V2 syntax** (the V2 plugin API, agent
frontmatter, command files, and ordered permission rules) rather than relying
on V1 compatibility normalization.

**Beta status.** Verified live against the opencode2 beta build
`v0.0.0-mcoffin.local-202608292133` (commit `4ef848ed48`): plugin loading,
the session `prompt`/`context` hooks, `tool.execute.before`/`after` with
clean model-visible denials, the durable `session.execution.succeeded`
event, a native persona dispatch through the `subagent` tool, active-memory
injection with per-dispatch space switching, and the `/aidlc` status journey.
The V2 beta API may keep changing — after upgrading the binary, run
`/aidlc --doctor`.

## Layout: two dot-dirs, on purpose

Same split-engine rationale as the V1 opencode distribution: the host never
mistakes CLI-style engine scripts for custom tool definitions.

- **`.aidlc/`** — the AIDLC engine tree (tools, hooks, skills, agents,
  knowledge, scopes, sensors, aidlc-common). The shipped `opencode.json`
  registers `skills: [".aidlc/skills"]` (the V2-native skills array) so the
  orchestrator skill and every generated runner are discovered there.
- **`.opencode/`** — only natively-consumed surfaces: the 14 persona
  subagents (`agents/*.md`, V2-native frontmatter), the `/aidlc` command
  (`commands/aidlc.md`), and the hook-adapter plugin
  (`plugins/aidlc-opencode2-adapter.ts`, a dependency-free V2 local plugin
  auto-discovered from `.opencode/plugins/`).

## Prerequisites

- **opencode2 (the V2 beta binary)** — the plugin hook surface this install
  relies on (the session `prompt` and `context` hooks,
  `tool.execute.before`/`tool.execute.after`, the durable
  `session.execution.succeeded` event, and advisory
  `session.compaction.started`). Check with `opencode2 --version`. The
  V2 config dir is `~/.config/opencode2` (NOT the V1 `~/.config/opencode`).
- **bun** — same requirement as every harness; every tool and hook runs via
  bun. The adapter plugin resolves bun from `PATH`, then `~/.bun/bin/bun`.
- **A model provider** — the shipped project `opencode.json` pins no session
  model; your global opencode2 config supplies it. Tiered personas pin
  `amazon-bedrock/global.anthropic.claude-sonnet-4-6` — override per agent in
  the project `opencode.json` if your provider differs.

## Install

The copies below come from a clone of the
[aidlc-workflows](https://github.com/awslabs/aidlc-workflows) repository on the
`v2` branch:

```bash
git clone https://github.com/awslabs/aidlc-workflows.git
cd aidlc-workflows
git checkout v2
```

1. Copy the distribution into your project:

   ```bash
   cp -r dist/opencode2/.aidlc/    your-project/.aidlc/
   cp -r dist/opencode2/.opencode/ your-project/.opencode/
   cp -r dist/opencode2/aidlc/     your-project/aidlc/      # the workspace shell — a sibling of .aidlc/, not inside it
   cp dist/opencode2/opencode.json your-project/opencode.json  # or merge into yours
   cp dist/opencode2/AGENTS.md     your-project/AGENTS.md      # or merge into yours
   ```

   `opencode.json` carries two load-bearing blocks: the V2-native `skills`
   array (skill discovery from `.aidlc/skills`) and the ordered
   `permissions` rules (last match wins: broad asks precede the narrow
   allows for single `bun .aidlc/tools/*` / `bun .aidlc/hooks/*`
   invocations; edits under `.aidlc/tools/` and `.aidlc/hooks/` prompt; the
   shipped `aidlc` skills activate without a prompt). There is deliberately
   **no `instructions` key**: V2 accepts it but never resolves it into model
   context — active memory is the adapter's context hook (below). If you merge
   into an existing `opencode.json` or `opencode.jsonc`, keep all of that. The
   adapter additionally enforces the shell boundary: the target must be an
   entrypoint embedded from the packaged tree, invoked as one direct command
   with no chaining, redirection, expansion, or command substitution. A config
   glob alone cannot prove any of that.

2. Apply the `.gitignore` entries from the shipped `AGENTS.md` § "Git
   Integration" before starting a workflow (per-clone audit shards are
   committed deliberately; cursors and machine-local runtime stay ignored).

3. Start opencode2 in the project and run `/aidlc --doctor`, then `/aidlc`
   followed by what you want to build.

Because the V2 plugin has no channel for the session-start hook's injected
context, the `/aidlc` skill performs one read-only status probe on a bare
invocation. An existing workflow gets the standard Resume / Redo / Jump /
Start Fresh menu; `/aidlc --resume` skips both the probe and menu and
continues directly.

## Active memory: the adapter's context hook

The V1 harness reached the method tree through the `instructions` glob in
`opencode.json`. V2 accepts that key but never resolves it into model
context, so this install does NOT ship it. Instead the adapter registers a
session **`context` hook** that, before every model dispatch (main session
and every subagent alike):

1. reads the `aidlc/active-space` cursor,
2. validates the space id, and
3. loads `aidlc/spaces/<space>/memory/**/*.md` in deterministic order,
   pushing one source-labelled system part per file.

A workspace not initialized for AI-DLC is a no-op. A malformed cursor, an
unreadable tree, a symlink, invalid UTF-8, or a tree over the size bound
fails closed with an actionable message — the dispatch errors instead of
proceeding on partial or stale memory. `/aidlc space <name>` takes effect on
the very next dispatch, with no config rewrite and nothing to repoint:
live-proven (a space switch changed the next dispatch's memory).

## What's different on this harness

- **Questions render as numbered prose options** — the questions FILE with
  `[Answer]:` tags remains the source of truth. OpenCode V2 ships a
  structured `question` tool, but this install does not use it:
  non-interactive `opencode2 run` sessions cancel the tool's form (the model
  receives "The user dismissed this question"), and the file is authoritative
  on every harness anyway.
- **Hooks ride the adapter plugin** (`.opencode/plugins/
  aidlc-opencode2-adapter.ts`, a dependency-free V2 Promise plugin — V2
  local plugins cannot resolve bare npm imports, and none are needed: a
  rejected `execute.before` callback surfaces as a clean model-visible
  `Tool.Error` and the session continues, live-proven). It maps V2's hook
  moments onto the core hook bodies in `.aidlc/hooks/` (run as bun
  subprocesses): reviewer read-scope (from the hook's own `agent` field — no
  session correlation), the AIDLC shell boundary, the state-transition guard,
  review-freeze and plan-approval guards before tool execution; audit +
  sensors on write/edit/patch; rebuild-stage-graph on shell; subagent
  completion logging; presence minting on each human turn; advisory state
  validation on `session.compaction.started`.
- **Forwarding-loop enforcement is advisory and rides
  `session.execution.succeeded`** — the beta's durable per-session
  completion event (the deprecated `session.idle` and `session.status`
  events have no publisher in this build; they are deliberately not used).
  When the core stop hook answers `block`, the plugin re-engages the loop by
  injecting a nudge prompt via `session.prompt` with `delivery: steer`,
  marked with a sentinel in BOTH text and metadata so it never mints human
  presence. A chatting or pausing human is released by the hook's interactive
  cap.
- **Personas are native subagents** with V2-native frontmatter: the joined
  `model: provider/model#variant` form, `mode: subagent`, `steps:` for
  reviewer turn caps, and the ordered `permissions:` ruleset denying nested
  `subagent` calls (V2 has no `permission: task: deny` map). Plugin
  composition emits the same `.opencode/agents/` twin for plugin personas.
- **No todo tool on this beta build** — so the V1 todowrite-based
  state-sync trigger does not exist. State sync is conductor-owned
  throughout (the engine's `report` step dispatches every transition).
- **Compaction validation is advisory** — `session.compaction.started` is
  observational only; there is no blocking PreCompact equivalent on this
  build, so validation runs for its findings, never as a gate.
- **Construction swarm runs as subagent-tool fan-out only**
  (`AIDLC_USE_SWARM=1` is a loud no-op).
- **No session-end moment** — `SESSION_ENDED` audit events are not emitted.
- **No statusline / welcome message** — use `/aidlc --status` and the
  progress lines at gates.
- **MCP servers**: none ship; configure your own under `mcp` in
  `opencode.json` if needed.

## Headless runs

`opencode2 run` on this beta has **no `--command` flag** (unlike V1's
`opencode run --command aidlc`), and a bare `/aidlc --status` prompt is not
routed to the command headlessly — the model tries to shell it. For
non-interactive journeys, engage the skill explicitly, e.g.:

```bash
opencode2 run -m anthropic/claude-haiku-4-5 \
  "Use the skill tool to load the skill named aidlc, then follow it: run the status utility and report what it says."
```

## Plugins

AIDLC plugins project into OpenCode V2 as **real loadable V2 local plugin
packages** (not the V1 hooks.json fiction): `dist/plugins/<name>/opencode2/`
carries an `index.ts` entrypoint (a dependency-free V2 Promise plugin)
alongside the AIDLC content. Install by copying the directory into
`.opencode/plugins/<name>/`; its `setup()` runs the idempotent compose hook
against the project on host startup and AWAITS it (copying stages/scopes/
agents/knowledge/sensors, merging contributions, recompiling the graph —
short-circuiting when nothing changed, and re-running byte-identically), so
no session is dispatched against a partially composed tree.

```bash
cp -r dist/plugins/<name>/opencode2/. your-project/.opencode/plugins/aidlc-<name>/
```

## Verifying an install

```bash
bun .aidlc/tools/aidlc-utility.ts doctor   # all checks pass on a fresh copy
opencode2 plugin list                        # shows aidlc-opencode2-adapter (active) after the location's first load
```

The doctor's opencode2-specific checks: the adapter plugin present at
`.opencode/plugins/`, a project-root `opencode.json` or `opencode.jsonc`
present, and `.opencode/commands/aidlc.md` present.
