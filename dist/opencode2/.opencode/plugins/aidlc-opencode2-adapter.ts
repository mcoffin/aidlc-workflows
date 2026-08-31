// aidlc-opencode2-adapter.ts — the OpenCode V2 hook shim (AUTHORED shell
// file; the aidlc-*.ts hook bodies in <project>/.aidlc/hooks/ are PACKAGED
// core, byte-shared with the Claude Code harness).
//
// This is a DEPENDENCY-FREE V2 Promise plugin: default-exported
// {id, setup(ctx)}, zero npm imports (spike-proven: a local plugin cannot
// resolve bare npm imports, and none are needed — a rejected
// execute.before callback surfaces as a clean model-visible Tool.Error and
// the session continues). setup() registers hooks imperatively via
// ctx.session.hook / ctx.tool.hook and pumps ctx.event.subscribe(); the
// registrations are plugin-scope-owned, so the returned cleanup only aborts
// the event stream and clears adapter-owned in-memory state.
//
// It maps OpenCode V2's hook surface onto the core hook bodies, each run as a
// bun subprocess fed the ClaudeCodeHookInput JSON shape the core hooks parse
// (verified against the opencode2 beta, commit 4ef848ed48):
//
//   V2 moment                             → core hook (Claude event it mirrors)
//   ----------------------------------------------------------------------------
//   session.hook("prompt") (1st/session)   → aidlc-session-start.ts  (SessionStart)
//   session.hook("prompt") (human turn)    → aidlc-record-human-turn.ts  (UserPromptSubmit)
//   session.hook("context")                → ACTIVE MEMORY (V2-native, per dispatch)
//   tool.execute.before subagent           → aidlc-deliver-stage-rules.ts rewrite + plan-approval guard (PreToolUse)
//   tool.execute.before shell              → entrypoint boundary + state-transition guard (PreToolUse)
//   tool.execute.before shell|write|edit|patch → aidlc-review-freeze.ts + plan-approval guard (PreToolUse)
//   tool.execute.before read|glob|grep|…   → aidlc-reviewer-scope.ts (PreToolUse; event.agent is the identity)
//   tool.execute.after write|edit|patch    → aidlc-write-audit-log.ts + aidlc-run-sensors.ts (PostToolUse Write|Edit)
//   tool.execute.after shell               → aidlc-rebuild-stage-graph.ts (PostToolUse Bash)
//   tool.execute.after subagent            → aidlc-log-subagent.ts    (SubagentStop)
//   event session.execution.succeeded      → aidlc-continue-workflow.ts (Stop)
//   event session.compaction.started      → aidlc-validate-state.ts  (PreCompact, ADVISORY)
//
// Tool IDs on this beta build (packages/core/src/tool/plugin/*.ts, all
// direct/codemode:false): shell (NOT bash), read, write, edit, patch (NOT
// apply_patch), subagent (NOT task), question, glob, grep, webfetch,
// websearch, skill. There is NO todowrite tool, so V1's
// todowrite→aidlc-sync-workflow-state mapping has no trigger here (documented
// degradation: state sync is conductor-owned anyway).
//
// Stop enforcement: V2's durable session.execution.succeeded event is
// REACTIVE (no blocking continue-workflow channel on any harness), so when
// the core continue-workflow hook answers {"decision":"block","reason":…}
// this plugin re-engages the loop by injecting the reason as a new session
// prompt via ctx.session.prompt({delivery: "steer"}). The injected prompt
// carries the NUDGE sentinel in BOTH text and metadata so the prompt-hook arm
// never mints HUMAN presence for it (a synthetic nudge is not a human turn);
// loop-guarding stays with the core hook's run-mode-aware no-progress
// ceiling — this shim never counts. session.idle and session.status have no
// publisher in this build; they are deliberately not used.
//
// Active memory (the V2 replacement for V1's inert `instructions` glob):
// the context hook re-reads aidlc/active-space before EVERY model dispatch
// (main and child sessions alike) and pushes one source-labelled system
// part per memory file — so a space switch takes effect on the next
// dispatch with no config rewrite. An uninitialized workspace is a no-op;
// a malformed cursor, traversal/symlink escape, invalid UTF-8, unreadable
// memory, or a tree over the size bound FAILS CLOSED with an actionable
// message (the dispatch errors; the model never sees partial or stale
// memory).
//
// Known degradations vs Claude Code (documented in AGENTS.md and the
// harness guide):
//   - session-start's additionalContext has no injection channel; the hook
//     still runs for its side effects (session→intent stamp, state checks).
//   - There is no session-end moment; SESSION_ENDED is not emitted.
//   - Compaction is advisory: session.compaction.started is observational
//     only, there is no blocking PreCompact equivalent on this build.
//   - No todo tool → no aidlc-sync-workflow-state trigger.
//   - Presence minting is skipped for subagent (child) sessions. A parent
//     lookup failure fails closed for that event and is retried later; an
//     uncertain child can never record-human-turn a HUMAN_TURN into the
//     shared ledger.

import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { homedir } from "node:os";

const NUDGE_SENTINEL = "[aidlc-forwarding-nudge]";

// The core hook bodies ship in the ENGINE dir (<project>/.aidlc/hooks/), not
// beside this plugin — .opencode/ carries only natively-consumed surfaces.
// Resolved per-call from the project directory the plugin's location hands us.
const HOOKS_SUBDIR = join(".aidlc", "hooks");
const ACTIVE_SPACE_REL = join("aidlc", "active-space");
const SPACE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// The active-space pointer is machine-local and per-user; spaces may also be
// created before their memory tree is populated, so an absent memory dir is
// a clean no-op, not a failure.
const MEMORY_MAX_BYTES = 256 * 1024;
const MEMORY_LABEL_PREFIX = "<!-- aidlc-memory: ";

// The opencode2 runtime is its own binary, so process.execPath is NOT bun.
// Resolve bun from PATH, then the default install dir; absent → every hook is
// a silent no-op (advisory hooks fail open, mirroring the plugin compose hook).
function bunBin(): string | null {
  const home = join(homedir(), ".bun", "bin", "bun");
  if (existsSync(home)) return home;
  return "bun"; // PATH resolution; spawn error is caught per-call below
}

function runCore(
  hookFile: string,
  input: Record<string, unknown>,
  cwd: string,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const bin = bunBin();
    if (bin === null) return resolve({ stdout: "", stderr: "", code: 0 });
    try {
      const child = spawn(bin, [join(cwd, HOOKS_SUBDIR, hookFile)], {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          AIDLC_PROJECT_DIR: cwd,
          CLAUDE_PROJECT_DIR: cwd,
        },
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
      });
      child.stderr.on("data", (d: Buffer) => {
        err += d.toString();
      });
      child.on("error", () => resolve({ stdout: "", stderr: "", code: 0 })); // fail open
      child.on("close", (code: number | null) =>
        resolve({ stdout: out, stderr: err, code: code ?? 0 })
      );
      child.stdin.write(JSON.stringify(input));
      child.stdin.end();
    } catch {
      resolve({ stdout: "", stderr: "", code: 0 }); // fail open
    }
  });
}

// ---------------------------------------------------------------------------
// The V2 plugin context seam (structural subset of the Promise-dialect
// Context; unit tests fake exactly this shape). Wire shapes verified against
// packages/plugin/src/promise/{plugin,session,tool,event}.ts.
// ---------------------------------------------------------------------------
export type PluginContext = {
  location: { directory: string };
  session: {
    get: (opts: { sessionID: string }) => Promise<{ data?: { parentID?: string } }>;
    prompt: (opts: {
      sessionID: string;
      text: string;
      metadata?: Record<string, unknown>;
      delivery?: "steer" | "queue";
    }) => Promise<unknown>;
    hook: (
      name: "prompt" | "context" | string,
      callback: (event: never) => Promise<void> | void,
    ) => Promise<unknown>;
  };
  tool: {
    hook: (name: "execute.before" | "execute.after" | string, callback: (event: never) => Promise<void> | void) => Promise<unknown>;
  };
  event: {
    subscribe: () => AsyncIterable<{ type: string; data?: Record<string, unknown> }>;
  };
};

/** Unit-test seam. Production uses the build-time list embedded by emit.ts. */
export type AdapterOptions = {
  aidlcEntrypoints?: ReadonlySet<string>;
};

// emit.ts replaces the empty array with every packaged .aidlc/{tools,hooks}/*.ts
// path. The adapter can then reject a newly-authored payload.ts even though the
// host's coarse shell permission rule matches it.
const shippedAidlcEntrypoints: ReadonlySet<string> = new Set<string>(
  /* @aidlc-shipped-entrypoints@ */ [
    "hooks/aidlc-continue-workflow.ts",
    "hooks/aidlc-deliver-stage-rules.ts",
    "hooks/aidlc-fold-usage.ts",
    "hooks/aidlc-log-subagent.ts",
    "hooks/aidlc-plan-approval-guard.ts",
    "hooks/aidlc-rebuild-stage-graph.ts",
    "hooks/aidlc-record-human-turn.ts",
    "hooks/aidlc-review-freeze.ts",
    "hooks/aidlc-reviewer-scope.ts",
    "hooks/aidlc-run-sensors.ts",
    "hooks/aidlc-session-end.ts",
    "hooks/aidlc-session-start.ts",
    "hooks/aidlc-state-transition-guard.ts",
    "hooks/aidlc-statusline.ts",
    "hooks/aidlc-sync-workflow-state.ts",
    "hooks/aidlc-validate-state.ts",
    "hooks/aidlc-write-audit-log.ts",
    "hooks/review-freeze-command.ts",
    "tools/aidlc-artifact-resolution.ts",
    "tools/aidlc-artifact-vocabulary.ts",
    "tools/aidlc-audit.ts",
    "tools/aidlc-bolt.ts",
    "tools/aidlc-directive.ts",
    "tools/aidlc-doctor-bundle.ts",
    "tools/aidlc-documentkb-schema.ts",
    "tools/aidlc-graph.ts",
    "tools/aidlc-includes.ts",
    "tools/aidlc-jump.ts",
    "tools/aidlc-knowledge.ts",
    "tools/aidlc-learnings.ts",
    "tools/aidlc-lib.ts",
    "tools/aidlc-log.ts",
    "tools/aidlc-metrics.ts",
    "tools/aidlc-orchestrate.ts",
    "tools/aidlc-plugin-build.ts",
    "tools/aidlc-plugin-create.ts",
    "tools/aidlc-plugin-emit.ts",
    "tools/aidlc-plugin-test.ts",
    "tools/aidlc-plugin-validate.ts",
    "tools/aidlc-review-brief.ts",
    "tools/aidlc-rule-schema.ts",
    "tools/aidlc-runner-gen.ts",
    "tools/aidlc-runtime-paths.ts",
    "tools/aidlc-runtime.ts",
    "tools/aidlc-sensor-claim-sources.ts",
    "tools/aidlc-sensor-linter.ts",
    "tools/aidlc-sensor-required-sections.ts",
    "tools/aidlc-sensor-schema.ts",
    "tools/aidlc-sensor-traceability.ts",
    "tools/aidlc-sensor-type-check.ts",
    "tools/aidlc-sensor-upstream-coverage.ts",
    "tools/aidlc-sensor.ts",
    "tools/aidlc-stage-schema.ts",
    "tools/aidlc-state.ts",
    "tools/aidlc-steering.ts",
    "tools/aidlc-swarm.ts",
    "tools/aidlc-testing-posture.ts",
    "tools/aidlc-tiers.ts",
    "tools/aidlc-unit.ts",
    "tools/aidlc-usage.ts",
    "tools/aidlc-utility.ts",
    "tools/aidlc-validate.ts",
    "tools/aidlc-validity.ts",
    "tools/aidlc-version.ts",
    "tools/aidlc-workspace-doctor.ts",
    "tools/aidlc-workspace-manifest.ts",
    "tools/aidlc-workspace-sync.ts",
    "tools/aidlc-worktree.ts",
    "tools/aidlc.ts"
  ],
);

const AIDLC_BUN_PREFIX = /^bun[ \t]+\.aidlc\/(?:tools|hooks)\//;
const AIDLC_ENTRYPOINT = /^\.aidlc\/(tools|hooks)\/([A-Za-z0-9][A-Za-z0-9._-]*\.ts)$/;

/** Parse one expansion-free shell command into argv, or reject shell syntax. */
export function directShellWords(command: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let wordStarted = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === "\\" && i + 1 < command.length) {
        const next = command[++i];
        if (next === "\n" || next === "\r") return null;
        word += next;
        continue;
      }
      if (ch === "`" || ch === "$" || ch === "\n" || ch === "\r") return null;
      word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      wordStarted = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (wordStarted) {
        words.push(word);
        word = "";
        wordStarted = false;
      }
      continue;
    }
    if (
      ch === "\n" ||
      ch === "\r" ||
      ch === "\\" ||
      ch === "`" ||
      ch === "$" ||
      ch === "#" ||
      ch === ";" ||
      ch === "|" ||
      ch === "&" ||
      ch === "(" ||
      ch === ")" ||
      ch === "<" ||
      ch === ">"
    ) {
      return null;
    }
    word += ch;
    wordStarted = true;
  }
  if (quote !== null) return null;
  if (wordStarted) words.push(word);
  return words;
}

/** Return a denial reason only when the static AIDLC allow-prefix would match. */
export function aidlcShellBoundaryViolation(
  command: string,
  allowedEntrypoints: ReadonlySet<string> = shippedAidlcEntrypoints,
): string | null {
  if (!AIDLC_BUN_PREFIX.test(command)) return null;
  const words = directShellWords(command);
  const target = words?.[1]?.match(AIDLC_ENTRYPOINT);
  if (
    words?.[0] === "bun" &&
    target &&
    allowedEntrypoints.has(`${target[1]}/${target[2]}`)
  ) {
    return null;
  }
  return (
    "AIDLC shell permission allows one direct invocation of a shipped tool or hook only. " +
    "Use an unchanged .aidlc entrypoint without chaining, redirection, expansion, or command substitution."
  );
}

/** Extract every source and destination path touched by a patch call. */
export function applyPatchPaths(args: Record<string, unknown>): string[] {
  const patch = (args.patchText as string) ?? "";
  const paths: string[] = [];
  for (const match of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) {
    paths.push(match[1].trim());
  }
  return Array.from(new Set(paths.filter((p) => p.length > 0)));
}

type ReviewerCall = {
  toolName: "Read" | "Edit" | "Write" | "LS" | "Glob" | "Grep" | "Bash";
  toolInput: Record<string, unknown>;
};

// V2 tool ids → the Claude-shaped tool names the shared reviewer-scope hook
// parses. V2's `read` covers both file reads and directory listings (there is
// no `list` tool), so a directory read maps to LS. `patch` carries the same
// *** Add/Update/Delete File headers as V1's apply_patch.
function reviewerCalls(
  tool: string,
  args: Record<string, unknown>,
  directory: string,
): ReviewerCall[] {
  const pathField = (args.path as string) ?? "";
  if (tool === "shell") {
    return [{ toolName: "Bash", toolInput: { command: (args.command as string) ?? "" } }];
  }
  if (tool === "read") {
    const absolute = isAbsolute(pathField) ? pathField : join(directory, pathField);
    let isDir = false;
    try {
      isDir = existsSync(absolute) && lstatSync(absolute).isDirectory();
    } catch {
      isDir = false;
    }
    return isDir
      ? [{ toolName: "LS", toolInput: { path: pathField } }]
      : [{ toolName: "Read", toolInput: { file_path: pathField } }];
  }
  if (tool === "write") {
    return [{ toolName: "Write", toolInput: { file_path: pathField } }];
  }
  if (tool === "edit") {
    return [{ toolName: "Edit", toolInput: { file_path: pathField } }];
  }
  if (tool === "glob") {
    return [{
      toolName: "Glob",
      toolInput: {
        pattern: (args.pattern as string) ?? "",
        path: pathField,
      },
    }];
  }
  if (tool === "grep") {
    return [{
      toolName: "Grep",
      toolInput: {
        pattern: (args.pattern as string) ?? "",
        path: pathField,
        glob: (args.include as string) ?? "",
      },
    }];
  }
  if (tool === "patch") {
    return applyPatchPaths(args).map((filePath) => ({
      toolName: "Write" as const,
      toolInput: { file_path: filePath },
    }));
  }
  return [];
}

function sessionStartHandled(stdout: string): boolean {
  try {
    const parsed = JSON.parse(stdout) as { additionalContext?: unknown };
    return typeof parsed.additionalContext === "string";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Active memory: the V2 replacement for V1's `instructions` glob.
// ---------------------------------------------------------------------------

function memoryFailure(reason: string): never {
  throw new Error(
    `AIDLC active memory could not be loaded (${reason}). ` +
      "Fix the workspace memory tree (aidlc/spaces/<active-space>/memory/) " +
      "or the aidlc/active-space cursor, then retry the prompt.",
  );
}

/** Deterministic, symlink-safe walk of one memory tree (relative paths). */
function walkMemoryFiles(root: string, rel: string, out: string[]): void {
  let entries: ReturnType<typeof readdirSync>;
  try {
    entries = readdirSync(join(root, rel), { withFileTypes: true });
  } catch (error) {
    memoryFailure(
      `unreadable directory aidlc/spaces/.../memory/${rel}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const entryRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
    const full = join(root, entryRel);
    let st;
    try {
      st = lstatSync(full);
    } catch {
      memoryFailure(`cannot stat memory entry ${entryRel}`);
    }
    if (st.isSymbolicLink()) {
      memoryFailure(
        `symlink at aidlc/spaces/.../memory/${entryRel} — memory must be real files inside the workspace`,
      );
    }
    if (st.isDirectory()) walkMemoryFiles(root, entryRel, out);
    else if (st.isFile() && entry.name.endsWith(".md")) out.push(entryRel);
  }
}

/**
 * Load the active space's memory tree as source-labelled system parts.
 *
 * - Workspace not initialized for AI-DLC (no aidlc/active-space) → [].
 * - Space selected but its memory tree absent → [] (freshly created space).
 * - Malformed cursor, unreadable tree, symlink, invalid UTF-8, or a tree
 *   over MEMORY_MAX_BYTES → throws an actionable error (fail closed: the
 *   dispatch must not proceed on partial or stale memory).
 * - A path outside the workspace cannot occur (the walk never follows
 *   symlinks and only descends real directories under the memory root).
 */
export function loadActiveMemoryParts(
  projectDir: string,
): Array<{ type: "text"; text: string }> {
  const cursorPath = join(projectDir, ACTIVE_SPACE_REL);
  if (!existsSync(cursorPath)) return [];
  let rawCursor: string;
  try {
    rawCursor = readFileSync(cursorPath, "utf-8");
  } catch {
    return []; // unreadable cursor == uninitialized; never block startup
  }
  const space = rawCursor.trim();
  if (!SPACE_ID.test(space)) {
    memoryFailure(`invalid aidlc/active-space cursor: ${JSON.stringify(rawCursor.trim())}`);
  }
  const memoryRoot = join(projectDir, "aidlc", "spaces", space, "memory");
  if (!existsSync(memoryRoot)) return [];
  const relFiles: string[] = [];
  walkMemoryFiles(memoryRoot, "", relFiles);
  relFiles.sort();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: Array<{ type: "text"; text: string }> = [];
  let total = 0;
  for (const rel of relFiles) {
    const fullPath = join(memoryRoot, rel);
    let bytes: Buffer;
    try {
      bytes = readFileSync(fullPath);
    } catch (error) {
      memoryFailure(
        `unreadable memory file aidlc/spaces/${space}/memory/${rel}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      memoryFailure(`memory file aidlc/spaces/${space}/memory/${rel} is not valid UTF-8`);
    }
    total += bytes.length;
    if (total > MEMORY_MAX_BYTES) {
      memoryFailure(
        `memory tree exceeds ${MEMORY_MAX_BYTES} bytes — trim aidlc/spaces/${space}/memory/ (org.md, team.md, project.md, phases/)`,
      );
    }
    parts.push({
      type: "text",
      text: `${MEMORY_LABEL_PREFIX}aidlc/spaces/${space}/memory/${rel} -->\n${text}`,
    });
  }
  return parts;
}

/** The post-tool result union → the text payload the core hooks expect. */
export function afterResultText(
  event:
    | { status: "completed"; result?: { content?: unknown; output?: unknown } }
    | { status: "error"; error?: { message?: string } },
): string {
  if (event.status === "error") return event.error?.message ?? "";
  const content = event.result?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n");
  }
  const output = event.result?.output;
  if (typeof output === "string") return output;
  return "";
}

// ---------------------------------------------------------------------------
// The adapter.
// ---------------------------------------------------------------------------
export async function createAdapter(
  ctx: PluginContext,
  options: AdapterOptions = {},
): Promise<() => Promise<void>> {
  const directory = ctx.location.directory;
  const aidlcEntrypoints = options.aidlcEntrypoints ?? shippedAidlcEntrypoints;

  // Sessions whose session-start hook reached an active workflow.
  const started = new Set<string>();
  // Main sessions that delivered a real human turn. Stop enforcement keys on
  // this lighter latch because workflow state can be created during turn one.
  const sawHumanTurn = new Set<string>();
  // Sessions confirmed as main (no parentID) — presence + continue-workflow
  // enforcement apply only to these; child (subagent-tool) sessions are
  // workers, not humans.
  const mainSession = new Map<string, boolean>();
  const succeededInFlight = new Set<string>();

  async function isMainSession(sessionID: string): Promise<boolean> {
    const cached = mainSession.get(sessionID);
    if (cached !== undefined) return cached;
    try {
      const s = await ctx.session.get({ sessionID });
      const main = !s.data?.parentID;
      mainSession.set(sessionID, main);
      return main;
    } catch {
      // An uncertain child must never record-human-turn human presence. Do not
      // cache the transient failure; a later event gets a fresh lookup.
      return false;
    }
  }

  // --- session.hook("prompt"): session-start + human-turn recording --------
  await ctx.session.hook("prompt", async (event: {
    sessionID: string;
    prompt: { text?: string } | undefined;
    metadata?: Record<string, unknown>;
  }) => {
    const text = event.prompt?.text ?? "";
    // Never treat this plugin's own continue-workflow nudge injection as a
    // human turn: the sentinel rides BOTH the prompt text and the metadata.
    if (event.metadata?.aidlcForwardNudge === true) return;
    if (text.startsWith(NUDGE_SENTINEL)) return;
    if (!(await isMainSession(event.sessionID))) return;
    sawHumanTurn.add(event.sessionID);
    if (!started.has(event.sessionID)) {
      const result = await runCore(
        "aidlc-session-start.ts",
        {
          hook_event_name: "SessionStart",
          source: "startup",
          session_id: event.sessionID,
        },
        directory,
      );
      // A fresh project has no state yet, so the core hook emits no context.
      // Retry on later human turns until an active workflow is available.
      if (sessionStartHandled(result.stdout)) started.add(event.sessionID);
    }
    await runCore(
      "aidlc-record-human-turn.ts",
      {
        hook_event_name: "UserPromptSubmit",
        session_id: event.sessionID,
        prompt: text,
      },
      directory,
    );
  });

  // --- session.hook("context"): active memory into every model dispatch -----
  // Async so a fail-closed loadActiveMemoryParts throw surfaces as a rejected
  // callback (the same defect channel a rejected execute.before denial uses)
  // instead of a synchronous escape through the host's registration seam.
  await ctx.session.hook("context", async (event: {
    system?: Array<{ type: string; text?: string }>;
  }) => {
    if (!Array.isArray(event.system)) return;
    // Fresh-draft guard: if a prior part of THIS draft already carries the
    // memory (a reused system draft across dispatches), never duplicate it.
    if (
      event.system.some(
        (part) => part?.type === "text" && part.text?.startsWith(MEMORY_LABEL_PREFIX),
      )
    ) {
      return;
    }
    for (const part of loadActiveMemoryParts(directory)) {
      event.system.push(part);
    }
  });

  // --- tool.hook("execute.before"): guards + rewrite ------------------------
  await ctx.tool.hook("execute.before", async (event: {
    tool: string;
    sessionID: string;
    agent: string;
    id: string;
    input: Record<string, unknown>;
  }) => {
    const args = (event.input ?? {}) as Record<string, unknown>;

    if (event.tool === "subagent") {
      const dispatch = await runCore(
        "aidlc-deliver-stage-rules.ts",
        {
          hook_event_name: "PreToolUse",
          session_id: event.sessionID,
          // Normalized to the Claude Task shape the shared hook parses
          // (subagent_type; V2's `background` flag maps to run_in_background
          // so the advisory in-flight record works). The returned
          // updatedInput is applied back onto ONLY the V2-native keys.
          tool_name: "Task",
          tool_input: {
            subagent_type: (args.agent as string) ?? "",
            description: (args.description as string) ?? "",
            prompt: (args.prompt as string) ?? "",
            ...(args.background === true ? { run_in_background: true } : {}),
          },
          cwd: directory,
        },
        directory,
      );
      if (dispatch.code === 2) {
        throw new Error(
          dispatch.stderr.trim() ||
            "required active-stage rules could not be loaded for subagent dispatch",
        );
      }
      if (dispatch.stdout.trim()) {
        let parsed: {
          hookSpecificOutput?: { updatedInput?: Record<string, unknown> };
        };
        try {
          parsed = JSON.parse(dispatch.stdout);
        } catch {
          throw new Error(
            "AIDLC deliver-stage-rules hook returned invalid rewrite output",
          );
        }
        const updated = parsed.hookSpecificOutput?.updatedInput;
        if (updated) {
          const V2_KEYS = new Set(["agent", "description", "prompt", "model", "sessionID", "background"]);
          for (const [key, value] of Object.entries(updated)) {
            if (V2_KEYS.has(key)) event.input[key] = value;
          }
        }
      }
    }

    const persona =
      typeof event.agent === "string" && /^aidlc-[a-z0-9][a-z0-9-]*-agent$/.test(event.agent)
        ? event.agent
        : null;

    if (event.tool === "shell") {
      const command = (args.command as string) ?? "";
      const violation = aidlcShellBoundaryViolation(command, aidlcEntrypoints);
      if (violation) throw new Error(violation);
      // State-transition guard, parallel to the Claude/Kiro/Codex PreToolUse
      // wiring. The state CLI's ownership check remains the hard floor; this
      // gives the conductor the same immediate redirect the other harnesses
      // get instead of a late CLI error.
      const guard = await runCore(
        "aidlc-state-transition-guard.ts",
        {
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: { command },
          cwd: directory,
          ...(persona ? { agent_type: persona } : {}),
        },
        directory,
      );
      if (guard.code === 2) {
        throw new Error(
          guard.stderr.trim() ||
            "stage status is changed by the workflow tools, not by hand: use aidlc-orchestrate.ts report instead of calling aidlc-state.ts directly",
        );
      }
    }

    // Review-freeze (§12a terminal-receipt write-freeze) and the plan-approval
    // guard share the same normalized write-tool calls; both run for EVERY
    // agent - unlike reviewer-scope there is no identity gate, because any
    // produces[] write voids a fresh READY receipt regardless of who makes it.
    // The core hooks self-filter to write tools and fail open.
    if (
      event.tool === "shell" ||
      event.tool === "write" ||
      event.tool === "edit" ||
      event.tool === "patch"
    ) {
      const writeCalls =
        event.tool === "shell"
          ? [{ toolName: "Bash" as const, toolInput: { command: (args.command as string) ?? "" } }]
          : (event.tool === "patch"
              ? applyPatchPaths(args)
              : [(args.path as string) ?? ""].filter((p) => p.length > 0))
              .map((filePath) => ({
                toolName: event.tool === "edit" ? ("Edit" as const) : ("Write" as const),
                toolInput: { file_path: filePath },
              }));
      for (const call of writeCalls) {
        const freeze = await runCore(
          "aidlc-review-freeze.ts",
          {
            hook_event_name: "PreToolUse",
            tool_name: call.toolName,
            tool_input: call.toolInput,
            cwd: directory,
          },
          directory,
        );
        if (freeze.code === 2) {
          throw new Error(
            freeze.stderr.trim() ||
              "review-freeze: this write would invalidate a fresh READY review receipt",
          );
        }
        const plan = await runCore(
          "aidlc-plan-approval-guard.ts",
          {
            hook_event_name: "PreToolUse",
            tool_name: call.toolName,
            tool_input: call.toolInput,
            cwd: directory,
          },
          directory,
        );
        if (plan.code === 2) {
          throw new Error(
            plan.stderr.trim() ||
              "code-generation requires an approved plan before workspace mutation",
          );
        }
      }
    }

    if (event.tool === "subagent") {
      const target = (args.agent as string) ?? "";
      if (target === "aidlc-developer-agent") {
        const guard = await runCore(
          "aidlc-plan-approval-guard.ts",
          {
            hook_event_name: "PreToolUse",
            tool_name: "Task",
            tool_input: {
              subagent_type: target,
              prompt: [(args.prompt as string) ?? "", (args.description as string) ?? ""]
                .filter((t) => t.length > 0)
                .join("\n"),
            },
            cwd: directory,
          },
          directory,
        );
        if (guard.code === 2) {
          throw new Error(
            guard.stderr.trim() ||
              "code-generation requires an approved plan before dispatching the developer agent",
          );
        }
      }
    }

    const calls = reviewerCalls(event.tool, args, directory);
    if (calls.length === 0) return;

    // V2's execute.before carries `agent` directly — reviewer identity needs
    // no session correlation. A persona identity scopes the read; a main
    // non-persona session is the conductor (unscoped); an uncertain/child
    // non-persona session is treated as scoped registration so it can never
    // read out of scope while a dispatch record exists.
    const identity = persona
      ? { agent_type: persona }
      : (await isMainSession(event.sessionID))
        ? null
        : { scoped_registration: true };
    if (identity === null) return;

    for (const call of calls) {
      const result = await runCore(
        "aidlc-reviewer-scope.ts",
        {
          hook_event_name: "PreToolUse",
          tool_name: call.toolName,
          tool_input: call.toolInput,
          cwd: directory,
          ...identity,
        },
        directory,
      );
      if (result.code === 2) {
        throw new Error(result.stderr.trim() || "reviewer read-scope refused this tool call");
      }
    }
  });

  // --- tool.hook("execute.after"): audit, sensors, graph, completion -------
  await ctx.tool.hook("execute.after", async (event: {
    tool: string;
    sessionID: string;
    agent: string;
    id: string;
    input: Record<string, unknown>;
  } & (
    | { status: "completed"; result?: { content?: unknown; output?: unknown } }
    | { status: "error"; error?: { message?: string } }
  )) => {
    const { tool, input: args } = event;
    if (tool === "write" || tool === "edit" || tool === "patch") {
      if (event.status !== "completed") return;
      const paths =
        tool === "patch"
          ? applyPatchPaths(args)
          : [((args.path as string) ?? "")].filter((p) => p.length > 0);
      for (const filePath of paths) {
        const absolutePath = isAbsolute(filePath) ? filePath : join(directory, filePath);
        const payload = {
          hook_event_name: "PostToolUse",
          tool_name: "Write",
          tool_input: { file_path: absolutePath },
        };
        // audit THEN sensors, mirroring the Claude settings.json order.
        await runCore("aidlc-write-audit-log.ts", payload, directory);
        await runCore("aidlc-run-sensors.ts", payload, directory);
      }
      return;
    }
    if (tool === "shell") {
      const payload = {
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_input: { command: (args.command as string) ?? "" },
        session_id: event.sessionID,
        tool_response: afterResultText(event),
      };
      await runCore("aidlc-rebuild-stage-graph.ts", payload, directory);
      return;
    }
    if (tool === "subagent") {
      if (event.status !== "completed") return;
      await runCore(
        "aidlc-log-subagent.ts",
        {
          hook_event_name: "SubagentStop",
          session_id: event.sessionID,
          agent_type: (args.agent as string) ?? "unknown",
          agent_id: event.id,
        },
        directory,
      );
    }
  });

  // --- events: forwarding-loop enforcement + advisory compaction ------------
  async function onExecutionSucceeded(sessionID: string): Promise<void> {
    // A workflow can be created during the first turn, after session-start saw
    // no state. Let the core Stop hook's own state-file guard decide.
    if (!sessionID || !sawHumanTurn.has(sessionID)) return;
    if (!(await isMainSession(sessionID))) return;
    if (succeededInFlight.has(sessionID)) return;
    succeededInFlight.add(sessionID);
    // V2 provides no stop_hook_active flag and no transcript, so the core
    // hook's run-mode-aware no-progress ceiling is the loop guard here (same
    // degradation profile as the V1 opencode harness). The absent transcript
    // no longer makes the conversational carve-out inert: the core hook falls
    // back to the `.aidlc-human-turn` / `.aidlc-engine-touch` mtime
    // comparison, and the prompt arm's aidlc-record-human-turn.ts forward
    // writes the former.
    let nudgeReason: string | null = null;
    try {
      const res = await runCore(
        "aidlc-continue-workflow.ts",
        {
          hook_event_name: "Stop",
          stop_hook_active: false,
          session_id: sessionID,
        },
        directory,
      );
      try {
        const parsed = JSON.parse(res.stdout) as { decision?: string; reason?: string };
        if (parsed.decision === "block" && parsed.reason) {
          nudgeReason = parsed.reason;
        }
      } catch {
        /* no/unparseable output → allow the continue-workflow (advisory) */
      }
    } finally {
      succeededInFlight.delete(sessionID);
    }
    // Release serialization before the prompt: OpenCode may synchronously
    // deliver the continuation's next succeeded event while this promise is
    // pending. The sentinel rides BOTH the text and the metadata so the
    // prompt hook can never mistake the nudge for a human turn.
    if (nudgeReason) {
      await ctx.session.prompt({
        sessionID,
        text: `${NUDGE_SENTINEL} ${nudgeReason}`,
        metadata: { aidlcForwardNudge: true },
        delivery: "steer",
      });
    }
  }

  const iterator = ctx.event.subscribe()[Symbol.asyncIterator]();
  let disposed = false;
  const pump = (async () => {
    try {
      while (!disposed) {
        const next = await iterator.next();
        if (next.done) break;
        const ev = next.value;
        if (ev.type === "session.execution.succeeded") {
          await onExecutionSucceeded(String((ev.data?.sessionID as string) ?? ""));
        } else if (ev.type === "session.compaction.started") {
          // ADVISORY ONLY: this beta build has no blocking PreCompact
          // equivalent, so validation runs for its findings, not as a gate.
          await runCore(
            "aidlc-validate-state.ts",
            {
              hook_event_name: "PreCompact",
              session_id: (ev.data?.sessionID as string) ?? "",
            },
            directory,
          );
        }
      }
    } catch {
      // A torn-down stream surfaces as a rejection here; the adapter is
      // being unloaded (cleanup ran) or the bus died — either way, pumping
      // ends silently and no enforcement is owed.
    }
  })();

  // Cleanup: abort the event stream and clear adapter-owned resources. The
  // hook registrations are plugin-scope-owned and disposed by the host.
  return async () => {
    disposed = true;
    started.clear();
    sawHumanTurn.clear();
    mainSession.clear();
    succeededInFlight.clear();
    try {
      await iterator.return?.();
    } catch {
      /* a torn-down stream rejects return; disposal already happened */
    }
    await pump;
  };
}

export default {
  id: "aidlc-opencode2-adapter",
  async setup(ctx: PluginContext) {
    return createAdapter(ctx);
  },
};
