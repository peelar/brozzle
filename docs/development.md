# Development

[`AGENTS.md`](../AGENTS.md) lists the checks and the rules. [Run it from source](server.md#run-it-from-source) lists what the studio needs.

## Before pushing

`bun install` installs the pre-push hook in each checkout. If you installed with `--ignore-scripts`, run `bun run prepare` once there. Commit locally as often as you like. Push to `main` from a clean checkout.

To run the checks ahead of time, fetch `origin/main`, then run `node scripts/check-push.mjs` after committing. The hook reuses a successful check for the same pair of commits in that checkout. A failed check stops the push.

Markdown-only changes run the docs checks. Other changes run `bun run check` and the suites selected by the files in the push. Changes to the studio or web app run the full end-to-end suite. Run the separate phone and desktop browser tests when changing the web app. Run the Mac app integration tests on macOS.

## Try it without a printer or account

Build the web app with `bun run --cwd web build`, run `node web/test/browser/fake-server.ts` and open the printed address in a browser, or in the Mac app with `--studio`. This simulator resets when stopped.

## Model recommendations

Edit [`src/model-recommendations.ts`](../src/model-recommendations.ts) to change the shortlist. The model pickers list all models the studio offers, with recommended models first. Keep the full catalog for resolving existing picks; the shortlist never changes a saved model or effort. Verify IDs against the provider catalog or Brozzle's pinned pi-ai catalogs for ChatGPT and OpenAI. For API keys, Brozzle requires the endpoint to list the model.

For [Claude Code](https://code.claude.com/docs/en/model-config#model-aliases), recommend the CLI aliases Brozzle supports: `fable` for the hardest designs, `opus` for complex designs, `sonnet` for everyday designs and `haiku` for simple designs. `fable` appears only when the CLI lists it for the account. Claude Fable 5.2, also recommended on OpenRouter and Zen, has no score in the tables below: its caption follows Anthropic's own “for your toughest challenges”. They appear for the **Default** model only, once Claude Code is connected. Claude Code resolves these aliases for the studio's CLI version and account; they don't pin a model version. The studio asks the CLI which version each alias means and shows it in the menu, again whenever the installed CLI changes. Brozzle doesn't test account access with paid requests.

For Grok, recommend `grok-4.7` for simple designs. It scored 905 Elo at xhigh on the leaderboard below on 2027-01-01, between Claude Sonnet 5.5 and Claude Haiku 5.5. Its IDs come from the pinned pi-ai catalog.

Snapshot: 2026-12-21, Artificial Analysis [AA-3D v2 leaderboard](https://artificialanalysis.ai/evaluations/aa-3d) and [methodology](https://artificialanalysis.ai/methodology/aa-3d). The benchmark ranks interactive Three.js scenes built through Stirrup by blind preference votes. Use it as a signal for design work, not as a test of printable CAD, print quality, or video generation. The GPT runs used the OpenAI Responses API. None of these scores measures Brozzle at its default efforts or through OpenRouter.

| Model | ChatGPT and OpenAI API ID | OpenRouter ID | AA-3D v2 effort and result |
| --- | --- | --- | --- |
| GPT-6.3 Astra | `gpt-6.3-astra` | `openai/gpt-6.3-astra` | Max, 1360 Elo (#1) |
| GPT-6.2 Sol | `gpt-6.2-sol` | `openai/gpt-6.2-sol` | Max, 1281 Elo (#2) |
| GPT-6 Luna | `gpt-6-luna` | `openai/gpt-6-luna` | Max, 1000 Elo (anchor); $0.19 per benchmark task |

For [OpenCode Zen](https://opencode.ai/docs/console/api/models/), match the workspace catalog to the bundled OpenCode adapter by exact ID. Zen uses the GPT IDs above, `gemini-4-neon`, `claude-fable-5-2`, `claude-sonnet-5-5` and `claude-haiku-5-5`. Only recommend models with image input and tools. The benchmark did not test the Zen route.

The [OpenRouter catalog](https://openrouter.ai/api/v1/models) lists these IDs as supporting Chat Completions, tools, text and image input, and text output. Prices are the catalog's top-provider USD per million input/output tokens on the snapshot date. See [OpenRouter's model metadata](https://openrouter.ai/docs/guides/overview/models) for what the catalog reports.

| OpenRouter ID | Caption | AA-3D v2 effort and result | Input / output |
| --- | --- | --- | --- |
| `google/gemini-4-neon` | For complex designs | Xhigh, 1219 Elo | $3 / $15 |
| `anthropic/claude-sonnet-5.5` | For everyday designs | Max with default fallback, 1110 Elo | $2 / $10 |
| `anthropic/claude-haiku-5.5` | Good value for simple designs | Max, 891 Elo | $0.10 / $0.50 |

Luna gets “Good value” only for the API routes: [OpenAI](https://developers.openai.com/api/docs/models/gpt-6-luna) and OpenRouter both showed $0.10 per million input tokens and $0.50 per million output tokens at review time. Rates can change or vary by route. Neither the benchmark's scene cost nor those token rates estimate a Brozzle job or describe ChatGPT plan billing. Brozzle recognizes OpenRouter at `https://openrouter.ai/api/v1`; other compatible endpoints get no recommendations even if they advertise the same ID.

## Chat tools

The chat agent uses `search` to discover methods and `execute` to run JavaScript against `studio`. For example, it can read the loaded spools and loop over `studio.slice_model` with `estimate_only: true` to compare orientations without saving files. It can queue a chosen slice, but only a person can start it. A program runs in the same disposable interpreter as [MCP](agents.md), with a separate list of methods and the chat's permissions. Completed writes survive a later error. The studio builds cards from actual method results, never from the program's return value.

For new capabilities, first check whether a program can combine existing methods. Add a method for a missing operation, and a separate tool for a boundary such as a human decision, a printer command or a durable wait. `sleep` gives the agent a later turn with fresh status. `pause_print` uses the printer's layer reports when timing matters, without waiting for a model turn.

## The design eval

`bun run eval` shows whether Brozzle designs better parts than Claude Code does by itself. Both get the same brief, model and effort:

- **claude-code** runs in an empty folder with its built-in file and shell tools. It gets none of its owner's instructions, skills or MCP servers, and installs what it wants to model with.
- **brozzle** is a new studio without data, with the source in this checkout. It gets the brief as a chat message.

It needs `claude` signed in, `solidcraft-cli` (or `SOLIDCRAFT`) and, for the slicing check, `bun run engines -- slicer` (or `ENGINES_DIR`). It uses your Claude plan or API credit.

```sh
bun run eval --task board-box --task phone-stand
bun run eval --trials 3 --model opus
bun run eval --grade eval-results/<folder>
```

`--help` lists the tasks and options. The last command grades saved parts again without using Claude, such as after a change to the grader.

Each run writes a folder in `eval-results/`, which git ignores. Open its `report.html` for pictures of both parts and every check. A part counts only if it passes all of them.

The grader in `test/eval/` measures the exported STL: it puts the board in the box, closes the lid, snaps in the pipe and folds the hinge. It uses none of the checks Brozzle shows its agent. Only the slicing check uses Brozzle's slicer, for both. `bun run test:eval` tests the grader without a model.

Look at the part before you believe a failed check: the grader can be wrong about a solution nobody thought of. Fix it with a test, then grade both sides again.

One trial per task is an anecdote. Compare at least three before you call a change better or worse. To compare two versions of Brozzle, run `--side brozzle` in a checkout of each. Time includes what Claude Code installs, and more `--jobs` slow every attempt. An attempt that runs out of time shows too low a cost, as Claude Code reports it at the end.

To add a task, give its brief every size the grader measures. Add a part to `test/eval/grader.test.ts` that passes, and one for each mistake the task is meant to catch.

## Pages and buttons

Every page of the app and the settings pages follows these rules. The button levels themselves are in [`web/src/buttons.css`](../web/src/buttons.css). The browser test "follows the page rules on every page" in `web/test/browser/flows.test.ts` checks each rule marked *checked* on every page, and on the menus and dialogs that open on them. Add a new page or dialog to its list.

1. **One primary per screen** (*checked*). A screen is a page, or the dialog or menu open over it. Its primary is the one thing to do there, such as Connect a printer. Items in a list may each carry the same one, such as Start print on every print that waits. A page's add action (New, New print) is a secondary in its header, its icon alone on a phone.
2. **A group leads with its primary** (*checked*): then the secondaries, then text buttons. Steps are the exception: Back comes first and the step forward last, as a page turns. **It holds two buttons at most** (*checked*, also by lint and types): what to do with the card, and the way out. `Actions` in `web/src/ui.ts` draws it and has no room for a third. An action on one thing in the card goes beside that thing: a row at the end of its list, an icon button at its heading, or the ⋯ menu. A list of choices made from data isn't a group.
3. **A page opens with its header** (*checked*): first the way back, when the page sits under another; then the title, the page's one `h1`, with what the page belongs to above it; then, at the right, what can be done to what the page shows. `PageHeader` in `web/src/trail.ts` draws it. It stays while the page loads, and when something fails or is missing.
4. **The back arrow returns to where the person came from** (*checked*): the chat, the print job or the list they opened the page in, at the place they left it. `BackLink` and `wayBack` in `web/src/trail.ts` step back through the tab's history, so the arrow, the browser's Back and a phone's back swipe agree. A design's arrow also passes the pages opened from it, such as Adjust. A page opened directly, such as from a shared link, goes to the page it belongs under. The arrow is named after where it goes (the chat's title, "All projects", the design's name), never just "Back".
5. **A breadcrumb says what a page belongs to** (*checked*), on every page that sits under another: Projects › Desk lamp › Cable box v1 above Assembly instructions. A print job belongs to Printing, also when a chat opened it. It is the same however the person got there, while the back arrow returns to where they came from. A page in the menu has none, and the page itself isn't in it. `crumbs` in `web/src/trail.ts` names the places.
6. **A title is in the lettering or as its owner wrote it.** A kind of page (Projects, Print job, Adjust) is in the lettering, the `tag` class. The name of a design, a project or a chat stands in plain type, as do all headings below the title.
7. **Headings go down one level at a time** (*checked*): the sections and cards under the title are `h2`, what is in them `h3`. A dialog has its own title.
8. **A dialog leads with its action and ends with Cancel**, a secondary. One that only shows something or offers choices closes with the ✕ in its corner.
9. **A destructive action asks first**, in a dialog: the question, a red button that names the action, and Cancel. One that can be undone, such as archiving a chat, acts at once and offers Undo.
10. **An empty state says what is missing and offers at most one way on** (*checked*), which may be the screen's primary. The header's way back isn't repeated there.
11. **An icon alone has a name** (*checked*): `IconButton` and `IconLink` in `web/src/ui.ts` give it one. Every control is at least 44 × 44 px (*checked*).
12. **A page is at most 1120 px wide**, centred; the editor takes the width it needs. Text and forms keep to about 800 px or less, so lines stay readable.

## The Mac app

Install the source prerequisites and build the web app, then run:

```sh
bun install --frozen-lockfile
bun run --cwd desktop start
```

To use an existing server for one launch, pass `--studio=https://studio.example.com` or set `BROZZLE_STUDIO_URL`. To package locally, install the engines with `bun run engines` and `bun run cad`, then run `bun run --cwd desktop package` on Apple silicon. The app is in `desktop/dist/Brozzle-darwin-arm64/`.

`bun run --cwd desktop test` checks a browser and the app on one studio, after the web build. Install Chromium with `bunx playwright install chromium` if needed and use `bun run engines -- solidcraft` to include the full editor check.

### Release

The Release workflow checks for changes twice an hour. At 00:23, 06:23, 12:23 and 18:23 UTC it promotes the latest published nightly commit to Stable. Empty windows skip the builds. The first nightly for the next patch looks like `v0.6.1-nightly.1`. Its stable release is `v0.6.1`.

For an urgent release, run **Actions → Release → Run workflow** on `main` with **nightly**, verify the published build, then run **stable**. Check the latest nightly first because a scheduled run can publish another one. A tag without a published release reserves its commit for the next attempt.

To build the release ZIP on a Mac without publishing it, with Xcode Command Line Tools installed, run `bun run --cwd desktop release:mac`. It lands in `desktop/dist/v<version>/`, with the version in `desktop/package.json`, which lags behind automatic patch releases. Test the extracted app by setting `BROZZLE_DESKTOP_BINARY` to the absolute path of `Brozzle.app/Contents/MacOS/Brozzle` when running `bun run --cwd desktop test`.

## Without a server

`bun run standalone` packs the web app into `standalone/`, for any static host at the root of an address. It opens, changes, slices and shares designs in the browser and keeps them there. It has no chat and no prints.

It needs the CAD engine, which `bun run cad` builds with Rust. The first build takes about a quarter of an hour. [Engines](engines.md) says why there is an engine of our own.

The optional [Cloudflare Worker](../infra/README.md) serves this browser-only app on Cloudflare. A self-hosted studio runs without a Cloudflare account.
