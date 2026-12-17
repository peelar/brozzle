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

CI releases patch versions by itself, as `AGENTS.md` says. To build one by hand, with Xcode Command Line Tools installed, run `npm run release:mac --prefix desktop` on macOS. It creates `brozzle-macos-arm64.zip` and its SHA-256 checksum in `desktop/dist/v<version>/`, using the version in `desktop/package.json`. The ZIP preserves the ad-hoc signature and the app bundle's symlinks. The build checks the Node and SolidCraft downloads against pinned SHA-256 digests and installs the server's production dependencies from the root lockfile. Test the extracted app by setting `BROZZLE_DESKTOP_BINARY` to the absolute path of `Brozzle.app/Contents/MacOS/Brozzle` when running `npm test --prefix desktop`.

Attach the ZIP and its checksum to the versioned GitHub release. Keep the asset filename `brozzle-macos-arm64.zip` so the studio can link directly to the latest download.

## Without a server

`npm run standalone` packs the web app into `standalone/`, for any static host at the root of an address. It opens, changes, slices and shares designs in the browser and keeps them there. It has no chat and no prints.

It needs the CAD engine, which `npm run cad` builds with Rust. The first build takes about 15 minutes. [Engines](engines.md) says why there is an engine of our own.

The optional [Alchemy v2 project](../infra/README.md) serves this browser-only app on Cloudflare. A self-hosted studio runs without a Cloudflare account.
