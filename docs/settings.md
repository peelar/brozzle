# Settings

Environment variables of the studio server. Each has a default, so a studio starts with none of them set.

| Variable | Default | |
|---|---|---|
| `MAIL_FROM` | Unset | Sender address on a domain configured for Cloudflare Email Sending. See [account email](server.md#account-email) |
| `CLOUDFLARE_ACCOUNT_ID` | Unset | Cloudflare account that owns the sending domain |
| `CLOUDFLARE_API_TOKEN` | Unset | Dedicated server token with Email Sending edit permission |
| `OPEN_REGISTRATION` | Unset | Set to `1` to allow signup without an invitation after the first account |
| `ORIGIN` | `http://localhost:` and `PORT` | The address you open it at |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | |
| `DATA_DIR` | `./data`, `/data` in Docker | Chats, designs, the library and print queue, AI credentials, the printers with their access codes, and the saved Bambuddy keys |
| `LAN_PRINTERS` | `1` | Set to `0` on a server outside your users' network, such as a hosted one. It then connects to no printer and refuses the printer form |
| `ENGINES_DIR` | `engines/` in the install folder | The slicer, and the engines for the browser |
| `COHERE_HELPER` | `/opt/speech/cohere` in Docker, unset from source | Path to the native dictation helper. Empty disables server transcription |
| `SOLIDCRAFT` | `solidcraft-cli` | Path to the CAD program |
| `TAILSCALE` | `tailscale` in `/usr/local/bin`, `/opt/homebrew/bin`, `/usr/bin`, or Tailscale's Mac app | Path to the Tailscale command, for [use from another device](devices.md) |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | API base URL for token access. Use HTTPS or loopback HTTP |
| `OPENAI_MODEL` | `gpt-4.1` | Chat and design with a token |
| `AGENT_MODEL` | `gpt-6.2-sol` | Default ChatGPT conversation model |
| `DESIGNER_MODEL` | `gpt-6.3-astra` | Default ChatGPT design model |

Two more are read when the web app is built, not by the server:

| Variable | Default | |
|---|---|---|
| `VITE_DESKTOP_DOWNLOAD_URL` | The latest Mac release on GitHub | HTTPS installer URL that **Download for Mac** points to |
| `VITE_REVISION` | Unset | The commit shown in the sidebar. A build without it shows none |
