// harness/opencode2/manifest.ts — the OpenCode V2 (opencode2) distribution row.
//
// Projects the harness-neutral core/ tree into dist/opencode2/.aidlc/ and
// defers every V2-native surface to emit.ts (the .opencode/ shell: subagent
// .md files with V2 frontmatter, the /aidlc command, the hook-adapter plugin).
// Verified against the opencode2 beta (commit 4ef848ed48 /
// v0.0.0-mcoffin.local-202608292133) via the contract spike — see
// spike-findings.md.
//
// opencode2 vs the stable opencode (V1) distribution — alternative installs,
// never overlaid (both own .aidlc/, .opencode/, opencode.json, AGENTS.md):
//   - token → .aidlc, NOT .opencode. Same engine-isolation rationale as V1:
//     the engine tree ships at .aidlc/, and the shipped opencode.json
//     registers `skills: [".aidlc/skills"]` (the V2-native skills array) so
//     skills are discovered there.
//   - .opencode/ carries ONLY natively-consumed emissions (emit.ts): the 14
//     persona subagents (.opencode/agents/*.md, V2 frontmatter: joined
//     `model: provider/model#variant`, `mode: subagent`, `steps:`, ordered
//     `permissions` denying nested subagent), the /aidlc command
//     (.opencode/commands/aidlc.md), and the hook-adapter plugin
//     (.opencode/plugins/aidlc-opencode2-adapter.ts, a dependency-free V2
//     Promise plugin mapping V2 hook moments onto the core hook bodies in
//     .aidlc/hooks/).
//   - Active memory does NOT ride the V1 `instructions` glob (V2 accepts the
//     key but never resolves it into model context). The adapter's session
//     `context` hook loads aidlc/spaces/<active-space>/memory/**/*.md per
//     model dispatch — so the shipped opencode.json emits NO instructions
//     key at all.
//   - opencode2 auto-reads the project-root AGENTS.md (its primary rules
//     file), the same skeleton + fills mechanism as the other harnesses.

import type { HarnessManifest } from "../../scripts/manifest-types.ts";
import onboardingFills from "./onboarding.fills.ts";
import emit from "./emit.ts";

const manifest: HarnessManifest = {
  name: "opencode2",
  harnessDir: ".aidlc",
  orchestratorSkillPath: ".aidlc/skills/aidlc/SKILL.md",
  tierFlavor: "opencode",

  // Same core projection as the V1 opencode distribution, into .aidlc/. The
  // persona .md files ARE core (the conductor adopts them inline from
  // .aidlc/agents/); the V2-native subagent copies in .opencode/agents/ are
  // emitted by emit.ts.
  coreDirs: [
    { src: "tools", dst: "tools" },
    { src: "aidlc-common", dst: "aidlc-common" },
    { src: "knowledge", dst: "knowledge" },
    { src: "sensors", dst: "sensors" },
    { src: "scopes", dst: "scopes" },
    { src: "agents", dst: "agents" },
    { src: "hooks", dst: "hooks" },
    { src: "skills/aidlc-session-cost", dst: "skills/aidlc-session-cost" },
    { src: "skills/aidlc-replay", dst: "skills/aidlc-replay" },
    { src: "skills/aidlc-outcomes-pack", dst: "skills/aidlc-outcomes-pack" },
    { src: "skills/aidlc-knowledge", dst: "skills/aidlc-knowledge" },
  ],

  harnessFiles: [
    // The orchestrator skill, inside .aidlc/skills/ (discovered via the
    // opencode.json skills array, like every generated runner).
    { src: "skills/aidlc/SKILL.md", dst: "skills/aidlc/SKILL.md" },
    { src: "skills/aidlc/question-rendering.md", dst: "skills/aidlc/question-rendering.md" },
    // Project config at the dist ROOT (opencode2 reads ./opencode.json): the
    // V2-native skills array plus the ordered bun tool-command permissions.
    // NO `instructions` key: V2 never resolves it into model context; active
    // memory is the adapter's context hook (see the header comment).
    { src: "opencode.json", dst: "opencode.json", projectRoot: true },
    { src: "dot-gitignore", dst: ".gitignore", projectRoot: true },
  ],

  // AGENTS.md at the project root — opencode2 auto-reads it (its primary
  // rules file), the same skeleton + fills mechanism as Kiro/Claude.
  onboarding: { dst: "AGENTS.md", projectRoot: true, fills: onboardingFills },

  // .aidlc/ is AIDLC's own dir; core's rules/ name has nothing to collide with.
  rulesRename: null,

  emit,

  // Host plugin projection: V2's host plugin surface is a loadable local
  // plugin directory (an entrypoint index.ts auto-discovered from
  // .opencode/plugins/), so the projection kind is "opencode2" — the emitted
  // package's setup() runs the idempotent compose hook against
  // ctx.location.directory (a real V2 plugin, not a V1 hooks.json fiction).
  plugin: {
    manifestDir: ".opencode2-plugin",
    kind: "opencode2",
    installRoots: [".opencode"],
  },
};

export default manifest;
