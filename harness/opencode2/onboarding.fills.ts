// harness/opencode2/onboarding.fills.ts — the OpenCode V2 (opencode2)
// onboarding-doc fills. Rendered with core/templates/onboarding.md by
// scripts/onboarding.ts into dist/opencode2/AGENTS.md (project root —
// opencode2 auto-reads it as its primary rules file). {{HARNESS_DIR}} →
// .aidlc is applied by the packager transform afterwards.

import type { OnboardingFills } from "../../scripts/onboarding.ts";

const fills: OnboardingFills = {
  invoke: "/aidlc",
  slots: {
    title_block: `# Project Name <!-- Replace with your project name -->

This project uses AI-DLC (AI-Driven Development Life Cycle) for structured development, running on the **opencode2 harness** (the OpenCode V2 beta). The workspace shell ships in \`.aidlc/\` (no setup command); describe what you want to build and it sets up the workflow for you. Run \`/aidlc\` followed by a scope or project description to begin. Run \`/aidlc --doctor\` to validate your setup, \`/aidlc --version\` to print the framework version, \`/aidlc --stage <slug>\` to jump to a specific stage, \`/aidlc --phase <name>\` to jump to a phase, \`/aidlc --depth <level>\` to override depth, \`/aidlc --test-strategy <level>\` to override test volume, \`/aidlc --review <class>\` to cap stage reviews (adversarial, advisory, none). Run \`/aidlc compose "<task>"\` to get a plan tailored to that task (works up front, from a scan report via \`--report <path>\`, and mid-workflow to re-shape the pending stages - every proposal stops at an approve/edit/reject gate).`,

    prereq_bullets: `- **opencode2 (the OpenCode V2 beta binary)**: a SEPARATE binary from the stable \`opencode\` (V1) CLI; the two can coexist but their project installs cannot be overlaid. This distribution was verified against the 2026-08-29 beta build (\`opencode2 --version\`). The V2 plugin hook surface this install relies on (session \`prompt\`/\`context\` hooks, \`tool.execute.before\`/\`after\` hooks, the durable \`session.execution.succeeded\` event, advisory \`session.compaction.started\`) is beta API and may keep changing - run \`/aidlc --doctor\` after upgrading the binary.
- **bun**: Required for the CLI tools and hook scripts (tracking progress, writing the decision log, deciding what runs next). Install via \`curl -fsSL https://bun.sh/install | bash\`. \`bun\` must be on your PATH for the shells opencode2 spawns; the AIDLC adapter plugin also probes \`~/.bun/bin/bun\` directly.
- **Model/provider**: the shipped \`opencode.json\` pins no model — your global opencode2 configuration (\`~/.config/opencode2/opencode.json\`) supplies the default. Tiered personas pin \`amazon-bedrock/global.anthropic.claude-sonnet-4-6\`; override per agent under \`agent:\` in the project \`opencode.json\` if your provider differs.
- **Permissions**: the shipped project \`opencode.json\` uses OpenCode V2's ordered permission rules (last match wins): every shell command prompts, then single invocations of the packaged \`.aidlc/tools/*\` and \`.aidlc/hooks/*\` entrypoints are allowed; all edits are allowed, then edits under \`.aidlc/tools/\` and \`.aidlc/hooks/\` prompt; the shipped AIDLC skills (\`aidlc\`, \`aidlc-*\`) are allowed to activate. The adapter additionally rejects unshipped filenames, chaining, redirection, expansion, and command substitution - a config glob alone cannot prove those. There is no blanket shell trust. In \`opencode2 run\` non-interactive sessions, pass \`--auto\` only if you accept auto-approval of the remaining prompts; prefer interactive sessions for gated workflows.`,

    prereq_bullets_tail: "",

    agents_note: `On opencode2 each expert role is a native subagent (\`mode: subagent\` in each \`.opencode/agents/aidlc-<role>-agent.md\`); the \`/aidlc\` session takes on those roles itself for most stages and hands work off via the \`subagent\` tool for the two delegated stages (2.1, 3.5).`,

    structure_extra: "",

    guide_pointer: `The opencode2-specific guide (install, what differs, verification, known V2 beta degradations) is \`docs/guide/harnesses/opencode2.md\`.`,

    sections_before_resumption: `## What's different on this harness

This is the same AI-DLC core that ships to every harness: the same ordered steps, the same approval gates, and the same written record of what was decided, rendered onto the OpenCode V2 beta. On opencode2:

- Approval gates and questions render as **numbered prose options**; the questions FILE with \`[Answer]:\` tags remains the source of truth. (OpenCode V2 ships a structured \`question\` tool, but this install does not use it - non-interactive runs cancel it, and the file is authoritative anyway.)
- Hooks ride the **AIDLC adapter plugin** (\`.opencode/plugins/aidlc-opencode2-adapter.ts\`, a dependency-free V2 local plugin): reviewer read-scope enforcement and the AIDLC shell-command boundary run before tools; audit and sensors cover write, edit, and patch; stage-graph rebuilds, human-turn recording, and advisory pre-compaction state validation run from the matching V2 moments.
- The forwarding-loop enforcement rides the durable **\`session.execution.succeeded\`** event and re-engages the loop by **injecting a nudge prompt** (\`delivery: steer\`) - advisory, not blocking; a chatting or pausing human is released by the hook's interactive cap.
- The AI-DLC method (\`aidlc/spaces/<space>/memory/*.md\`) reaches ambient context through the adapter's **session \`context\` hook**, which re-reads the \`aidlc/active-space\` cursor before every model dispatch - both the main session and every subagent. \`/aidlc space <name>\` switches spaces instantly with no config rewrite (the V1 \`instructions\` glob is not used: V2 accepts the key but never resolves it into context).
- There is **no statusline** and **no welcome message**; use \`/aidlc --status\` and the progress lines at gates.
- Construction swarm runs as **subagent-tool fan-out only** (\`AIDLC_USE_SWARM=1\` is a loud no-op).
- There is **no todo tool** on this beta build, so workflow-state sync never rides a todo transition - it is conductor-owned throughout (the engine's \`report\` step dispatches every transition).
- Session-end audit events (\`SESSION_ENDED\`) are not emitted - the V2 beta has no session-end hook moment; pre-compaction validation is **advisory only** (observed via \`session.compaction.started\`; there is no blocking PreCompact equivalent).
- **MCP servers**: none ship (configure your own under \`mcp\` in \`opencode.json\` if needed).
- A workflow's \`aidlc/\` workspace tree is harness-neutral: a project can move between harness installs (supported but untested — keep the trees in sync via the framework's packaging if you do this).
`,

    sections_after_resumption: "",

    gitignore_extra: "",
  },
};

export default fills;
