# Development

[`AGENTS.md`](../AGENTS.md) lists the checks and the rules. [Run it from source](server.md#run-it-from-source) lists what the studio needs.

## Try it without a printer or account

Build the web app with `npm run build --prefix web`, run `node web/test/browser/fake-server.ts` and open the printed address in a browser, or in the Mac app with `--studio`. This simulator resets when stopped.

## Pages and buttons

Every page of the app and the settings pages follows these rules. The button levels themselves are in [`web/src/buttons.css`](../web/src/buttons.css). The browser test "follows the page rules on every page" in `web/test/browser/flows.test.ts` checks each rule marked *checked* on every page, and on the menus and dialogs that open on them. Add a new page or dialog to its list.

1. **One primary per screen** (*checked*). A screen is a page, or the dialog or menu open over it. Its primary is the one thing to do there, such as Connect a printer. Items in a list may each carry the same one, such as Start print on every print that waits. A page's add action (New design, New project, Add item) is a secondary in its header, its icon alone on a phone.
2. **A group leads with its primary** (*checked*): then the secondaries, then text buttons. Steps are the exception: Back comes first and the step forward last, as a page turns.
3. **A page opens with its header** (*checked*): first the way back, when the page sits under another, named after where it goes ("All designs", the design's name), never just "Back"; then the title, the page's one `h1`; then, at the right, what can be done to what the page shows.
4. **Headings go down one level at a time** (*checked*): the sections and cards under the title are `h2`, what is in them `h3`. A dialog has its own title.
5. **A dialog leads with its action and ends with Cancel**, a secondary. One that only shows something or offers choices closes with the ✕ in its corner.
6. **A destructive action asks first**, in a dialog or in place: the question, a red button that names the action, and Cancel. One that can be undone, such as archiving a chat, acts at once and offers Undo.
7. **An empty state says what is missing and offers at most one way on** (*checked*), which may be the screen's primary. The header's way back isn't repeated there.
8. **An icon alone has a name** (*checked*): `IconButton` and `IconLink` in `web/src/ui.ts` give it one. Every control is at least 44 × 44 px (*checked*).
9. **A page is at most 1120 px wide**, centred; Printing and the editor take the width they need. Text and forms keep to about 800 px or less, so lines stay readable.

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
