# Brozzle on Cloudflare

This optional Alchemy v2 stack publishes a landing page and browser studio on a Worker named `brozzle-studio`. Visitors can open models, adjust them, share them and preview slices. Saved projects live in the browser's storage for that origin. Clearing site data removes them. Export a file to move a design between origins.

The landing page leads with the command that installs the Mac app. On a phone, it says to choose Connect a device on the Mac and scan its code instead. **Connect to your studio** opens a standalone welcome screen where visitors open their own studio or open a design file in the browser. The browser remembers the addresses of those studios. Each one opens at its own address and keeps its own sign-in, so nothing from it passes through this site. Chat, ChatGPT connections, the print queue, approvals and LAN printer controls run on the Mac or a separately hosted server. There is no public bridge into a home network. A self-hosted install needs neither Cloudflare nor this package. The Worker has no model upload endpoint or printer settings. Share links keep the design in the URL fragment.

## Browser setup

The browser studio opens one design at a time, from a file, a shared link or an editable key tag, with no design library or print queue. Slicing defaults to a Bambu Lab P1S and Bambu PLA Basic. Change them under **Settings → Printer**. The browser remembers them. They only set up slicing. Connect a physical printer through the Mac app or a separately hosted server.

## Browser library

This site has no accounts. Each browser keeps its saved designs in one IndexedDB library for this origin. The library does not sync across browsers or devices, and anyone with access to the browser profile can inspect it. The only sign-in is a studio's own, at the studio's address.

The site once offered usernames, each selecting a separate library in the browser. The first time the studio opens its library in such a browser, it moves their designs into the one library and deletes the old ones.

## Build and test

Use Node 24.22 or a newer supported LTS. From the repository root, install the app and build the three engines once. The CAD build needs Rustup, Git and about 4 GB of free space.

```sh
npm ci
npm ci --prefix web
npm run engines
npm run cad
cd infra
npm ci
npx playwright install chromium
npm test
```

Run `npm run dev` to start the Alchemy stack locally without a Cloudflare login.

The test builds the app, typechecks the stack and runs the Worker in workerd through Miniflare. It checks the downloadable cup mesh, the phone's Get started screen, API isolation, all three WASM binaries, caching, the Mac install command, the browser printer settings and a Chromium edit, save, reload and slice, and moving designs from an old account library into the one library. The manual Browser engines workflow runs this check without deploying.

Cloudflare [limits individual assets to 25 MiB](https://developers.cloudflare.com/workers/platform/limits/). The packer splits compressed files into content-addressed 20 MiB pieces. The Worker streams each piece in order with the original MIME type and content security policy. The client can revalidate unchanged files by ETag. Every request runs the Worker, so the Cloudflare account's request limits apply.

## Deploy

GitHub Actions deploys the current `main` commit after CI passes. The Cloudflare studio workflow uses the existing production Worker's state in `brozzle-deploy-state`. The self-hosted Docker image has its own release workflow.

To enable automation on an existing installation, back up `infra/.alchemy/state/Brozzle/prod` privately. From the checkout holding that state, bootstrap the shared store with a Cloudflare account API token and then seed it:

```sh
CI=true npx alchemy state bootstrap --backend cloudflare --name brozzle-deploy-state --profile brozzle
CI=true node seed-production-state.ts
CI=true BROZZLE_REMOTE_STATE=1 npm run plan
```

These commands use `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from the environment. Use the Edit Cloudflare Workers token template scoped to the production account, with Secrets Store Write for Alchemy. Check that the plan keeps the existing `Studio`. Set the token as `CLOUDFLARE_API_TOKEN` in the `cloudflare-production` GitHub Actions environment, then set the repository variable `BROZZLE_CLOUDFLARE_ACCOUNT_ID`. The workflow stays disabled until that variable exists.

After enabling automation, set `BROZZLE_REMOTE_STATE=1` for any manual production plan or deploy so it uses the same state as CI. Before migration, keep deploying from the checkout that owns the ignored `.alchemy/` state.

From `infra/`, run the following commands. Choose OAuth in the Alchemy prompt and confirm the intended account. The optional `npm run account` checks the separate Cloudflare CLI login with `cf auth whoami`. Alchemy manages the Worker directly and uses its own profile.

```sh
npx alchemy profile create brozzle  # once per machine
npx alchemy profile edit --profile brozzle --add Cloudflare
npm run plan
npm run deploy
```

Check that subsequent plans update the existing Worker in place. A custom domain is optional. Set `STUDIO_DOMAIN=studio.example.com` when planning or deploying to attach a custom domain in a Cloudflare zone of the same account. Leaving it unset uses the `workers.dev` URL for a new studio and preserves any domain already attached. Keep the Worker name and domain stable to preserve access to browser storage.
