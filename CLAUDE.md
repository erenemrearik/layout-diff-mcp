@AGENTS.md

## Working with Gemini

Gemini runs through Antigravity CLI (`agy`; there is no `gemini` command here). Claude owns
the code, tests, reviews and commits, so that one agent is accountable for what ships. Gemini
takes web research, competitor and documentation checks, and first drafts of the README and
launch texts. It can also give a second opinion on a design, as text rather than edits.

Run it from the repo root, in the background, with one output file per task:

```bash
agy --mode auto --model gemini-4-neon-high --print-timeout 8m -p "<task>" </dev/null
```

- It starts without this conversation and does not read `CLAUDE.md`, only `AGENTS.md`. Put the
  goal, the output file and the length limit in the prompt, and say to change nothing else.
- Independent tasks can run in parallel if they write to different files.
- Give each task one question. A broad one can reach the time limit, and then `agy` exits with
  code 3 and may leave no file, so check the exit code and that the file exists.
- Before relying on a result, open the sources behind the claims that matter and check that
  only the expected file changed. Its drafts are input, not verified facts.
- Leave out `--dangerously-skip-permissions`: these tasks read untrusted web pages, and
  `--mode auto` was enough for searching and writing files.

## Commits and releases

- **Keep history clean.** Skip automated tool trailers (`Co-Authored-By` bots,
  "Generated with ..." banners) in commit messages and code comments. Every commit should
  read as a concise technical change owned by the author. (Optional local check:
  `git config core.hooksPath .githooks`.)
- The owner runs `npm publish` and posts launch texts, because neither can be taken back.
