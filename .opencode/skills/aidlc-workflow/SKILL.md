---
name: "aidlc-workflow"
description: "AI-DLC (AI-Driven Development Life Cycle) adaptive workflow for software development"
---

# AI-DLC Workflow

When the user invokes AI-DLC (e.g., by starting a request with "Using AI-DLC, ..."), read and follow the AI-DLC core workflow to start the process.

## Rule Details Location

The AI-DLC rule detail files are located in `.aidlc-rule-details/` at the project root. All file references below are relative to that directory.

## Loading the Core Workflow

Read `.aidlc-rule-details/aws-aidlc-rules/core-workflow.md` and follow its instructions to begin the AI-DLC workflow. The core workflow will direct you to load additional rule detail files as needed from the `.aidlc-rule-details/` directory.

## Key Phases

The AI-DLC workflow follows three phases:

1. **Inception** — Determine WHAT to build and WHY (requirements, design, planning)
2. **Construction** — Determine HOW to build it (code generation, testing)
3. **Operations** — Deployment and monitoring (placeholder for future expansion)

## Important Rules

- Always load common rules at workflow start from `common/`
- Follow the adaptive workflow principle — only execute stages that add value
- Present structured questions to the user and wait for explicit approval at each stage
- Maintain a complete audit trail in `aidlc-docs/audit.md`
- Validate all content before file creation per `common/content-validation.md`
