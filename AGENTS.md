# Agent instructions

brozzle is a self-hosted agent that designs, slices and queues 3D prints. Read `README.md` for what it does.

## Source control

No pull requests. Commit straight to `main` and push it; one commit per logical change. Never force-push `main`.

A push that passes CI is published as `ghcr.io/peelar/brozzle:main` and goes live on running installs within minutes. So run the checks below first, and watch CI after the push. If it fails, fix it or revert at once.

## Checks

| Command | Where | Covers |
|---|---|---|
| `npm run check` | root and `web/` | Types |
| `npm test` | `web/` | The web app's state |
| `npm run test:browser` | `web/` | The built web app, phone and desktop. Tests of an engine are skipped until `npm run engines` or `npm run cad` installed it. `BROWSER=webkit` runs them in Safari's engine |
| `node --env-file=.env.test --test test/*.test.ts` | root | Approving and starting prints, also across crashes. `test/bambuddy.ts` says how to make `.env.test` |

## Rules

- Only a person starts a print. The approval key (`BAMBUDDY_APPROVER_KEY`, or what `scripts/connect.ts` saved) is read and used in `src/print-job.ts` and nowhere else, and no tool may reach it or its file. Run the print tests after any change there.
- Never start a print on a real printer from a test.
- This repository is public. No private addresses, host names, emails, keys or chat logs, in code, fixtures, screenshots or commit messages.
- Nothing may assume one particular home setup. What differs between installs is a setting with a default, listed in `README.md`.
