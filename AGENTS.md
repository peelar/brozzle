# Agent instructions

brozzle is a self-hosted agent that designs, slices and queues 3D prints. Read `README.md` for what it does, and `docs/` for how to set it up and develop it.

For how a studio, its devices and the public site fit together (pairing, remote access, accounts, the desktop app as a host), follow [t3code](https://github.com/pingdotgg/t3code) unless there is a reason not to, and say what the reason is.

## Source control

No pull requests. Commit straight to `main` and push it; one commit per logical change. Never force-push `main`.

A push that passes CI is published as `ghcr.io/peelar/brozzle:main` and goes live on running installs within minutes. So run the checks below first, and watch CI after the push. If it fails, fix it or revert at once.

The Mac app releases itself too: `.github/workflows/desktop.yml` publishes a patch version with the commit titles as notes, and installed apps replace themselves within an hour. For a minor or major version, raise it in `desktop/package.json` and write its notes in `desktop/release-notes.md` in the same commit.

## Checks

CI and the pre-commit hook only run `npm run check`. Run the checks that cover your change yourself before you push; CI won't catch the rest.

| Command | Where | Covers |
|---|---|---|
| `npm run check` | root | Lint, formatting (`npm run format` fixes it), types, unused code, and the quick tests, among them `test/boundaries.test.ts` and `test/docs.test.ts`. `package.json` lists them |
| `npm run test:browser` | `web/` | The built web app, phone and desktop. Tests of an engine are skipped until `npm run engines` or `npm run cad` installed it. `BROWSER=webkit` runs them in Safari's engine |
| `node --env-file=.env.test --test test/*.test.ts` | root | Approving and starting prints, also across crashes, on simulated printers (`test/printer.ts`) and through Bambuddy. `test/bambuddy.ts` says how to make `.env.test`. Without it (`npm test`), the Bambuddy tests are skipped. Needs `solidcraft-cli`, `openssl` and `npm run engines -- slicer` |

Passing tests are not enough. Deliver irrefutable proof that what you built works: use it the way a person would, in a browser on a phone and a desktop width, and show screenshots of every state you changed and a video of every interaction. In an orb, `amp orb services ensure` serves the web app with a made-up studio (`simulator`) and a real one (`studio`).

## Rules

- Only a person starts a print. The approval key (`BAMBUDDY_APPROVER_KEY`, or what `scripts/connect.ts` saved) is read and used in `src/print-job.ts` and nowhere else, and no tool may reach it or its file.
- The same goes for the printers' access codes (`printers.json`), which only `src/printers.ts` reads, and for `sendFile` and `startPrint`, which only `src/lan-print.ts` calls. `test/boundaries.test.ts` checks this.
- A printer prints what it is sent, twice if it is sent twice. So a job is claimed on the disk before the command is sent, and never sent again. Run the print tests after any change to these files.
- Never start a print on a real printer from a test.
- This repository is public. No private addresses, host names, emails, keys or chat logs, in code, fixtures, screenshots or commit messages.
- Buttons use the levels in `web/src/buttons.css`, in the app and the settings pages alike: at most one primary per group, first, then bordered secondaries, then text buttons. Decide which action matters before adding a button next to another.
- Nothing may assume one particular home setup. What differs between installs is a setting with a default, listed in `docs/settings.md`. `test/docs.test.ts` checks that list, and the other facts the docs copy from code.
