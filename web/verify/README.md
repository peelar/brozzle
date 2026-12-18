# Checking browser CAD

Run from the repository root with Node 24 and the web dependencies installed.
Use the same machine and browser version for both revisions, one run at a time.
Close other builds first. No printer or account is used.

```sh
(cd web && npx playwright install chromium webkit && npm run test:browser)
node --test web/verify/geometry.test.mjs
npm run engines -- solidcraft
node web/verify/run.mjs reference chromium
node web/verify/run.mjs reference webkit
```

For the worker, run `npm run cad` first. Both need the CAD engine it builds. Redirect stdout to keep the machine-readable report.

```sh
node --test web/verify/sharing.test.mjs
node web/verify/run.mjs worker chromium
node web/verify/run.mjs worker webkit
```

- The browser suite runs the studio and standalone flows against a fake server,
  including sending real files through chat and checking the bytes.
- The reference run checks fixtures in the installed SolidCraft editor, in a
  phone-sized frame.
- The worker run checks the STL bytes after import, save, reopen and edits, and
  times them against the targets in `run.mjs`. `geometry.mjs` holds the
  fixtures' expected sizes and tolerances.

On failure, retain the report, isolate the failing format or slow operation,
add a regression fixture if needed, fix and rerun both browsers. Repeat slow
runs on an idle machine before attributing a regression to a revision. The test
does not measure physical phone performance, UI paint time, network downloads,
slicing, or printer behavior. Verify those separately.

The manual **Browser engines** workflow (`.github/workflows/browser-engines.yml`)
runs these checks on freshly built engines without publishing anything.
