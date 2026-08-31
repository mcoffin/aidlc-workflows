// t243-opencode2-adapter: execute the authored V2 plugin factory against
// synthetic OpenCode V2 lifecycle calls and real or purpose-built core hook
// subprocesses. The twin of t241 (opencode V1), remapped onto the V2 seam:
//   - hooks are registered imperatively on the fake ctx (session.hook /
//     tool.hook), not returned as a handler map;
//   - reviewer identity comes from event.agent directly (no session
//     correlation);
//   - forwarding rides the durable session.execution.succeeded event, not
//     the V1 session.idle;
//   - active memory rides the session context hook (the V2 replacement for
//     the V1 instructions glob) with fail-closed safety.
//
// covers: file:core/hooks/aidlc-deliver-stage-rules.ts

import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  createAdapter,
  default as opencode2Plugin,
  loadActiveMemoryParts,
  type PluginContext,
} from "../../harness/opencode2/plugins/aidlc-opencode2-adapter.ts";
import {
  fakeAdapterCtx,
  singleHook,
} from "../harness/opencode2-fake-ctx.ts";
import {
  createTestProject,
  seedAidlcMemory,
  seededRecordDir,
  seedStateFile,
} from "../harness/fixtures.ts";
import {
  inspectSubagentInflight,
  subagentInflightMarkerPath,
  writeSessionBinding,
} from "../../dist/claude/.claude/tools/aidlc-lib.ts";
import { writeActiveDirectiveMarker } from "../../core/tools/aidlc-lib.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const TEST_ENTRYPOINTS = new Set([
  "tools/aidlc-state.ts",
  "tools/aidlc-utility.ts",
  "hooks/aidlc-continue-workflow.ts",
]);
const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function freshProject(): string {
  const root = mkdtempSync(join(tmpdir(), "t243-opencode2-"));
  scratch.push(root);
  mkdirSync(join(root, ".aidlc", "hooks"), { recursive: true });
  mkdirSync(join(root, ".aidlc", "tools"), { recursive: true });
  return root;
}

function freshInstalledProject(): string {
  const root = createTestProject();
  scratch.push(root);
  cpSync(
    join(REPO_ROOT, "dist", "opencode2", ".aidlc"),
    join(root, ".aidlc"),
    { recursive: true },
  );
  return root;
}

function seedUnapprovedCodeGeneration(root: string): void {
  seedStateFile(root, "state-construction.md");
  const statePath = join(seededRecordDir(root), "aidlc-state.md");
  const state = readFileSync(statePath, "utf-8").replace(
    /^- \*\*Current Stage\*\*:.*$/m,
    "- **Current Stage**: code-generation",
  );
  writeFileSync(statePath, state);
  writeActiveDirectiveMarker(root, {
    kind: "run-stage",
    stage: "code-generation",
    state_sha256: createHash("sha256").update(state).digest("hex"),
  });
}

function writeHook(root: string, name: string, source: string): void {
  const path = join(root, ".aidlc", "hooks", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source, "utf-8");
}

function copyCore(root: string, relativePath: string): void {
  const source = join(REPO_ROOT, "core", relativePath);
  const destination = join(root, ".aidlc", relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}

// The plugin seam contract: the default export IS the V2 Promise plugin shape
// ({id, setup(ctx)}), and setup registers the same hooks as createAdapter.
async function install(
  root: string,
  parentBySession: Record<string, string | undefined> = {},
  entrypoints: ReadonlySet<string> = TEST_ENTRYPOINTS,
) {
  const fixture = fakeAdapterCtx(root, parentBySession);
  const cleanup = await createAdapter(fixture.ctx, {
    aidlcEntrypoints: entrypoints,
  });
  return { fixture, cleanup };
}

describe("t243 OpenCode V2 adapter plugin seam", () => {
  test("the module default-exports a V2 Promise plugin that delegates to createAdapter", async () => {
    expect(opencode2Plugin.id).toBe("aidlc-opencode2-adapter");
    expect(typeof opencode2Plugin.setup).toBe("function");
    const root = freshProject();
    const fixture = fakeAdapterCtx(root);
    const cleanup = await opencode2Plugin.setup(fixture.ctx as PluginContext);
    expect(typeof cleanup).toBe("function");
    const names = fixture.hooks.map((hook) => `${hook.domain}:${hook.name}`).sort();
    expect(names).toEqual([
      "session:context",
      "session:prompt",
      "tool:execute.after",
      "tool:execute.before",
    ]);
    await cleanup();
  });
});

describe("t243 OpenCode V2 adapter shell command boundary", () => {
  test("rejects compound AIDLC bun commands but passes one invocation and unrelated shell", async () => {
    const root = freshProject();
    const { fixture, cleanup } = await install(root);
    const before = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
    }>(fixture, "tool", "execute.before");
    const invoke = (id: string, command: string) =>
      before({
        tool: "shell",
        sessionID: "main",
        agent: "build",
        id,
        input: { command },
      });
    await expect(invoke("safe", "bun .aidlc/tools/aidlc-state.ts approve")).resolves.toBeUndefined();
    await expect(
      invoke("quoted", 'bun .aidlc/tools/aidlc-utility.ts status "a && b"'),
    ).resolves.toBeUndefined();
    await expect(invoke("unrelated", "echo ok && touch /tmp/example")).resolves.toBeUndefined();
    await expect(
      invoke("compound", "bun .aidlc/tools/aidlc-utility.ts status && touch /tmp/example"),
    ).rejects.toThrow("one direct invocation");
    await expect(
      invoke("redirect", "bun .aidlc/hooks/aidlc-continue-workflow.ts > /tmp/example"),
    ).rejects.toThrow("one direct invocation");
    await expect(invoke("unknown", "bun .aidlc/tools/payload.ts")).rejects.toThrow(
      "shipped tool or hook",
    );
    await expect(
      invoke("quote-bypass", "bun .aidlc/tools/aidlc-utility.ts status 'a\\' ; touch /tmp/x #'"),
    ).rejects.toThrow("one direct invocation");
    await cleanup();
  });
});

describe("t243 OpenCode V2 adapter reviewer scope (direct event.agent identity)", () => {
  test("blocks a sibling-unit read and allows the dispatched unit for the reviewer persona", async () => {
    const root = freshProject();
    copyCore(root, "hooks/aidlc-reviewer-scope.ts");
    copyCore(root, "tools/aidlc-audit.ts");
    copyCore(root, "tools/aidlc-lib.ts");
    copyCore(root, "tools/aidlc-artifact-vocabulary.ts");
    copyCore(root, "tools/aidlc-runtime-paths.ts");

    const recordRoot = join(root, "aidlc", "spaces", "default", "intents");
    const current = join(recordRoot, "construction", "U01", "design.md");
    const sibling = join(recordRoot, "construction", "U02", "design.md");
    mkdirSync(dirname(current), { recursive: true });
    mkdirSync(dirname(sibling), { recursive: true });
    writeFileSync(current, "# current\n", "utf-8");
    writeFileSync(sibling, "# sibling\n", "utf-8");
    writeFileSync(
      join(recordRoot, ".aidlc-reviewer-dispatch.json"),
      JSON.stringify({
        reviewer: "aidlc-architecture-reviewer-agent",
        stage: "functional-design",
        unit: "U01",
        exempt: [],
      }),
      "utf-8",
    );

    const { fixture, cleanup } = await install(root);
    const before = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
    }>(fixture, "tool", "execute.before");
    const call = (id: string, path: string) =>
      before({
        tool: "read",
        sessionID: "reviewer",
        agent: "aidlc-architecture-reviewer-agent",
        id,
        input: { path },
      });
    await expect(call("sibling", sibling)).rejects.toThrow(/This review cannot open/i);
    await expect(call("current", current)).resolves.toBeUndefined();
    // A directory read maps onto the LS tool (V2 has no list tool).
    await expect(call("sibling-list", dirname(sibling))).rejects.toThrow(
      /This review cannot open/i,
    );
    await cleanup();
  });

  test("a scoped child without persona identity still cannot read out of scope", async () => {
    const root = freshProject();
    copyCore(root, "hooks/aidlc-reviewer-scope.ts");
    copyCore(root, "tools/aidlc-audit.ts");
    copyCore(root, "tools/aidlc-lib.ts");
    copyCore(root, "tools/aidlc-artifact-vocabulary.ts");
    copyCore(root, "tools/aidlc-runtime-paths.ts");
    const recordRoot = join(root, "aidlc", "spaces", "default", "intents");
    const sibling = join(recordRoot, "construction", "U02", "design.md");
    mkdirSync(dirname(sibling), { recursive: true });
    writeFileSync(sibling, "# sibling\n", "utf-8");
    writeFileSync(
      join(recordRoot, ".aidlc-reviewer-dispatch.json"),
      JSON.stringify({
        reviewer: "aidlc-architecture-reviewer-agent",
        stage: "functional-design",
        unit: "U01",
        exempt: [],
      }),
      "utf-8",
    );

    // Child session (parentID set), non-persona agent: scoped registration.
    const { fixture, cleanup } = await install(root, { reviewer: "main" });
    const before = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
    }>(fixture, "tool", "execute.before");
    await expect(
      before({
        tool: "read",
        sessionID: "reviewer",
        agent: "plan",
        id: "child-read",
        input: { path: sibling },
      }),
    ).rejects.toThrow(/This review cannot open/i);
    await cleanup();
  });
});

describe("t243 OpenCode V2 adapter state-transition guard", () => {
  test("blocks direct lifecycle verbs and allows read-only state queries", async () => {
    const root = freshProject();
    copyCore(root, "hooks/aidlc-state-transition-guard.ts");
    copyCore(root, "tools/aidlc-lib.ts");
    copyCore(root, "tools/aidlc-artifact-vocabulary.ts");
    copyCore(root, "tools/aidlc-runtime-paths.ts");

    const { fixture, cleanup } = await install(
      root,
      {},
      new Set([...TEST_ENTRYPOINTS, "tools/aidlc-orchestrate.ts"]),
    );
    const before = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
    }>(fixture, "tool", "execute.before");
    const invoke = (id: string, command: string) =>
      before({ tool: "shell", sessionID: "main", agent: "build", id, input: { command } });
    await expect(invoke("blocked", "bun .aidlc/tools/aidlc-state.ts approve user-stories"))
      .rejects.toThrow(/Stage status cannot be changed with aidlc-state\.ts approve/i);
    await expect(invoke("readonly", "bun .aidlc/tools/aidlc-state.ts show")).resolves.toBeUndefined();
    await expect(invoke("engine", "bun .aidlc/tools/aidlc-orchestrate.ts next")).resolves.toBeUndefined();
    await cleanup();
  });

  test("blocks lifecycle routing from a persona worker while preserving the main conductor", async () => {
    const root = freshProject();
    copyCore(root, "hooks/aidlc-state-transition-guard.ts");
    copyCore(root, "tools/aidlc-lib.ts");
    copyCore(root, "tools/aidlc-artifact-vocabulary.ts");
    copyCore(root, "tools/aidlc-runtime-paths.ts");

    const { fixture, cleanup } = await install(
      root,
      { worker: "main" },
      new Set([...TEST_ENTRYPOINTS, "tools/aidlc-orchestrate.ts"]),
    );
    const before = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
    }>(fixture, "tool", "execute.before");
    const command = "bun .aidlc/tools/aidlc-orchestrate.ts next --resume";
    await expect(
      before({
        tool: "shell",
        sessionID: "worker",
        agent: "aidlc-design-agent",
        id: "worker-route",
        input: { command },
      }),
    ).rejects.toThrow(/only the main workflow session can change stage status or routing/i);
    await expect(
      before({ tool: "shell", sessionID: "main", agent: "build", id: "main-route", input: { command } }),
    ).resolves.toBeUndefined();
    await cleanup();
  });
});

describe("t243 OpenCode V2 adapter dispatch rules", () => {
  test("subagent input is rewritten with exact active-stage rules and only V2-native keys", async () => {
    const root = freshInstalledProject();
    seedAidlcMemory(root);
    seedStateFile(root, "state-mid-inception.md");
    const { fixture, cleanup } = await install(root);
    const before = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
    }>(fixture, "tool", "execute.before");
    const input = {
      agent: "aidlc-product-agent",
      description: "Run the stage",
      prompt: "Run .aidlc/aidlc-common/stages/inception/user-stories.md.",
      background: true,
    };

    await before({
      tool: "subagent",
      sessionID: "main",
      agent: "build",
      id: "rules",
      input,
    });

    const prompt = String(input.prompt ?? "");
    expect(prompt).toContain("first-class");
    expect(prompt).toContain("Given/When/Then");
    expect(prompt).toContain("AIDLC_DISPATCH_RULES_BEGIN");
    // Only V2-native keys are applied back onto the input — the synthetic
    // normalization keys the core hook never sees must not leak.
    expect(Object.keys(input).sort()).toEqual(
      ["agent", "background", "description", "prompt"].sort(),
    );
    expect(inspectSubagentInflight(root).freshCount).toBe(1);

    const after = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
      status: string;
      result?: unknown;
    }>(fixture, "tool", "execute.after");
    await after({
      tool: "subagent",
      sessionID: "main",
      agent: "build",
      id: "rules",
      input,
      status: "completed",
      result: { content: [{ type: "text", text: "done" }] },
    });
    expect(existsSync(subagentInflightMarkerPath(root))).toBe(false);
    await cleanup();
  });

  test("an errored subagent after-hook never logs a completion", async () => {
    const root = freshProject();
    const trace = join(root, "subagent-stop-input.json");
    writeHook(
      root,
      "aidlc-log-subagent.ts",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(trace)}, await Bun.stdin.text(), "utf-8");
`,
    );
    const { fixture, cleanup } = await install(root);
    const after = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
      status: string;
      error?: { message?: string };
    }>(fixture, "tool", "execute.after");
    await after({
      tool: "subagent",
      sessionID: "main",
      agent: "build",
      id: "err",
      input: { agent: "aidlc-developer-agent", prompt: "x" },
      status: "error",
      error: { message: "refused" },
    });
    expect(existsSync(trace)).toBe(false);
    await cleanup();
  });
});

describe("t243 OpenCode V2 native plan-approval payloads", () => {
  test("write, shell, and developer subagent paths block before a human-owned receipt", async () => {
    const root = freshInstalledProject();
    seedAidlcMemory(root);
    seedUnapprovedCodeGeneration(root);
    const { fixture, cleanup } = await install(root);
    const before = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
    }>(fixture, "tool", "execute.before");

    await expect(
      before({
        tool: "write",
        sessionID: "main",
        agent: "build",
        id: "write",
        input: { path: join(root, "src", "blocked.ts"), content: "x" },
      }),
    ).rejects.toThrow(/plan|approval/i);
    await expect(
      before({
        tool: "shell",
        sessionID: "main",
        agent: "build",
        id: "shell",
        input: { command: "sort input.txt -o src/blocked.txt" },
      }),
    ).rejects.toThrow(/plan|approval/i);
    await expect(
      before({
        tool: "subagent",
        sessionID: "main",
        agent: "build",
        id: "subagent",
        input: {
          agent: "aidlc-developer-agent",
          description: "codegen",
          prompt:
            "AIDLC-STAGE: code-generation\n" +
            `AIDLC-TESTING-CONTRACT: sha256:${"a".repeat(64)}`,
        },
      }),
    ).rejects.toThrow(/plan|approval/i);
    await cleanup();
  });
});

describe("t243 OpenCode V2 adapter write and session lifecycle", () => {
  test("patch emits audit then sensor calls for every affected path", async () => {
    const root = freshProject();
    const trace = join(root, "hook-calls.ndjson");
    for (const [file, label] of [
      ["aidlc-write-audit-log.ts", "audit"],
      ["aidlc-run-sensors.ts", "sensor"],
    ] as const) {
      writeHook(
        root,
        file,
        `import { appendFileSync } from "node:fs";
const input = await Bun.stdin.text();
appendFileSync(${JSON.stringify(trace)}, ${JSON.stringify(`${label}\t`)} + input + "\\n", "utf-8");
`,
      );
    }
    const patchText = `*** Begin Patch
*** Add File: src/one.ts
+export const one = 1;
*** Update File: src/two.ts
@@
-old
+next
*** End Patch
`;
    const { fixture, cleanup } = await install(root);
    const after = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
      status: string;
      result?: unknown;
    }>(fixture, "tool", "execute.after");
    await after({
      tool: "patch",
      sessionID: "main",
      agent: "build",
      id: "patch",
      input: { patchText },
      status: "completed",
      result: { content: "Success." },
    });

    const calls = readFileSync(trace, "utf-8")
      .trim()
      .split("\n")
      .map((line) => {
        const [label, payload] = line.split("\t", 2);
        return {
          label,
          path: (
            JSON.parse(payload) as { tool_input: { file_path: string } }
          ).tool_input.file_path,
        };
      });
    expect(calls).toEqual([
      { label: "audit", path: join(root, "src/one.ts") },
      { label: "sensor", path: join(root, "src/one.ts") },
      { label: "audit", path: join(root, "src/two.ts") },
      { label: "sensor", path: join(root, "src/two.ts") },
    ]);
    await cleanup();
  });

  test("an errored write never audits or runs sensors", async () => {
    const root = freshProject();
    const trace = join(root, "hook-calls.ndjson");
    writeHook(
      root,
      "aidlc-write-audit-log.ts",
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(trace)}, "audit\\n", "utf-8");
`,
    );
    writeHook(
      root,
      "aidlc-run-sensors.ts",
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(trace)}, "sensor\\n", "utf-8");
`,
    );
    const { fixture, cleanup } = await install(root);
    const after = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
      status: string;
      error?: { message?: string };
    }>(fixture, "tool", "execute.after");
    await after({
      tool: "write",
      sessionID: "main",
      agent: "build",
      id: "write-err",
      input: { path: join(root, "src", "blocked.ts"), content: "x" },
      status: "error",
      error: { message: "permission denied" },
    });
    expect(existsSync(trace)).toBe(false);
    await cleanup();
  });

  test("post-shell forwards the invoking session and result text", async () => {
    const root = freshProject();
    const trace = join(root, "runtime-input.json");
    writeHook(
      root,
      "aidlc-rebuild-stage-graph.ts",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(trace)}, await Bun.stdin.text(), "utf-8");
`,
    );
    const { fixture, cleanup } = await install(root);
    const after = singleHook<{
      tool: string;
      sessionID: string;
      agent: string;
      id: string;
      input: Record<string, unknown>;
      status: string;
      result?: { content?: unknown; output?: unknown };
    }>(fixture, "tool", "execute.after");
    await after({
      tool: "shell",
      sessionID: "main",
      agent: "build",
      id: "shell",
      input: { command: "bun .aidlc/tools/aidlc-utility.ts intent-create --scope poc" },
      status: "completed",
      result: {
        content: [{ type: "text", text: "Intent created: fixture-record (space: default)\n" }],
      },
    });

    const payload = JSON.parse(readFileSync(trace, "utf-8")) as {
      session_id?: string;
      tool_input?: { command?: string };
      tool_response?: string;
    };
    expect(payload.session_id).toBe("main");
    expect(payload.tool_input?.command).toContain("intent-create");
    expect(payload.tool_response).toContain("Intent created: fixture-record");
    await cleanup();
  });
});

describe("t243 OpenCode V2 adapter prompt hook and session-start retry", () => {
  test("session-start retries until an active workflow is available, then stops retrying", async () => {
    const root = freshProject();
    const marker = join(root, "workflow-active");
    const count = join(root, "session-start-count");
    writeHook(
      root,
      "aidlc-session-start.ts",
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const countFile = ${JSON.stringify(count)};
const n = existsSync(countFile) ? Number(readFileSync(countFile, "utf-8")) : 0;
writeFileSync(countFile, String(n + 1), "utf-8");
await Bun.stdin.text();
if (existsSync(${JSON.stringify(marker)})) {
  process.stdout.write(JSON.stringify({ additionalContext: "active" }) + "\\n");
}
`,
    );
    writeHook(root, "aidlc-record-human-turn.ts", "await Bun.stdin.text();\n");

    const { fixture, cleanup } = await install(root);
    const prompt = singleHook<{
      sessionID: string;
      prompt: { text?: string };
      metadata?: Record<string, unknown>;
    }>(fixture, "session", "prompt");
    const turn = (text: string) =>
      prompt({ sessionID: "main", prompt: { text } });
    await turn("first");
    expect(readFileSync(count, "utf-8")).toBe("1");

    writeFileSync(marker, "", "utf-8");
    await turn("second");
    await turn("third");
    expect(readFileSync(count, "utf-8")).toBe("2");
    await cleanup();
  });

  test("the prompt hook skips adapter nudges — no human turn is minted", async () => {
    const root = freshProject();
    const minted = join(root, "minted");
    writeHook(root, "aidlc-session-start.ts", "await Bun.stdin.text();\n");
    writeHook(
      root,
      "aidlc-record-human-turn.ts",
      `import { appendFileSync } from "node:fs";
await Bun.stdin.text();
appendFileSync(${JSON.stringify(minted)}, "mint\\n");
`,
    );
    const { fixture, cleanup } = await install(root);
    const prompt = singleHook<{
      sessionID: string;
      prompt: { text?: string };
      metadata?: Record<string, unknown>;
    }>(fixture, "session", "prompt");
    // Metadata sentinel (the steer injection path).
    await prompt({
      sessionID: "main",
      prompt: { text: "[aidlc-forwarding-nudge] continue" },
      metadata: { aidlcForwardNudge: true },
    });
    // Text sentinel only (belt and braces).
    await prompt({
      sessionID: "main",
      prompt: { text: "[aidlc-forwarding-nudge] continue" },
    });
    expect(existsSync(minted)).toBe(false);
    await cleanup();
  });

  test("child sessions never mint human presence; a transient parent lookup failure is not cached", async () => {
    const root = freshProject();
    const minted = join(root, "minted");
    writeHook(root, "aidlc-session-start.ts", "await Bun.stdin.text();\n");
    writeHook(
      root,
      "aidlc-record-human-turn.ts",
      `import { appendFileSync } from "node:fs";
await Bun.stdin.text();
appendFileSync(${JSON.stringify(minted)}, "mint\\n");
`,
    );
    let lookups = 0;
    const fixture = fakeAdapterCtx(root, { child: "main" });
    const originalGet = fixture.ctx.session.get;
    fixture.ctx.session.get = async ({ sessionID }) => {
      lookups += 1;
      if (lookups === 1) throw new Error("transient");
      return originalGet({ sessionID });
    };
    const cleanup = await createAdapter(fixture.ctx, { aidlcEntrypoints: TEST_ENTRYPOINTS });
    const prompt = singleHook<{ sessionID: string; prompt: { text?: string } }>(
      fixture,
      "session",
      "prompt",
    );
    for (const text of ["first", "second"]) {
      await prompt({ sessionID: "child", prompt: { text } });
    }
    expect(lookups).toBe(2);
    expect(() => readFileSync(minted, "utf-8")).toThrow();
    await cleanup();
  });
});

describe("t243 OpenCode V2 adapter forwarding-loop enforcement", () => {
  test("session.execution.succeeded drives the Stop hook and injects one steered nudge", async () => {
    const root = freshProject();
    const stopInput = join(root, "stop-input.json");
    writeHook(
      root,
      "aidlc-session-start.ts",
      `await Bun.stdin.text();
process.stdout.write(JSON.stringify({ additionalContext: "active" }) + "\\n");
`,
    );
    writeHook(root, "aidlc-record-human-turn.ts", "await Bun.stdin.text();\n");
    writeHook(
      root,
      "aidlc-continue-workflow.ts",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(stopInput)}, await Bun.stdin.text(), "utf-8");
process.stdout.write(JSON.stringify({ decision: "block", reason: "continue the workflow" }) + "\\n");
`,
    );

    const { fixture, cleanup } = await install(root);
    const prompt = singleHook<{ sessionID: string; prompt: { text?: string } }>(
      fixture,
      "session",
      "prompt",
    );
    await prompt({ sessionID: "main", prompt: { text: "start" } });
    fixture.emit({
      type: "session.execution.succeeded",
      data: { sessionID: "main" },
    });
    // The pump runs concurrently; give the spawned hook a moment.
    for (let i = 0; i < 100 && !existsSync(stopInput); i++) {
      await Bun.sleep(20);
    }
    const payload = JSON.parse(readFileSync(stopInput, "utf-8")) as {
      session_id?: string;
    };
    expect(payload.session_id).toBe("main");
    for (let i = 0; i < 100 && fixture.prompts.length === 0; i++) {
      await Bun.sleep(20);
    }
    expect(fixture.prompts).toHaveLength(1);
    expect(fixture.prompts[0].text).toContain("[aidlc-forwarding-nudge]");
    expect(fixture.prompts[0].text).toContain("continue the workflow");
    expect(fixture.prompts[0].metadata).toEqual({ aidlcForwardNudge: true });
    expect(fixture.prompts[0].delivery).toBe("steer");
    await cleanup();
  });

  test("concurrent succeeded events inject one nudge for a session", async () => {
    const root = freshProject();
    const stopCount = join(root, "stop-count");
    writeHook(
      root,
      "aidlc-session-start.ts",
      `await Bun.stdin.text();
process.stdout.write(JSON.stringify({ additionalContext: "active" }) + "\\n");
`,
    );
    writeHook(root, "aidlc-record-human-turn.ts", "await Bun.stdin.text();\n");
    writeHook(
      root,
      "aidlc-continue-workflow.ts",
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const countFile = ${JSON.stringify(stopCount)};
const n = existsSync(countFile) ? Number(readFileSync(countFile, "utf-8")) : 0;
writeFileSync(countFile, String(n + 1), "utf-8");
await Bun.stdin.text();
await Bun.sleep(100);
process.stdout.write(JSON.stringify({ decision: "block", reason: "continue" }) + "\\n");
`,
    );

    const { fixture, cleanup } = await install(root);
    const prompt = singleHook<{ sessionID: string; prompt: { text?: string } }>(
      fixture,
      "session",
      "prompt",
    );
    await prompt({ sessionID: "main", prompt: { text: "start" } });
    fixture.emit({
      type: "session.execution.succeeded",
      data: { sessionID: "main" },
    });
    fixture.emit({
      type: "session.execution.succeeded",
      data: { sessionID: "main" },
    });
    for (let i = 0; i < 150 && fixture.prompts.length === 0; i++) {
      await Bun.sleep(20);
    }
    expect(readFileSync(stopCount, "utf-8")).toBe("1");
    expect(fixture.prompts).toHaveLength(1);
    expect(fixture.prompts[0].text).toContain("continue");
    await cleanup();
  });

  test("turn-one succeeded reaches the real Stop hook when state is created during the turn", async () => {
    const root = freshInstalledProject();
    const { fixture, cleanup } = await install(root);
    const prompt = singleHook<{ sessionID: string; prompt: { text?: string } }>(
      fixture,
      "session",
      "prompt",
    );
    await prompt({ sessionID: "main", prompt: { text: "start a workflow" } });
    seedStateFile(root, "state-init-active.md");
    // The direct fixture write stands in for intent-create, so mirror the
    // production writer that replaces the cold intent:null binding.
    writeSessionBinding(
      root,
      "main",
      "default",
      basename(seededRecordDir(root)),
    );
    fixture.emit({
      type: "session.execution.succeeded",
      data: { sessionID: "main" },
    });
    for (let i = 0; i < 150 && fixture.prompts.length === 0; i++) {
      await Bun.sleep(20);
    }
    expect(fixture.prompts).toHaveLength(1);
    expect(fixture.prompts[0].text).toContain("[aidlc-forwarding-nudge]");
    await cleanup();
  });

  test("a child session's succeeded event is never nudged", async () => {
    const root = freshProject();
    writeHook(
      root,
      "aidlc-session-start.ts",
      `await Bun.stdin.text();
process.stdout.write(JSON.stringify({ additionalContext: "active" }) + "\\n");
`,
    );
    writeHook(root, "aidlc-record-human-turn.ts", "await Bun.stdin.text();\n");
    const { fixture, cleanup } = await install(root, { worker: "main" });
    const prompt = singleHook<{ sessionID: string; prompt: { text?: string } }>(
      fixture,
      "session",
      "prompt",
    );
    await prompt({ sessionID: "main", prompt: { text: "start" } });
    // A subagent child finishes: its execution.succeeded must not nudge.
    fixture.emit({
      type: "session.execution.succeeded",
      data: { sessionID: "worker" },
    });
    await Bun.sleep(300);
    expect(fixture.prompts).toHaveLength(0);
    await cleanup();
  });

  test("compaction.started runs the advisory state validation with the session id", async () => {
    const root = freshProject();
    const trace = join(root, "validate-input.json");
    writeHook(
      root,
      "aidlc-validate-state.ts",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(trace)}, await Bun.stdin.text(), "utf-8");
`,
    );
    const { fixture, cleanup } = await install(root);
    fixture.emit({
      type: "session.compaction.started",
      data: { sessionID: "main", reason: "auto", recent: "" },
    });
    for (let i = 0; i < 100 && !existsSync(trace); i++) {
      await Bun.sleep(20);
    }
    const payload = JSON.parse(readFileSync(trace, "utf-8")) as {
      hook_event_name?: string;
      session_id?: string;
    };
    expect(payload.hook_event_name).toBe("PreCompact");
    expect(payload.session_id).toBe("main");
    await cleanup();
  });

  test("cleanup aborts the event stream and survives a second call", async () => {
    const root = freshProject();
    const { fixture, cleanup } = await install(root);
    await cleanup();
    await cleanup(); // idempotent disposal
    // A post-cleanup event must not reach any hook (the pump ended).
    fixture.emit({
      type: "session.execution.succeeded",
      data: { sessionID: "main" },
    });
    await Bun.sleep(100);
    expect(fixture.prompts).toHaveLength(0);
  });
});

describe("t243 OpenCode V2 active memory (the context hook)", () => {
  function seedSpace(root: string, space: string, files: Record<string, string>): void {
    for (const [name, body] of Object.entries(files)) {
      const path = join(root, "aidlc", "spaces", space, "memory", name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body, "utf-8");
    }
    mkdirSync(join(root, "aidlc", "spaces", space), { recursive: true });
  }

  function setCursor(root: string, space: string | null): void {
    mkdirSync(join(root, "aidlc"), { recursive: true });
    if (space === null) rmSync(join(root, "aidlc", "active-space"), { force: true });
    else writeFileSync(join(root, "aidlc", "active-space"), `${space}\n`, "utf-8");
  }

  test("uninitialized workspace and absent memory dir are clean no-ops", () => {
    const root = freshProject();
    expect(loadActiveMemoryParts(root)).toEqual([]);
    setCursor(root, "default");
    expect(loadActiveMemoryParts(root)).toEqual([]);
  });

  test("loads the active space's memory in deterministic order with source labels", () => {
    const root = freshProject();
    seedSpace(root, "default", {
      "org.md": "ORG RULES\n",
      "team.md": "TEAM RULES\n",
      "phases/construction.md": "PHASE RULES\n",
    });
    setCursor(root, "default");
    const parts = loadActiveMemoryParts(root);
    expect(parts.map((part) => part.type)).toEqual(["text", "text", "text"]);
    const labels = parts.map((part) =>
      part.text.match(/^<!-- aidlc-memory: (.*) -->$/m)?.[1],
    );
    expect(labels).toEqual([
      "aidlc/spaces/default/memory/org.md",
      "aidlc/spaces/default/memory/phases/construction.md",
      "aidlc/spaces/default/memory/team.md",
    ]);
    expect(parts[0].text).toContain("ORG RULES");
  });

  test("a space switch changes the next dispatch's memory (fresh read per dispatch)", async () => {
    const root = freshProject();
    seedSpace(root, "default", { "org.md": "DEFAULT SPACE\n" });
    seedSpace(root, "team", { "org.md": "TEAM SPACE\n" });
    setCursor(root, "default");

    const { fixture, cleanup } = await install(root);
    const context = singleHook<{ system?: Array<{ type: string; text?: string }> }>(
      fixture,
      "session",
      "context",
    );
    const systemOne: Array<{ type: string; text?: string }> = [];
    await context({ system: systemOne });
    expect(systemOne).toHaveLength(1);
    expect(systemOne[0].text).toContain("DEFAULT SPACE");

    // Switch spaces; the next dispatch must carry the NEW space, not the old.
    setCursor(root, "team");
    const systemTwo: Array<{ type: string; text?: string }> = [];
    await context({ system: systemTwo });
    expect(systemTwo).toHaveLength(1);
    expect(systemTwo[0].text).toContain("TEAM SPACE");
    expect(systemTwo[0].text).not.toContain("DEFAULT SPACE");
    await cleanup();
  });

  test("a reused system draft never gets a duplicate injection", async () => {
    const root = freshProject();
    seedSpace(root, "default", { "org.md": "ORG RULES\n" });
    setCursor(root, "default");
    const { fixture, cleanup } = await install(root);
    const context = singleHook<{ system?: Array<{ type: string; text?: string }> }>(
      fixture,
      "session",
      "context",
    );
    const draft: Array<{ type: string; text?: string }> = [];
    await context({ system: draft });
    expect(draft).toHaveLength(1);
    // Same draft object again (host reuse): the guard skips re-injection.
    await context({ system: draft });
    expect(draft).toHaveLength(1);
    await cleanup();
  });

  test("fail closed: symlink escape, invalid UTF-8, size bound, malformed cursor", () => {
    const root = freshProject();
    seedSpace(root, "default", { "org.md": "ORG RULES\n" });
    setCursor(root, "default");

    // Malformed cursor.
    setCursor(root, "../escape");
    expect(() => loadActiveMemoryParts(root)).toThrow(/active memory could not be loaded/i);
    setCursor(root, "default");

    // Symlink escape inside the memory tree.
    const outside = join(root, "outside-secret.md");
    writeFileSync(outside, "SECRET\n", "utf-8");
    const linkPath = join(root, "aidlc", "spaces", "default", "memory", "link.md");
    symlinkSync(outside, linkPath);
    expect(() => loadActiveMemoryParts(root)).toThrow(/symlink/i);
    rmSync(linkPath, { force: true });

    // Invalid UTF-8.
    writeFileSync(
      join(root, "aidlc", "spaces", "default", "memory", "binary.md"),
      Buffer.from([0x22, 0xff, 0x0a]),
    );
    expect(() => loadActiveMemoryParts(root)).toThrow(/not valid UTF-8/i);
    rmSync(join(root, "aidlc", "spaces", "default", "memory", "binary.md"), { force: true });

    // Size bound.
    writeFileSync(
      join(root, "aidlc", "spaces", "default", "memory", "huge.md"),
      "x".repeat(300 * 1024),
    );
    expect(() => loadActiveMemoryParts(root)).toThrow(/exceeds/i);
  });

  test("the context hook surfaces the failure instead of injecting partial memory", async () => {
    const root = freshProject();
    seedSpace(root, "default", { "org.md": "ORG RULES\n" });
    setCursor(root, "not a valid space id with spaces");
    const { fixture, cleanup } = await install(root);
    const context = singleHook<{ system?: Array<{ type: string; text?: string }> }>(
      fixture,
      "session",
      "context",
    );
    const system: Array<{ type: string; text?: string }> = [];
    await expect(context({ system })).rejects.toThrow(
      /active memory could not be loaded/i,
    );
    expect(system).toHaveLength(0);
    await cleanup();
  });
});
