# Development

[`AGENTS.md`](../AGENTS.md) lists the checks and the rules. [Run it from source](server.md#run-it-from-source) lists what the studio needs.

## Try it without a printer or account

Build the web app with `npm run build --prefix web`, run `node web/test/browser/fake-server.ts` and open the printed address in a browser, or in the Mac app with `--studio`. This simulator resets when stopped.

## The Mac app

Install the source prerequisites and build the web app, then run:

```sh
npm ci --prefix desktop
npm start --prefix desktop
```

To use an existing server for one launch, pass `--studio=https://studio.example.com` or set `BROZZLE_STUDIO_URL`. To package locally, install the engines with `npm run engines` and `npm run cad`, then run `npm run package --prefix desktop` on Apple silicon. The app is in `desktop/dist/Brozzle-darwin-arm64/`.

`npm run test --prefix desktop` checks a browser and the app on one studio, after the web build. Install Chromium with `npx --prefix web playwright install chromium` if needed and use `npm run engines -- solidcraft` to include the full editor check.

### Release

`.github/workflows/desktop.yml` publishes every release, as `AGENTS.md` says. To build the release ZIP on a Mac without publishing it, with Xcode Command Line Tools installed, run `npm run release:mac --prefix desktop`. It lands in `desktop/dist/v<version>/`, with the version in `desktop/package.json`, which lags behind the patch releases CI makes. Test the extracted app by setting `BROZZLE_DESKTOP_BINARY` to the absolute path of `Brozzle.app/Contents/MacOS/Brozzle` when running `npm test --prefix desktop`.

## Without a server

`npm run standalone` packs the web app into `standalone/`, for any static host at the root of an address. It opens, changes, slices and shares designs in the browser and keeps them there. It has no chat and no prints.

It needs the CAD engine, which `npm run cad` builds with Rust. The first build takes about a quarter of an hour. [Engines](engines.md) says why there is an engine of our own.

The optional [Alchemy v2 project](../infra/README.md) serves this browser-only app on Cloudflare. A self-hosted studio runs without a Cloudflare account.
