// harness/opencode2/emit.ts — the OpenCode V2 per-shell emission plugin.
//
// The unified packager copies core/ → dist/opencode2/.aidlc/ and runs graph
// compile + runner-gen there, then calls this emit() for the .opencode/ shell
// — the ONLY dir OpenCode V2 itself reads:
//   - .opencode/agents/aidlc-*-agent.md — the 14 personas as native V2
//     subagents: core frontmatter with the `tier:` line projected to the
//     V2-native `model: provider/model#variant` key (model and variant
//     JOINED — V2 parses the fragment after `#` as the variant), plus an added
//     `mode: subagent` (so none registers as a primary agent), the ordered
//     `permissions:` rules denying nested `subagent` calls (V2's native
//     Ruleset shape, replacing V1's `permission: task: deny` map), and core
//     `maxTurns:` renamed to V2's native `steps:` key; body
//     token-substituted → .aidlc.
//   - .opencode/commands/aidlc.md — the user-invoked /aidlc entry (authored;
//     V2 discovers {command,commands}/**/*.md and replaces $ARGUMENTS).
//   - .opencode/plugins/aidlc-opencode2-adapter.ts — the hook adapter
//     (authored; V2 auto-discovers local plugins from .opencode/plugins/).
//
// WHY the engine is NOT inside .opencode/: same isolation rationale as the
// V1 distribution — the engine tree ships at .aidlc/, a dir the host never
// scans for plugin/config definitions; the shipped opencode.json registers
// `skills: [".aidlc/skills"]` for skill discovery there.
//
// V2 contract sources for the frontmatter shape (spike-verified against
// commit 4ef848ed48): ConfigAgent.Info (mode/steps/permissions),
// Permission.Ruleset (ordered {action, resource, effect}, last-match-wins),
// Model.Ref (parses "provider/id#variant" from a string).

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EmitContext } from "../../scripts/manifest-types.ts";
import {
  absorbReviewerKnowledge,
  injectDelegatedKnowledgePreflight,
} from "../../scripts/agent-knowledge.ts";
import { projectTier } from "../../core/tools/aidlc-tiers.ts";

// The V2 ConfigAgent.Info frontmatter keys (plus "variant", the one legacy key
// V2 still natively accepts). The config decoder routes an agent .md through
// the LEGACY V1 migration path when its frontmatter carries ANY other key
// (config/plugin/agent.ts: `legacy = keys.some((k) => !agentKeys.has(k))`),
// which would silently drop V2-native `steps`/`permissions` — so the emitted
// twin must carry ONLY these keys. Core-only keys (name, display_name,
// examples) are dropped: the agent id comes from the file name, and the
// conductor-side `.aidlc/agents/` twins retain the full core frontmatter.
const V2_NATIVE_AGENT_KEYS = new Set([
  "model",
  "variant",
  "mode",
  "steps",
  "permissions",
  "description",
  "request",
  "system",
  "hidden",
  "color",
  "disabled",
]);

// Rewrite a core persona .md into its V2-native subagent twin. The core
// `tier:` line becomes the JOINED `model: provider/model#variant` (V2 parses
// the `#` fragment as the variant — the V1 `variant:` key is joined here
// instead), a core `maxTurns:` cap is renamed to V2's native `steps:` key
// (per-agent turn cap; at the cap V2 forces a final text-only turn, so the
// persona's Turn Budget prose still carries the write-early instruction),
// and core's harness-neutral `disallowedTools: Task` denial becomes V2's
// ordered `permissions:` ruleset denying the nested `subagent` action.
function emitSubagentMd(raw: string, srcPath: string, tierCap: EmitContext["tierCap"]): string {
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) throw new Error(`${srcPath}: agent .md has no closed frontmatter block.`);
  const fm = m[1];
  const tierMatch = fm.match(/^tier:\s*(\S+)\s*$/m);
  if (!tierMatch) throw new Error(`${srcPath}: agent frontmatter has no tier: line.`);
  const disallowedMatch = fm.match(/^disallowedTools:\s*(.*?)\s*$/m);
  if (disallowedMatch && !/\bTask\b/i.test(disallowedMatch[1])) {
    throw new Error(
      `${srcPath}: opencode2 emission cannot project disallowedTools: ${disallowedMatch[1]}.`,
    );
  }
  const proj = projectTier(tierMatch[1], "opencode", tierCap); // throws on unknown tier
  const projection: string[] = [];
  // V2 joins model and variant into one `provider/model#variant` string.
  if (proj.model !== null) {
    projection.push(
      proj.variant !== null ? `model: ${proj.model}#${proj.variant}` : `model: ${proj.model}`,
    );
  }
  projection.push("mode: subagent");
  if (disallowedMatch) {
    projection.push(
      "permissions:",
      "  - action: subagent",
      '    resource: "*"',
      "    effect: deny",
    );
  }
  // Line-wise frontmatter rebuild, tracking the current top-level key so a
  // dropped key takes its indented children with it (an `examples:` block
  // must not leave dangling list items behind): replace the tier line with
  // the projected keys, rename maxTurns -> steps, drop disallowedTools and
  // every non-V2 key block, keep the rest (description, and any future
  // V2-native core key) verbatim.
  const out: string[] = [];
  let skipping: string | null = null;
  for (const line of fm.split(/\r?\n/)) {
    const top = line.match(/^([A-Za-z_][\w-]*):/);
    if (top) {
      const key = top[1];
      if (/^tier:/.test(line)) {
        skipping = null;
        out.push(...projection);
        continue;
      }
      if (/^maxTurns:\s*\d+\s*$/.test(line)) {
        skipping = null;
        out.push(`steps: ${line.replace(/^maxTurns:\s*(\d+)\s*$/, "$1")}`);
        continue;
      }
      if (key === "disallowedTools" || !V2_NATIVE_AGENT_KEYS.has(key)) {
        skipping = key;
        continue;
      }
      skipping = null;
    } else if (skipping !== null && (line.startsWith(" ") || line.startsWith("\t") || line === "")) {
      continue; // child (or blank line) of a dropped key
    }
    out.push(line);
  }
  const newFm = out.join("\n");
  return (
    raw
      .replace(m[0], () => `---\n${newFm}\n---\n`)
      // Keep persona prose consistent with the renamed frontmatter key: the
      // harness-neutral body cites its own cap as `maxTurns: <n>`; on this
      // roster that key is `steps: <n>`.
      .replace(/`maxTurns: (\d+)`/g, "`steps: $1`")
  );
}

function projectActiveMemoryReferences(raw: string): string {
  return raw
    .replaceAll("aidlc/spaces/<active-space>/memory/", "aidlc/spaces/default/memory/")
    .replaceAll(".aidlc/rules/aidlc-org.md", "aidlc/spaces/default/memory/org.md")
    .replaceAll(".aidlc/rules/aidlc-team.md", "aidlc/spaces/default/memory/team.md")
    .replaceAll(".aidlc/rules/aidlc-project.md", "aidlc/spaces/default/memory/project.md")
    .replaceAll(".aidlc/rules/", "aidlc/spaces/default/memory/");
}

function embedShippedEntrypoints(raw: string, distRoot: string): string {
  const marker = "/* @aidlc-shipped-entrypoints@ */ []";
  const entries = ["hooks", "tools"].flatMap((dir) =>
    readdirSync(join(distRoot, ".aidlc", dir), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map((entry) => `${dir}/${entry.name}`)
  ).sort();
  if (!raw.includes(marker)) {
    throw new Error("opencode2 adapter is missing its shipped-entrypoint emission marker.");
  }
  const rendered = JSON.stringify(entries, null, 2)
    .split("\n")
    .map((line, index) => index === 0 ? line : `  ${line}`)
    .join("\n");
  return raw.replace(
    marker,
    `/* @aidlc-shipped-entrypoints@ */ ${rendered}`,
  );
}

export default function emit(ctx: EmitContext): void {
  const { coreRoot, harnessRoot, distRoot, harnessDir, substituteToken, tierCap } = ctx;
  const SHELL = join(distRoot, ".opencode");
  const ACTIVE_MEMORY = join(distRoot, "aidlc", "spaces", "default", "memory");
  if (!existsSync(ACTIVE_MEMORY)) {
    throw new Error(`opencode2 emission requires the shipped memory tree at ${ACTIVE_MEMORY}.`);
  }

  const emissions: Array<{ path: string; content: () => string }> = [];

  // Persona subagents from core/agents/*.md (tier-projected, body → .aidlc).
  const agentsDir = join(coreRoot, "agents");
  for (const f of readdirSync(agentsDir).filter((x) => x.endsWith(".md")).sort()) {
    emissions.push({
      path: join(SHELL, "agents", f),
      content: () => {
        // Reviewer knowledge absorption (scripts/agent-knowledge.ts) on the
        // raw core text - this emission reads core/agents/*.md directly, so
        // the packager's transform (which absorbs for the .aidlc twins)
        // never runs on it.
        const agentName = f.replace(/\.md$/, "");
        const raw = injectDelegatedKnowledgePreflight(
          absorbReviewerKnowledge(
            readFileSync(join(agentsDir, f), "utf-8"),
            agentName,
            coreRoot,
          ),
          agentName,
          harnessDir,
        );
        const projected = substituteToken(
          emitSubagentMd(raw, join(agentsDir, f), tierCap),
        );
        return projectActiveMemoryReferences(projected);
      },
    });
    // The conductor reads this core-projected copy for inline persona framing.
    // It needs the same valid method path as the native subagent twin.
    const inlinePath = join(distRoot, ".aidlc", "agents", f);
    emissions.push({
      path: inlinePath,
      content: () => projectActiveMemoryReferences(readFileSync(inlinePath, "utf-8")),
    });
  }

  // Authored shell surfaces, copied with token substitution on the .md.
  emissions.push({
    path: join(SHELL, "commands", "aidlc.md"),
    content: () => substituteToken(readFileSync(join(harnessRoot, "commands", "aidlc.md"), "utf-8")),
  });
  emissions.push({
    path: join(SHELL, "plugins", "aidlc-opencode2-adapter.ts"),
    content: () =>
      embedShippedEntrypoints(
        readFileSync(join(harnessRoot, "plugins", "aidlc-opencode2-adapter.ts"), "utf-8"),
        distRoot,
      ),
  });

  // Clean-sweep the shell so a removed persona/command cannot linger. In
  // --check mode the packager supplies an isolated distRoot, then compares the
  // complete generated tree with the committed distribution.
  rmSync(SHELL, { recursive: true, force: true });
  for (const { path, content } of emissions) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content(), "utf-8");
  }
}
