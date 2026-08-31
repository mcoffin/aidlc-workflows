// t242-opencode2-packaging: dist/opencode2 parity + drift guard + shell shape.
//
// covers: file:tools/aidlc-plugin-emit.ts
//
// The OpenCode V2 (opencode2) twin of t240. WHAT. Five contracts:
//   (1) The committed dist/opencode2 tree is byte-identical to what
//       `bun scripts/package.ts opencode2` regenerates (drift guard).
//   (2) Core parity: every .ts under dist/opencode2/.aidlc/{tools,hooks}/ is
//       BYTE-IDENTICAL to its dist/claude source (the architecture-B
//       invariant: the packager may transform prose/data paths, never code).
//   (3) The .opencode/ shell carries ONLY natively-consumed emissions
//       (agents/commands/plugins) and NO .ts under tools-like paths — the
//       engine must stay in .aidlc/ so the host never mistakes CLI-style
//       engine scripts for custom tool definitions.
//   (4) The emitted subagent twins carry V2-native frontmatter ONLY: joined
//       `model: provider/model#variant`, `mode: subagent`, `steps:` from core
//       maxTurns, and the ordered `permissions:` ruleset denying nested
//       `subagent` calls — and NO legacy key that would route the .md through
//       V2's V1-migration decoder (which silently drops steps/permissions).
//   (5) The shipped opencode.json is V2-native: the skills array, ordered
//       permission rules, and NO inert `instructions` key (V2 never resolves
//       it into model context; active memory is the adapter's context hook).

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "../harness/fixtures.ts";
import {
  fakeAdapterCtx,
  singleHook,
} from "../harness/opencode2-fake-ctx.ts";

const PACKAGE_SCRIPT = join(REPO_ROOT, "scripts", "package.ts");
const CLAUDE_SRC = join(REPO_ROOT, "dist", "claude", ".claude");
const OPENCODE2_ROOT = join(REPO_ROOT, "dist", "opencode2");
const ENGINE = join(OPENCODE2_ROOT, ".aidlc");
const SHELL = join(OPENCODE2_ROOT, ".opencode");
const ADAPTER_ENTRYPOINT_TIMEOUT_MS = 60_000;
const OPENCODE2_INTENTS = join(
  OPENCODE2_ROOT,
  "aidlc",
  "spaces",
  "default",
  "intents",
);

afterEach(() => {
  rmSync(OPENCODE2_INTENTS, { recursive: true, force: true });
});

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

describe("t242 dist/opencode2 packaging parity + shell shape", () => {
  test("1: committed dist/opencode2 matches the packaging script (drift guard)", () => {
    const r = spawnSync("bun", [PACKAGE_SCRIPT, "opencode2", "--check"], {
      encoding: "utf-8",
      cwd: REPO_ROOT,
    });
    if (r.status !== 0) {
      // Surface the script's own stale-file list — it names the fix.
      console.error(r.stderr);
    }
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("in sync");
  });

  test("2: every packaged .ts file is byte-identical to its dist/claude source (code is never transformed)", () => {
    const divergent: string[] = [];
    for (const sub of ["tools", "hooks"]) {
      const dstDir = join(ENGINE, sub);
      for (const file of walk(dstDir)) {
        if (!file.endsWith(".ts")) continue;
        const rel = file.slice(dstDir.length + 1);
        const src = join(CLAUDE_SRC, sub, rel);
        if (!existsSync(src)) divergent.push(`${sub}/${rel} (no claude source)`);
        else if (!readFileSync(file).equals(readFileSync(src))) divergent.push(`${sub}/${rel}`);
      }
    }
    expect(divergent).toEqual([]);
  });

  test("3: the .opencode shell holds ONLY the native emissions — no engine .ts the host would auto-import", () => {
    // Top-level shape: exactly the three natively-consumed dirs.
    expect(readdirSync(SHELL).sort()).toEqual(["agents", "commands", "plugins"]);
    // The tool-scan trap: neither dir may ever appear.
    expect(existsSync(join(SHELL, "tools"))).toBe(false);
    expect(existsSync(join(SHELL, "tool"))).toBe(false);
    // The one .ts in the shell is the adapter plugin (a V2 local plugin is
    // loaded in-process as a module, so a plugin-shaped file is safe there).
    const tsFiles = [...walk(SHELL)].filter((f) => f.endsWith(".ts"));
    expect(tsFiles).toEqual([join(SHELL, "plugins", "aidlc-opencode2-adapter.ts")]);
  });

  test("4: every emitted subagent twin carries V2-native frontmatter ONLY", () => {
    const agents = readdirSync(join(SHELL, "agents")).filter((f) => f.endsWith("-agent.md"));
    expect(agents.length).toBe(14);
    for (const f of agents) {
      const raw = readFileSync(join(SHELL, "agents", f), "utf-8");
      const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      expect(fm, `${f}: registers as a subagent`).toMatch(/^mode: subagent$/m);
      // The ordered V2 Ruleset denying nested subagent calls — never V1's
      // permission: task: deny map.
      expect(fm, `${f}: native nested-subagent denial`).toMatch(
        /^permissions:\n {2}- action: subagent\n {4}resource: "\*"\n {4}effect: deny$/m,
      );
      // NO non-V2 key: V2's config decoder routes an agent .md through the
      // legacy V1 migration path on any such key, silently dropping
      // steps/permissions (config/plugin/agent.ts `agentKeys` gate).
      for (const legacy of ["^tier:", "^disallowedTools:", "^name:", "^display_name:", "^examples:", "^maxTurns:", "^permission:", "^variant:"]) {
        expect(fm, `${f}: no legacy key ${legacy}`).not.toMatch(new RegExp(legacy, "m"));
      }
      // Model: the JOINED provider/model#variant form (or absent for the
      // inherit-by-omission judgment tier).
      const model = fm.match(/^model: (.*)$/m)?.[1];
      if (model !== undefined) {
        expect(model, `${f}: joined model carries a provider prefix`).toMatch(/^amazon-bedrock\//);
      }
      // Reviewer turn caps survive as V2's native steps: key.
      const steps = fm.match(/^steps: (\d+)$/m)?.[1];
      if (f === "aidlc-architecture-reviewer-agent.md" || f === "aidlc-product-lead-agent.md") {
        expect(steps, `${f}: reviewer steps retained`).toBe("60");
      }
    }
  });

  test("5: the shipped opencode.json is V2-native with no inert instructions key", () => {
    const cfg = JSON.parse(
      readFileSync(join(OPENCODE2_ROOT, "opencode.json"), "utf-8"),
    ) as {
      $schema?: string;
      skills?: unknown;
      instructions?: unknown;
      permissions?: Array<{ action: string; resource: string; effect: string }>;
    };
    expect(cfg.$schema).toBe("https://opencode.ai/config.json");
    // V2-native skills array (NOT the V1 { paths: [...] } object).
    expect(cfg.skills).toEqual([".aidlc/skills"]);
    // Active memory is the adapter's context hook — the instructions key is
    // accepted but never resolved into model context on V2, so it must NOT ship.
    expect(cfg.instructions).toBeUndefined();
    // Ordered permission rules, last-match-wins: broad asks precede the
    // narrow allows; shipped AIDLC skills activate without a prompt.
    const rules = cfg.permissions ?? [];
    expect(rules).toEqual([
      { action: "edit", resource: "*", effect: "allow" },
      { action: "edit", resource: ".aidlc/tools/**", effect: "ask" },
      { action: "edit", resource: ".aidlc/hooks/**", effect: "ask" },
      { action: "shell", resource: "*", effect: "ask" },
      { action: "shell", resource: "bun .aidlc/tools/*", effect: "allow" },
      { action: "shell", resource: "bun .aidlc/hooks/*", effect: "allow" },
      { action: "skill", resource: "aidlc", effect: "allow" },
      { action: "skill", resource: "aidlc-*", effect: "allow" },
    ]);
  });

  test("6: inline and native personas reference the shipped active-space memory tree", () => {
    const memory = join(OPENCODE2_ROOT, "aidlc", "spaces", "default", "memory");
    expect(existsSync(memory)).toBe(true);
    for (const agentsDir of [join(ENGINE, "agents"), join(SHELL, "agents")]) {
      for (const f of readdirSync(agentsDir).filter((x) => x.endsWith(".md"))) {
        const raw = readFileSync(join(agentsDir, f), "utf-8");
        expect(raw, `${f}: no nonexistent rules path`).not.toContain(".aidlc/rules/");
        expect(raw, `${f}: concrete default memory pointer`).not.toContain(
          "aidlc/spaces/<active-space>/memory/",
        );
        if (
          raw.includes("organization and project guardrails") ||
          raw.includes("execution guardrails")
        ) {
          expect(raw, `${f}: projected active memory path`).toContain(
            "aidlc/spaces/default/memory/",
          );
        }
      }
    }
  });

  test("7: shipped opencode2 prose names no other harness's engine dir", () => {
    const r = spawnSync(
      "grep",
      ["-rn", "bun .claude/tools/", OPENCODE2_ROOT],
      { encoding: "utf-8" },
    );
    // grep exits 1 on no matches — exactly what we want.
    expect(r.status).toBe(1);
  });

  // Each allowed shell call continues through two real core-hook subprocesses.
  // Under cross-runner load the full shipped-entrypoint sweep can exceed Bun's
  // 5s default even though every boundary assertion succeeds.
  test(
    "8: the adapter embeds exactly the shipped tool and hook entrypoints",
    async () => {
      const moduleExports = await import(
        "../../dist/opencode2/.opencode/plugins/aidlc-opencode2-adapter.ts"
      );
      // V1's plugin factory exported ONLY the default; the V2 module also
      // exports the pure helpers (shell parser, boundary, patch paths,
      // active-memory loader, after-result text) as its unit-test seam.
      expect(Object.keys(moduleExports).sort()).toEqual([
        "afterResultText",
        "aidlcShellBoundaryViolation",
        "applyPatchPaths",
        "createAdapter",
        "default",
        "directShellWords",
        "loadActiveMemoryParts",
      ]);

      const expected = ["hooks", "tools"].flatMap((dir) =>
        readdirSync(join(ENGINE, dir), { withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
          .map((entry) => `${dir}/${entry.name}`)
      ).sort();
      const adapter = readFileSync(
        join(SHELL, "plugins", "aidlc-opencode2-adapter.ts"),
        "utf-8",
      );
      const emitted = adapter.match(
        /\/\* @aidlc-shipped-entrypoints@ \*\/\s*(\[[\s\S]*?\])\s*,\s*\n\);/,
      )?.[1];
      expect(emitted).toBeDefined();
      expect(JSON.parse(emitted ?? "[]")).toEqual(expected);

      const { createAdapter } = moduleExports as typeof import("../../dist/opencode2/.opencode/plugins/aidlc-opencode2-adapter.ts");
      const fixture = fakeAdapterCtx(OPENCODE2_ROOT);
      const cleanup = await createAdapter(fixture.ctx, {
        aidlcEntrypoints: new Set(expected),
      });
      const before = singleHook(fixture, "tool", "execute.before");
      for (const entrypoint of expected) {
        await expect(
          before({
            tool: "shell",
            sessionID: "main",
            agent: "build",
            id: entrypoint,
            input: { command: `bun .aidlc/${entrypoint}` },
          }),
          `${entrypoint}: one direct invocation passes`,
        ).resolves.toBeUndefined();
      }
      await expect(
        before({
          tool: "shell",
          sessionID: "main",
          agent: "build",
          id: "unknown",
          input: { command: "bun .aidlc/tools/payload.ts" },
        }),
      ).rejects.toThrow("shipped tool or hook");
      await cleanup();
    },
    ADAPTER_ENTRYPOINT_TIMEOUT_MS,
  );

  test("9: doctor accepts the opencode2 shape (adapter, command, config)", () => {
    const root = mkdtempSync(join(tmpdir(), "t242-opencode2-doctor-"));
    try {
      const project = join(root, "proj");
      cpSync(OPENCODE2_ROOT, project, { recursive: true });
      const r = spawnSync(
        "bun",
        [join(OPENCODE2_ROOT, ".aidlc", "tools", "aidlc-utility.ts"), "doctor", "--project-dir", project],
        { cwd: project, encoding: "utf-8" },
      );
      // The doctor resolves the harness from the copied install's
      // tools/data/harness.json (name: opencode2), so the V2 adapter arm runs.
      expect(r.stdout).toContain("plugins/aidlc-opencode2-adapter.ts present (hook wiring)");
      expect(r.stdout).toContain(".opencode/commands/aidlc.md present (the /aidlc command)");
      expect(r.stdout).toContain("project opencode.json(c) present (skills + permissions config)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
