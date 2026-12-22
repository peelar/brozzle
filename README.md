<p align="center">
  <img src="docs/logo.svg" width="128" alt="brozzle logo: a printer nozzle drawing the letter B">
</p>

<h1 align="center">brozzle</h1>

<p align="center"><strong>Your bro with a 3D printer.</strong></p>

Tell it what you need. It designs the part, slices it and queues it. Nothing prints until you say so. Brozzle runs on your [Mac](docs/mac-app.md) or a [server you host](docs/server.md) and works with [Bambu Lab printers](docs/printers.md) over the local network.

Choose [Claude Code](docs/server.md#connect-an-ai) in Brozzle’s chat, or [connect Claude Desktop](docs/mac-app.md#connect-claude-desktop) to work from Claude. Both can design and slice parts. You approve prints in Brozzle.

## What it does

- **Designs.** Models in [SolidCraft](https://github.com/tangency-labs/solidcraft) with versioned pictures, STLs and editable source, or imports models from MakerWorld.
- **Slices for the purpose.** Prototype to check the fit, standard for one-offs, production for the finished product, with orientation checks and planned pauses.
- **Lets you step in.** Change a design's named dimensions, edit it in SolidCraft, or inspect the sliced layers.
- **Asks first.** Every print gets a card with its time, filament, plate and any warnings. Only the button on that card starts it.
- **Watches the print.** Checks a P1 or A1 camera for problems and sends [notifications](docs/devices.md#notifications) when a print ends or needs attention.
- **Several chats.** Each has its own conversation, and they can work at the same time.
- **Keeps going.** Close the browser or restart the server, and it picks up where it was.
- **Keeps a record.** Designs by version, a board of planned, running and finished prints, and memories of what worked.
- **Shares designs.** A link or file holds the shape and its dimensions, and nothing about your studio. Whoever opens it can change them.
