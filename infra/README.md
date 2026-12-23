# Brozzle on Cloudflare

This optional Alchemy v2 stack publishes a landing page and browser studio on a Worker named `brozzle-studio`. Visitors can open models, adjust them, share them and preview slices. Saved projects live in the browser's storage for that origin. Clearing site data removes them. Export a file to move a design between origins.

On the landing page, visitors can twist a pencil cup and download their version as an STL. Scrolling through the example conversation turns their cup into a lampshade, reveals the electronics and assembles the lamp. Both installs are self-hosted: **Install on Mac** shows the install command and **Install on Linux** opens the server guide. On a phone, the page explains how to scan the code from **Connect a device** on the Mac instead.

**Connect to your studio** opens a standalone welcome screen where visitors open their own studio or open a design file in the browser. The browser remembers the addresses of those studios. Each one opens at its own address and keeps its own sign-in, so nothing from it passes through this site. Chat, ChatGPT connections, the print queue, approvals and LAN printer controls run on the Mac or a separately hosted server. There is no public bridge into a home network. A self-hosted install needs neither Cloudflare nor this package. The Worker has no model upload endpoint or printer settings. Share links keep the design in the URL fragment.

## Browser setup

The browser studio opens one design at a time, from a file, a shared link or an editable key tag, with no design library or print queue. Slicing defaults to a Bambu Lab P1S and Bambu PLA Basic. Change them under **Settings → Printer**. The browser remembers them. They only set up slicing. Connect a physical printer through the Mac app or a separately hosted server.

## Browser library

This site has no accounts. Each browser keeps its saved designs in one IndexedDB library for this origin. The library does not sync across browsers or devices, and anyone with access to the browser profile can inspect it. The only sign-in is a studio's own, at the studio's address.

## Build and test

The public site lives in `site/`. Run `bun run --cwd site build` to make `site/dist` or `bun run --cwd site test` to check it in Chromium after installing dependencies and the browser. Neither command builds the studio or needs the CAD, speech or slicing engines. The site shares the studio's icon and button styles.

For the combined Cloudflare build, use a Node version that `engines` in `infra/package.json` allows. From the repository root, install the app and build the engines once. The CAD build needs Rustup, Git and about 4 GB of free space.

```sh
bun install --frozen-lockfile
bun run engines
bun run cad
bunx playwright install chromium
bun run --cwd infra test
```

Run `bun run --cwd infra dev` to start the Alchemy stack locally without a Cloudflare login.

The test builds both apps, typechecks the stack and runs the Worker in workerd through Miniflare. It checks that designs in the libraries of the site's old accounts move into the one library, runs the site's checks against the Worker, then follows the link into the studio. The manual Browser engines workflow runs this check without deploying.

Cloudflare [limits individual assets to 25 MiB](https://developers.cloudflare.com/workers/platform/limits/). The packer splits compressed files into content-addressed pieces below that. The Worker streams each piece in order with the original MIME type and content security policy. The client can revalidate unchanged files by ETag. Every request runs the Worker, so the Cloudflare account's request limits apply.

## Deploy

GitHub Actions deploys the current `main` commit on every push, once it builds and `library.mjs` shows that no visitor's designs get lost. It doesn't wait for CI or the other tests, so run them before you push. The site records that commit in its `revision` meta tag. The two builds share one Cloudflare deployment and roll back together. The Cloudflare studio workflow uses the existing production Worker's state in `brozzle-deploy-state`.

Changing just the site's pages, scripts or tests does not release a Mac app or Docker image. The Image workflow compares Docker inputs against the revision on the published `:main` image, so a skipped run cannot hide an earlier studio change. It builds if it cannot read the published revision. Changes to shared build inputs such as `bun.lock` still count.

The workflow uses `CLOUDFLARE_API_TOKEN` from the `cloudflare-production` GitHub Actions environment, an Edit Cloudflare Workers token scoped to the production account with Secrets Store Write for Alchemy, and stays off until the repository variable `BROZZLE_CLOUDFLARE_ACCOUNT_ID` exists.

Set `BROZZLE_REMOTE_STATE=1` for any manual production plan or deploy, so it uses the same state as the workflow.

From `infra/`, run the following commands. Choose OAuth in the Alchemy prompt and confirm the intended account. The optional `bun run account` checks the separate Cloudflare CLI login with `cf auth whoami`. Alchemy manages the Worker directly and uses its own profile.

```sh
bunx alchemy profile create brozzle  # once per machine
bunx alchemy profile edit --profile brozzle --add Cloudflare
bun run plan
bun run deploy
```

Check that subsequent plans update the existing Worker in place. A custom domain is optional. Set `STUDIO_DOMAIN=studio.example.com` when planning or deploying to attach a custom domain in a Cloudflare zone of the same account. Leaving it unset uses the `workers.dev` URL for a new studio and preserves any domain already attached. Keep the Worker name and domain stable to preserve access to browser storage.
