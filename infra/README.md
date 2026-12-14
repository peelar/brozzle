# Brozzle on Cloudflare

This optional Alchemy v2 stack publishes a browser-only studio at the root of a new Worker named `brozzle-studio`. Visitors can open models, adjust them, share them and preview slices. Saved projects live in the browser's storage for that origin. Clearing site data removes them. Export a file to move a design between origins.

Chat, account connections, the print queue, approvals and LAN printer controls stay on the self-hosted studio. There is no public bridge into a home network. A self-hosted install needs neither Cloudflare nor this package. The Worker has no database, upload endpoint or printer settings. Cloudflare sees normal web requests. Share links keep the design in the URL fragment.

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

The test builds the app, typechecks the stack and runs the Worker in workerd through Miniflare. It checks API isolation, all three WASM binaries, caching and a Chromium edit, save, reload and slice. The manual Browser engines workflow runs this check without deploying.

Cloudflare [limits individual assets to 25 MiB](https://developers.cloudflare.com/workers/platform/limits/). The packer splits compressed files into content-addressed 20 MiB pieces. The Worker streams each piece in order with the original MIME type and content security policy. The client can revalidate unchanged files by ETag. Every request runs the Worker, so account request limits apply.

## Deploy

Use the same checkout for subsequent deployments. Alchemy keeps deployment state in the ignored `.alchemy/` directory. Back it up privately. Never commit it or use a second checkout to manage the same production Worker without moving the state first.

From `infra/`, run the following commands. Choose OAuth in the Alchemy prompt and confirm the intended account. The optional `npm run account` checks the separate Cloudflare CLI login with `cf auth whoami`. Alchemy manages the Worker directly and uses its own profile.

```sh
npx alchemy profile create brozzle  # once per machine
npx alchemy profile edit --profile brozzle --add Cloudflare
npm run plan
npm run deploy
```

Check that the plan creates the intended Worker before the first deployment. No domain, DNS change or storage service is required. Set `STUDIO_DOMAIN=studio.example.com` when planning or deploying to attach a custom domain in a Cloudflare zone of the same account; leaving it unset uses the `workers.dev` URL (and preserves any domain already attached). The deployment prints the URL. To roll back, restore the previous application and engine versions and run the same deployment from the checkout holding the state. Keep the Worker name and domain stable to preserve access to browser storage.
