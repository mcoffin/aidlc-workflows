// aidlc-test-pro — AIDLC plugin entrypoint for OpenCode V2 (GENERATED;
// edit plugins/test-pro/ in the AIDLC framework repo, not this file).
//
// OpenCode V2 auto-discovers this local plugin from .opencode/plugins/.
// setup() runs the plugin's idempotent compose hook (hooks/compose.ts), which
// copies the plugin's stages/scopes/agents/knowledge/sensors with
// {{HARNESS_DIR}} substitution, merges contributions, and recompiles the
// stage graph — short-circuiting when nothing changed. setup() awaits the
// compose child so the host never dispatches a session against a partially
// composed .aidlc tree. A compose failure is still advisory: it is logged
// (the hook also writes a degraded drop to the hooks-health dir surfaced by
// /aidlc --doctor) and never crashes the host.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = "hooks/compose.ts";
const HARNESS_LEAF = ".aidlc";
const HARNESS_NAME = "opencode2";

function bunBin() {
  const home = join(homedir(), ".bun", "bin", "bun");
  if (existsSync(home)) return home;
  return "bun";
}

export default {
  id: "aidlc-plugin-test-pro",
  async setup(ctx) {
    const projectDir = ctx.location.directory;
    const pluginRoot = dirname(fileURLToPath(import.meta.url));
    try {
      await new Promise((done) => {
        const child = spawn(bunBin(), [join(pluginRoot, HOOK)], {
          cwd: projectDir,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            AIDLC_PROJECT_DIR: projectDir,
            CLAUDE_PROJECT_DIR: projectDir,
            AIDLC_PLUGIN_ROOT: pluginRoot,
            AIDLC_HARNESS_DIR: HARNESS_LEAF,
            AIDLC_HARNESS_NAME: HARNESS_NAME,
          },
        });
        let err = "";
        child.stderr?.on("data", (d) => {
          err += String(d);
        });
        child.on("error", (error) => {
          console.error("[aidlc-test-pro] compose hook could not start:", error);
          done();
        });
        child.on("close", (code) => {
          if (code !== 0) {
            console.error(
              "[aidlc-test-pro] compose hook exited " + code + (err ? ": " + err.trim() : ""),
            );
          }
          done();
        });
      });
    } catch (error) {
      console.error("[aidlc-test-pro] compose hook could not start:", error);
    }
  },
};
