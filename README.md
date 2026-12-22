# layout-diff-mcp

A local MCP server that tells coding agents what is visually broken on a page, in as few tokens
as possible.

An agent that edits CSS cannot see the result. This server opens the page in Chromium, checks it,
compares it with how it looked before, and answers in at most 25 lines of JSON that name the
elements to fix.

![An agent widens two pricing cards, audit_ui reports that the page is 286px wider than a phone screen, the agent lets the cards wrap, and the next checks are clean.](docs/demo.gif)

*The steps are scripted. The tool results are real, shortened to fit.*

## Tools

| Tool | What it does |
| --- | --- |
| `audit_ui` | Finds horizontal overflow and its cause, broken images, JavaScript and console errors, failed requests, accessibility problems and small tap targets. |
| `save_baseline` | Saves full-page screenshots before a change. |
| `visual_diff` | Compares the page with a baseline, another address or a design image. Names the elements that changed and how far the content below them moved. |
| `capture_element` | Saves a picture of one element instead of the whole page. |

Pages are checked at 390x844 and 1440x900 unless the agent asks for other sizes;
`capture_element` uses 1440x900.

## Setup

You need Node.js 20.9 or later.

**Claude Code**

```bash
claude mcp add layout-diff -- npx -y layout-diff-mcp
```

**Cursor**, in `.cursor/mcp.json` in your project:

```json
{
  "mcpServers": {
    "layout-diff": {
      "command": "npx",
      "args": ["-y", "layout-diff-mcp"],
      "env": { "LAYOUT_DIFF_PROJECT_DIR": "${workspaceFolder}" }
    }
  }
}
```

**Other clients** that start local MCP servers can run `npx -y layout-diff-mcp`. Set
`LAYOUT_DIFF_PROJECT_DIR` to your project folder if the client starts servers somewhere else.

The server uses Playwright's Chromium. If it is missing, the first tool call fails with the exact
command that installs it, which your agent can run.

Screenshots go to `.layout-diff/` in your project, so add that folder to `.gitignore`.

## Example

Start your site, then ask your agent for something like:

> Save a baseline of http://localhost:3000/pricing, make the plan cards wider, then check that
> nothing else broke.

After the change, `audit_ui` reports that the cards no longer fit on a phone:

```json
{"status":"issues","critical":2,"warning":0,"omitted":0,"issues":[
{"severity":"critical","type":"horizontal-overflow","detail":"page is 402px wider than the screen: div.plan:nth-of-type(2) (+402px), div.plan:nth-of-type(1) (+8px)","viewports":["mobile"]},
{"severity":"critical","type":"broken-image","detail":"img http://localhost:3000/logo.png","viewports":["mobile","desktop"]}
]}
```

`visual_diff` shows what changed on the desktop. Content that only moved down is reported once,
as a shift, instead of as a change to everything below:

```json
{"status":"changed","identical":[],"changed":[
{"viewport":"desktop","diffPercent":0.718,"changedPixels":9552,"shift":"content from y=294 moved 24px down, starting in section.plans","regionCount":3,"image":"/your/project/.layout-diff/diffs/pricing-desktop.png","regions":[
{"element":"section.plans","box":[21,158,771,160],"pixels":9182},
{"element":"div.plan:nth-of-type(2) > h2","box":[445,212,36,17],"pixels":192},
{"element":"div.plan:nth-of-type(2) > p","box":[445,257,69,12],"pixels":178}]}
]}
```

Tools return file paths. An agent that wants to look at a picture can open the file, or set
`includeImage` on `visual_diff` and `capture_element`.

## Privacy

Everything runs on your machine, without an account or telemetry. The server only opens the
addresses your agent passes in, and those pages load what they always load.

## Limits

- Pages behind a login are not supported yet, because every check starts with a fresh browser
  session.
- If only one of several columns moves, its content is reported as changed, not as shifted.
- Design images are scaled to the page width and compared without following shifts.
- Use `mask` for content that changes on every load, such as dates or ads.
- Automatic accessibility checks find only some of the problems, so passing them does not make a
  page accessible.

## Development

```bash
npm install
npx playwright install chromium
npm run check
```

`npm run check` builds the server and runs the tests in a real browser.

## License

[MIT](LICENSE)
