# Printers

## Connect a printer

1. On the printer's screen, in its network settings, turn on LAN Only Mode and then [Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode). Without both, the printer takes no prints from brozzle. Bambu's cloud and the Bambu Handy app don't reach the printer any more then.
2. Put a memory card or USB stick into the printer if it has none. Prints are sent there, and stay there.
3. Open **Settings → Printer** over HTTPS or on localhost and choose **Connect printer**. Enter the private IPv4 address and eight-character access code shown on the printer, optionally give it a name, and choose **Check and save**. The server checks its certificate and reads its status before saving. This does not start a print.
4. Repeat for more printers, or to update a printer's address or access code. The serial number identifies an existing printer. Give it a fixed address in your router.

On a [server](server.md), `brozzle printer add --host IP --code ACCESS_CODE` does the same on the host, without asking. `brozzle printer list` shows the printers and `brozzle printer remove ID` forgets one. They work on the owner's workspace. From source, `npm run connect -- ACCOUNT_EMAIL` asks for the same, and in Docker `docker exec -it brozzle npm run connect -- ACCOUNT_EMAIL`.

brozzle needs the ports 8883, 990 and, for the camera of a P1 or A1, 6000 of the printer, and the ones it opens for an upload. It only talks to a device with a certificate from Bambu Lab for that printer's serial number.

With printers connected directly, it can't print in more than one filament, print on printers with two nozzles, or open MakerWorld links, and only a P1 or A1 sends camera pictures.

## Why an agent can't start your printer

A chat model that can heat a nozzle by mistake is a bad idea, so the limit isn't in the prompt. The agent has no tool that starts a print. It can slice, queue, and put up a card. Only the code behind the button on that card starts a print: for the one job on the card, only if the file, the printer and the spool are still the ones you saw, and once, even if the server crashes in between. When it isn't clear whether the printer took a job, brozzle asks you to look and doesn't send it again.

The printers' access codes are held by the server. The setup form sends the code to your server once. The server never returns stored codes to the browser, agent or designer. The server itself has them and could start a print, so whoever can change its code or read its data can too. With Bambuddy, a second service enforces the limit.

## Print through Bambuddy

brozzle can also print through [Bambuddy](https://github.com/maziggy/bambuddy) 1.4.0. It does so as long as no printer is connected directly. The printer's access code then stays in Bambuddy, and brozzle has two keys: Bambuddy refuses to start a print with the agent's, and only the code behind the approval button uses the other.

1. [Add the printer](https://wiki.bambuddy.cool/getting-started/first-printer/) to Bambuddy.
2. In Bambuddy, turn on Settings > Authentication, the [MCP endpoint](https://wiki.bambuddy.cool/features/mcp/) under Settings > API Keys, and the Bambu Studio slicer API under Settings > Workflow > Slicer & Pipelines.
3. Make two users who aren't admins, each in a group of its own, and an [API key](https://wiki.bambuddy.cool/features/api-keys/) while signed in as each. A key can do what its user may do.
4. Run `npm run connect -- ACCOUNT_EMAIL bambuddy` where brozzle runs. It asks for the address and both keys.

| User | Permissions |
|---|---|
| Agent | `printers:read`, `printers:control`, `camera:view`, `queue:read_all`, `queue:create`, `queue:update_own`, `queue:delete_own`, `queue:reorder`, `library:read_all`, `library:upload`, `library:update_own`, `library:delete_own`, `archives:read_all`, `filaments:read`, `inventory:read`, `inventory:view_assignments`, `settings:read`, `makerworld:view`, `makerworld:import` |
| Approver | `printers:read`, `printers:clear_plate`, `queue:read_all`, `queue:update_all` |

A user also needs `api_keys:create` while making the key. Take it away afterwards. brozzle refuses an agent key that may start prints: an admin's, or one with `queue:start_unreviewed` or `queue:update_all`.
