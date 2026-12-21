# pixelguard-mcp

A local MCP server that tells coding agents what is visually broken on a page, in as few
tokens as possible. Scope and schedule are in `birle_ik_ui_auditor_visual_diff_mcp_plan.md`.
This file is shared by Claude Code (imported from `CLAUDE.md`) and Antigravity CLI.

## Decisions that differ from the plan

- The package is `pixelguard-mcp` and its data folder is `.pixelguard/`. The plan still says
  `ui-eye` in places because it predates the name.

## Constraints

- Keep stdout for MCP protocol messages, because the stdio transport shares it and one stray
  `console.log` breaks the client connection. Log to stderr.
- Keep a tool's text result within 25 lines, worst issues first, and say how many were left
  out. Low token use is the reason to choose this over Playwright MCP.
- Return image file paths by default and base64 only on request, for the same reason.
- The server contacts only the URLs a caller passes in, plus what those pages load. "Nothing
  leaves your machine" is a public promise, so no telemetry or remote services.
- Stay at the four tools in the plan. A new one needs the owner's approval, because every
  extra tool costs context in each client session.

## Checking work

`npm run check` type-checks, builds and runs the tests against a real Chromium. On a new
machine, run `npx playwright install chromium` first.

## Research and written content

- Research goes in `docs/research/`, in Turkish. README and launch texts are in English.
- Give a direct source URL for each factual claim and mark what you could not confirm, because
  these claims end up in public copy that compares us with named products.
- Describe only features that work in the current code.
