# Use it from another device

[Tailscale](https://tailscale.com) gives the studio a private HTTPS address that only devices in your own network can reach, at home or away.

1. Install Tailscale on the Mac and on the phone or other computer, and sign in to both with the same account. [Turn on HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) once.
2. In Brozzle, choose **Connect a device** in the sidebar, or **Studio → Connect a Device**. It turns the address on and shows a QR code.
3. Scan the code with a phone's camera, or choose **Copy link** and open the link in a browser on another computer. The code works for 10 minutes and signs in one device.
4. On a phone, add Brozzle to the home screen from the browser's Share menu. It then opens like an app, already signed in, and you never type the address.

The address stays the same: it is the Mac's name in Tailscale and a port Brozzle keeps. When Brozzle restarts on another port, when Tailscale starts after it, or when Tailscale forgets the entry (after a reset or signing in again), Brozzle points Tailscale back at itself within half a minute. Brozzle takes port 443, 8443 or 10000, whichever is free first, and leaves other apps' addresses in Tailscale alone. Only if another app takes its port does the address go away, and **Connect a device** makes a new one. **Turn off**, under **Settings → Account → Connect a device**, removes it.

The other device only reaches the studio while the Mac is awake, Brozzle is open and Tailscale is connected on both. Otherwise it shows **Your studio isn't reachable** with those three things to check, and opens the studio by itself once it can. A [studio on a computer that stays on](server.md) doesn't depend on the Mac.

A device stays signed in while you use it. After 30 days without use it signs out, and you connect it again. **Settings → Account → Devices** signs out any device at once.

A studio you [run from source](server.md#run-it-from-source) on `localhost` can do the same. One with an HTTPS `ORIGIN`, such as one [installed with Docker](server.md#install-it-with-one-command), shows the QR code for that address. [`TAILSCALE`](settings.md) names the Tailscale command when it isn't the installed one.
