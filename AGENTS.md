# Agent instructions

brozzle is a self-hosted agent that designs, slices and queues 3D prints.

For how a studio, its devices and the public site fit together (pairing, remote access, accounts, the desktop app as a host), follow [t3code](https://github.com/pingdotgg/t3code) unless there is a reason not to, and say what the reason is.

## Source control

No pull requests. Commit straight to `main` and push it; one commit per logical change. Never force-push `main`.

Every push to `main` is a release. Cloudflare deploys the site and browser studio together. Changes to Docker inputs also publish `ghcr.io/peelar/brozzle:main`, which a running install gets when its owner [updates it](docs/server.md). Keep the input list in `.github/workflows/image.yml` in sync with `Dockerfile`. Watch CI after the push. If it fails, fix it or revert at once.

The Mac app releases itself too: `.github/workflows/desktop.yml` publishes a patch version with the commit titles as notes, and installed apps replace themselves within an hour. For a minor or major version, raise it in `desktop/package.json` and write its notes in `desktop/release-notes.md` in the same commit.

## Checks

The agent that makes a change tests it in full before handing it over or pushing it. Run every check below that covers the change, once, and the end-to-end tests unless the change can't affect them, such as docs only. After a rebase, repeat only the checks that the new commits or the conflicts touch. Fix what your change breaks. If a test also fails on `origin/main` without your change, report it instead of passing over it.

CI only runs `bun run check`, and no release waits for it. Keep it this small. A release waits for its build and signing, and for a test only where a later fix can't undo the damage: a print nobody started, designs lost from visitors' browsers, or a Mac app that can't update itself.

| Command, from the root | Covers |
|---|---|
| `bun run check` | Lint, formatting (`bun run format` fixes it), types, unused code and the quick tests |
| `bun run --cwd site test` | The landing page and STL download. `bun run --cwd infra test` adds the handoff to the browser studio, and needs `bun run cad` |
| `bun run --cwd web test:browser` | The built web app, phone and desktop. Phone and desktop run in parallel; `browser:phone` and `browser:desktop` run one. Tests of an engine are skipped until `bun run engines` or `bun run cad` installed it. `test:webkit` runs them in Safari's engine, one at a time because it needs the whole CPU |
| `bun run test` | Approving and starting prints, also across crashes, on simulated printers. Needs `solidcraft-cli`, `openssl` and `bun run engines -- slicer` |
| `bun run --cwd web build && bun run test:e2e` | End to end: the real studio in a browser, with a scripted AI and simulated printers. Needs `solidcraft-cli`, `openssl`, `espeak-ng`, `bun run engines` and Playwright's Chromium |

`bun run eval` is not a check. It has Claude Code design the same parts alone and in Brozzle, and grades both. Run it when a change is meant to make designs better or could make them worse: the agent's prompts and tools, or what it is told when a save fails a check. It spends the owner's Claude usage, so start with the one or two tasks the change is about, and ask before more trials or a larger model. [How to run and read it](docs/development.md#the-design-eval).

`.agents/setup` installs all of this in an orb, except what `bun run cad` builds.

Passing tests are not enough. Deliver irrefutable proof that what you built works: use it the way a person would, in a browser on a phone and a desktop width, and show screenshots of every state you changed and a video of every interaction.

## Rules

- Only a person starts a print, with the button on its approval card. No agent tool sends a file to a printer or starts a print. Features reach a printer only through `reach()` in `src/printers.ts`, and learn what its prints do only from `src/print-lifecycle.ts`.
- No tool may reach the printers' access codes or their file, `printers.json`. `test/boundaries.test.ts` checks this rule and the one above.
- A printer prints what it is sent, twice if it is sent twice. So a job is claimed on the disk before the command is sent, and never sent again. Run `bun run test` after any change to printing.
- Never start a print on a real printer from a test.
- This repository is public. No private addresses, host names, emails, keys or chat logs, in code, fixtures, screenshots or commit messages.
- Pages and buttons follow [these rules](docs/development.md#pages-and-buttons), in the app and the settings pages alike. Decide which action matters before adding a button next to another.
- Text in the app is plain first: it says what is happening or what a button does, and calls a thing what the rest of the app calls it. An empty, waiting or finished moment may have a short, dry line, such as “All ears.” or “Nobody’s in line.”, if it still informs on the hundredth reading. Approving or stopping a print, faults, sign-in, deleting and safety stay plain.
- Nothing may assume one particular home setup. What differs between installs is a setting with a default, listed in `docs/settings.md`.
