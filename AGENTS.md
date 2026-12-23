# Agent instructions

brozzle is a self-hosted agent that designs, slices and queues 3D prints. Read `README.md` for what it does, and `docs/` for how to set it up and develop it.

For how a studio, its devices and the public site fit together (pairing, remote access, accounts, the desktop app as a host), follow [t3code](https://github.com/pingdotgg/t3code) unless there is a reason not to, and say what the reason is.

## Source control

No pull requests. Commit straight to `main` and push it; one commit per logical change. Never force-push `main`.

After CI passes, Cloudflare deploys the site and browser studio together. Changes to Docker inputs also publish `ghcr.io/peelar/brozzle:main` and go live on running installs within minutes. Keep the input list in `.github/workflows/image.yml` in sync with `Dockerfile`. Run the checks below first, and watch CI after the push. If it fails, fix it or revert at once.

The Mac app releases itself too: `.github/workflows/desktop.yml` publishes a patch version with the commit titles as notes, and installed apps replace themselves within an hour. For a minor or major version, raise it in `desktop/package.json` and write its notes in `desktop/release-notes.md` in the same commit.

## Checks

CI and the pre-commit hook only run `bun run check`. Run the checks that cover your change yourself before you push; CI won't catch the rest. Keep CI this small: don't add slow or broad test jobs to it.

Run the end-to-end tests before every push to `main`, unless the change can't affect them, such as docs only. Fix what your change breaks. If a test also fails on `origin/main` without your change, report it instead of passing over it.

| Command | Where | Covers |
|---|---|---|
| `bun run check` | root | Lint, formatting (`bun run format` fixes it), types, unused code, and the quick tests, among them `test/boundaries.test.ts` and `test/docs.test.ts`. `package.json` lists them |
| `bun run test` | `site/` | The landing page and STL download without studio engines. Run `bun run test` in `infra/` to include the handoff to the browser studio |
| `bun run test:browser` | `web/` | The built web app, phone and desktop. Tests of an engine are skipped until `bun run engines` or `bun run cad` installed it. `BROWSER=webkit` runs them in Safari's engine |
| `bun run test` | root | Approving and starting prints, also across crashes, on simulated printers (`test/printer.ts`). Needs `solidcraft-cli`, `openssl` and `bun run engines -- slicer` |
| `bun run --cwd web build && bun run test:e2e` | root | End to end: the real studio in a browser, with a scripted AI and simulated printers. They test the last web build, so build first. Needs `solidcraft-cli`, `openssl`, `espeak-ng`, `bun run engines` and Playwright's Chromium, which `.agents/setup` installs in an orb |

Passing tests are not enough. Deliver irrefutable proof that what you built works: use it the way a person would, in a browser on a phone and a desktop width, and show screenshots of every state you changed and a video of every interaction. In an orb, `amp orb services ensure` serves the web app with a made-up studio (`simulator`) and a real one (`studio`).

## Rules

- Only a person starts a print, with the button on its approval card. Features reach a printer only through `reach()` in `src/printers.ts`, and learn what its prints do only from `src/print-lifecycle.ts`. No agent tool sends a file to a printer or starts a print: `reach().sendFile` and `reach().startPrint` are called only in `src/lan-print.ts`, for the job a person approved.
- The printers' access codes (`printers.json`) are read only in `src/printers.ts`, and no tool may reach them or their file. `test/boundaries.test.ts` checks this.
- A printer prints what it is sent, twice if it is sent twice. So a job is claimed on the disk before the command is sent, and never sent again. Run the print tests after any change to these files.
- Never start a print on a real printer from a test.
- This repository is public. No private addresses, host names, emails, keys or chat logs, in code, fixtures, screenshots or commit messages.
- Buttons use the levels in `web/src/buttons.css`, in the app and the settings pages alike, and pages follow the rules in [Pages and buttons](docs/development.md#pages-and-buttons): one primary per screen, first in its group, a header with the way back and the title, and empty states with at most one way on. Decide which action matters before adding a button next to another.
- Nothing may assume one particular home setup. What differs between installs is a setting with a default, listed in `docs/settings.md`. `test/docs.test.ts` checks that list, and the other facts the docs copy from code.
