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
- The reference run uses the installed SolidCraft editor, WebGL and a phone-sized
  frame. It checks the plate's solid volume and STL export acknowledgement.
- The worker run reads the actual STL bytes after import, save/reopen and edits.
  A missing format, wrong geometry, worker error or incomplete run fails the check.
  STEP and STP share one file. The worker receives each extension separately.
- The block is 30 × 20 × 10 mm. The editable plate has a 6 mm through-hole
  centered at (7, 8). Both are synthetic SolidCraft 0.63.0 exports. Allow 0.01 mm
  per dimension and 0.1% signed-volume error for tessellation.
- Timings are milliseconds. After one warmup, 20 changes vary the plate span
  from 31 to 35 mm. Measure edit and STL export independently and together.
  Worker targets are five seconds for local initialization and 250 ms at the
  95th percentile for edit plus export. These are provisional targets for a
  small part. The reference editor reports timings without enforcing worker limits.

On failure, retain the report, isolate the failing format or slow operation,
add a regression fixture if needed, fix and rerun both browsers. Repeat slow
runs on an idle machine before attributing a regression to a revision. The test
does not measure physical phone performance, UI paint time, network downloads,
slicing, or printer behavior. Verify those separately.

The manual **Browser engines** workflow builds the pinned engines from scratch,
checks the worker in both browsers, saves both JSON reports and runs the app
flows. It does not publish an image or a website.
