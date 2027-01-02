# Settings

Environment variables of the studio server. Each has a default, so a studio starts with none of them set.

| Variable | Default | |
|---|---|---|
| `ORIGIN` | `http://localhost:` and `PORT` | The address you open it at |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | |
| `DATA_DIR` | `./data`, `/data` in Docker | Chats, designs, the library and print queue, imported filament profiles and defaults, AI credentials, and the printers with their access codes |
| `LAN_PRINTERS` | `1` | Set to `0` on a server outside your users' network, such as a hosted one. It then connects to no printer and refuses the printer form |
| `ENGINES_DIR` | `engines/` in the install folder | The slicer, and the engines for the browser |
| `COHERE_HELPER` | `/opt/speech/cohere` in Docker, unset from source | Path to the native dictation helper. Empty disables server transcription |
| `SOLIDCRAFT` | `solidcraft-cli` | Path to the CAD program |
| `TAILSCALE` | `tailscale` in `/usr/local/bin`, `/opt/homebrew/bin`, `/usr/bin`, or Tailscale's Mac app | Path to the Tailscale command, for [use from another device](devices.md) |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | API base URL for the OpenAI-compatible API key provider. Use HTTPS or loopback HTTP |
| `OPENAI_MODEL` | `gpt-4.1` | Default model for the API key provider, until other models are chosen in **Settings → Agents** |
| `AGENT_MODEL` | `gpt-6.3-astra` | ChatGPT model that chats and designs, at medium effort, until another is chosen in **Settings → Agents** |
| `WEB_SEARCH` | `1` | Set to `0` to keep chat and design from searching the web. Search runs at OpenAI or xAI, with Sign in with ChatGPT, Sign in with Grok or a key for `api.openai.com` only |
| `POSTHOG_PROJECT_TOKEN` | Unset | A `phc_` PostHog project token. Both this and `POSTHOG_REGION` are required to [send diagnostics](server.md#posthog-diagnostics) |
| `POSTHOG_REGION` | Unset | The PostHog Cloud project's region: `us` or `eu` |
| `BROZZLE_REVISION` | Unset from source, the build's commit in Docker | Optional Git revision attached to diagnostic logs |

`BAMBUDDY_URL`, `BAMBUDDY_KEY` and `BAMBUDDY_APPROVER_KEY` are no longer read, since brozzle doesn't print through Bambuddy any more. See [Moving from Bambuddy](printers.md#moving-from-bambuddy).

Two more are read when the web app is built, not by the server:

| Variable | Default | |
|---|---|---|
| `VITE_DESKTOP_DOWNLOAD_URL` | The latest Mac release on GitHub | HTTPS installer URL that **Download for Mac** points to |
| `VITE_REVISION` | The version in `desktop/package.json` with `-dev` | Studio version shown in Settings and when a page finds a newer build. Examples include `v0.6.0` and `v0.6.1-nightly.1` |

The [Docker installer](server.md) follows Stable by default. Set `BROZZLE_CHANNEL=nightly` in its `.env` for previews. An explicit `BROZZLE_IMAGE` takes precedence. The Mac app has its own **Brozzle → Release Channel…** setting.
