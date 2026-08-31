// covers: file:skills/aidlc/SKILL.md
//
// t-run-opencode2-status.serial.test.ts — drive the AI-DLC status journey
// through OpenCode V2's headless surface (`opencode2 run`) against the SHIPPED
// dist/opencode2 tree, and assert on the engine's real outputs. The opencode2
// twin of t-run-opencode-status, with one contract split the V2 beta forces:
//
//   COMMAND DISCOVERY vs THE JOURNEY. The V1 driver used `--command aidlc`
//   (headless command invocation). The V2 beta's `run` has no --command flag
//   (live-proven: `opencode2 run --help` on v0.0.0-mcoffin.local-202608292133),
//   and a bare "/aidlc --status" prompt is NOT routed to the command headlessly
//   (live-proven: the model tries to shell it). So this test SPLITS the two:
//   (a) host-side discovery with zero extra model calls — the /aidlc command
//   file ships (.opencode/commands/aidlc.md), and the adapter plugin is ACTIVE
//   (`opencode2 plugin list`, checked AFTER the journey: the beta's shared
//   service only lists plugins for a location it has already loaded —
//   live-proven on an untouched fresh install it prints "No plugins found"
//   until the first run); (b) the journey itself runs an equivalent prompt
//   that engages the shipped aidlc SKILL via the native skill tool and
//   follows it to the status utility.
//
// LIVE-PROVEN (2026-08-31, opencode2 v0.0.0-mcoffin.local-202608292133): on a
// disposable copy of the shipped dist/opencode2 the adapter plugin loaded
// in-process, the context hook injected the active space's memory with
// source labels the model recited verbatim, a space switch changed the next
// dispatch's memory, a compound bun command was denied with the adapter's
// clean model-visible boundary error (session continued), a native persona
// (aidlc-architect-agent) dispatched and replied through the subagent tool,
// and this status journey ran end to end.
//
// SCOPE: the no-state case ONLY (status with no workflow = print-directive
// terminal arm — turn-stable), same carve-out as the V1 twin.
//
// LIVE GATE: requires AIDLC_OPENCODE2_RUN_LIVE=1 + the SEPARATE opencode2
// beta binary (AIDLC_OPENCODE2_BIN or PATH — NEVER the V1 `opencode` binary)
// + stored auth in the V2 config dir (~/.config/opencode2). Skips cleanly
// otherwise. AIDLC_OPENCODE2_MODEL overrides (default anthropic/claude-haiku-4-5).

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  runOpencode2,
  setupOpencode2Project,
} from "../harness/exec-drive.ts";
import { REPO_ROOT } from "../harness/fixtures.ts";

const OPENCODE2_DIST = join(REPO_ROOT, "dist", "opencode2");
const OPENCODE2_BIN = process.env.AIDLC_OPENCODE2_BIN ?? "opencode2";
const MODEL =
  process.env.AIDLC_OPENCODE2_MODEL ?? "anthropic/claude-haiku-4-5";
const TEST_TIMEOUT_S = Number.parseInt(process.env.AIDLC_TEST_TIMEOUT ?? "600", 10);
const TEST_TIMEOUT_MS = (Number.isFinite(TEST_TIMEOUT_S) ? TEST_TIMEOUT_S : 600) * 1000;

function opencode2BinaryOk(): boolean {
  const r = spawnSync(OPENCODE2_BIN, ["--version"], { encoding: "utf-8" });
  return r.status === 0 && String(r.stdout).includes("opencode");
}

function skipReason(): string | null {
  if (process.env.AIDLC_OPENCODE2_RUN_LIVE !== "1") {
    return "set AIDLC_OPENCODE2_RUN_LIVE=1 to run the live opencode2-run journey (uses your provider)";
  }
  if (!opencode2BinaryOk()) {
    return `opencode2 (the V2 beta binary — NOT the V1 opencode) not found (AIDLC_OPENCODE2_BIN=${OPENCODE2_BIN})`;
  }
  if (!existsSync(OPENCODE2_DIST)) return `distributable missing: ${OPENCODE2_DIST}`;
  if (!existsSync(join(homedir(), ".config", "opencode2"))) {
    return "no V2 config dir (~/.config/opencode2): opencode2 auth/providers not configured";
  }
  return null;
}
const SKIP_REASON = skipReason();

// The equivalent prompt (the beta's run has no --command flag): engage the
// shipped aidlc SKILL through the native skill tool, then follow it to the
// status utility. The skill and the narrow bun-tool shell rule are the
// shipped config's allowed surfaces, so an unexpected permission ask
// auto-rejects and fails the asserts — the honest signal, same posture as
// the V1 journey.
const STATUS_PROMPT =
  "Use the skill tool to load the skill named aidlc, then follow it: run the status utility and report what it says. Do not start a workflow.";

describe("t-run-opencode2-status — the AI-DLC status journey on the shipped dist/opencode2 via opencode2 run", () => {
  test.skipIf(SKIP_REASON !== null)(
    `no-state journey + host discovery: skill drives 'no active workflow'; adapter active; command shipped${SKIP_REASON ? ` [SKIP: ${SKIP_REASON}]` : ""}`,
    () => {
      const { proj, root } = setupOpencode2Project();
      try {
        // The /aidlc command the TUI resolves ships in the install.
        expect(existsSync(join(proj, ".opencode", "commands", "aidlc.md"))).toBe(true);

        const r = runOpencode2(proj, [STATUS_PROMPT]);
        // Surface the CLI's own output on a non-zero exit — the observable
        // that names the failure (provider auth, config rejection, crash).
        expect({ rc: r.rc, tail: r.rc === 0 ? "" : r.out.slice(-2000) }).toEqual({
          rc: 0,
          tail: "",
        });
        // The engine's no-workflow status text, surfaced verbatim by the
        // print-directive terminal arm.
        expect(r.out.toLowerCase()).toContain("no active");
        // Read-only: the status path must not scaffold a workflow. The
        // shipped aidlc/ workspace shell (spaces/default/memory + the
        // active-space cursor) is part of the install; the workflow signals
        // are an intent record (state file) and the per-intent scaffold.
        expect(existsSync(join(proj, "aidlc", "spaces", "default", "intents", "intents.json"))).toBe(
          false,
        );
        expect(existsSync(join(proj, "aidlc-docs"))).toBe(false);

        // Host discovery AFTER the journey. The beta's shared service only
        // lists plugins for a location it has loaded (an untouched fresh dir
        // prints "No plugins found" — live-proven), so visit the location
        // first with `debug config` (zero model calls; it also proves the
        // shipped V2-native opencode.json is discovered and parsed).
        const env = {
          ...process.env,
          PWD: proj,
          OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR ??
            join(homedir(), ".config", "opencode2"),
        };
        const config = spawnSync(
          OPENCODE2_BIN,
          ["debug", "config"],
          { cwd: proj, encoding: "utf-8", timeout: TEST_TIMEOUT_MS, env },
        );
        expect(config.status).toBe(0);
        // The shipped V2-native opencode.json is discovered and parsed: its
        // skills array entry shows up in the resolved config dump.
        expect(config.stdout).toContain(".aidlc/skills");
        // The service registers the location asynchronously after a run, so
        // the plugin probe retries briefly instead of racing it.
        let pluginList = "";
        for (let attempt = 0; attempt < 20; attempt++) {
          const plugins = spawnSync(
            OPENCODE2_BIN,
            ["plugin", "list"],
            { cwd: proj, encoding: "utf-8", timeout: TEST_TIMEOUT_MS, env },
          );
          pluginList = `${plugins.stdout ?? ""}\n${plugins.stderr ?? ""}`;
          if (pluginList.includes("aidlc-opencode2-adapter")) break;
          Bun.sleepSync(250);
        }
        expect(pluginList).toContain("aidlc-opencode2-adapter (active)");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    TEST_TIMEOUT_MS,
  );
});
