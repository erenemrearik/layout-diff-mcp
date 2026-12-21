# layout-diff-mcp

A local MCP server that tells coding agents what is visually broken on a page, in as few
tokens as possible.

## Constraints

- Keep stdout for MCP protocol messages, because the stdio transport shares it and one stray
  `console.log` breaks the client connection. Log to stderr.
- Keep a tool's text result within 25 lines, worst issues first, and say how many were left
  out. Low token use is the reason to choose this over Playwright MCP.
- Return image file paths by default and base64 only on request, for the same reason.
- The server contacts only the URLs a caller passes in, plus what those pages load. "Nothing
  leaves your machine" is a public promise, so no telemetry or remote services.
- Stay at four tools: `audit_ui`, `save_baseline`, `visual_diff` and `capture_element`. A new
  one needs the owner's approval, because every extra tool costs context in each session.

## Checking work

`npm run check` type-checks, builds and runs the tests against a real Chromium. On a new
machine, run `npx playwright install chromium` first.

## Written content

- README and release texts are in English and describe only what works in the current code.
- Claims about other products need a source, because they are easy to get wrong and age quickly.
