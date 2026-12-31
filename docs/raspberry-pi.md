# Run the Veena website on a Raspberry Pi (Docker + Tailscale)

This guide sets up the Veena website on a Raspberry Pi. The website runs in Docker, saves your library on the Pi, and is reachable only from your own devices through Tailscale. You do not need Rust, Node.js or the browser extension on the Pi.

The website uses the same player, playlists and Veena Recap as the extension. The extension stays a separate tool for adding media from YouTube Music, SoundCloud, Spotify and Mediathek pages. You can move a library between them with **Export** and **Import**.

## What you need

- A Raspberry Pi 4 or newer with Raspberry Pi OS (64-bit). A 32-bit system is not supported by all Docker images. Check with `uname -m`: it should print `aarch64`.
- Internet access on the Pi and an SSH connection to it.
- A Tailscale account (free plan is enough).
- A phone, tablet or computer with the Tailscale app installed and signed in to the same account.

## 1. Update the Pi

```bash
sudo apt update && sudo apt full-upgrade -y
sudo reboot
```

Connect again after the reboot.

## 2. Install Docker

Use Docker's install script. It installs Docker Engine and the `docker compose` plugin.

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
```

Log out and log in again so the group change takes effect. Then check that Docker works:

```bash
docker --version
docker compose version
```

If `docker` asks for `sudo`, the group change is not active yet. Log out and back in.

## 3. Install Tailscale

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

The command prints a link. Open the link in a browser, sign in, and approve the Pi. Then check the connection:

```bash
tailscale status
tailscale ip -4
```

`tailscale ip -4` prints the Pi's Tailscale address, which starts with `100.`. Note the Pi's name and this address; you can also use the Pi's MagicDNS name if MagicDNS is enabled in your tailnet.

> Tip: give the Pi a clear hostname in the Tailscale admin console (for example `veena-pi`) so the URL is easy to remember.

## 4. Put Veena on the Pi

Clone the repository on the Pi:

```bash
git clone https://github.com/helico-kalki/veena ~/veena
cd ~/veena
```

If your copy is not in a Git repository, copy the project folder from your computer instead, for example:

```bash
scp -r ./veena pi@raspberrypi.local:~/veena
```

Do not copy `node_modules` or `rust/core/target`; the Pi does not need them.

## 5. Start the website

```bash
cd ~/veena
docker compose up -d --build
```

The first build takes a few minutes on a Raspberry Pi. Check that the container is healthy:

```bash
docker compose ps
curl http://127.0.0.1:8787/api/health
```

The last command should print:

```json
{"ok":true,"app":"veena"}
```

The container listens on `127.0.0.1:8787` on the Pi only. That is intentional: Tailscale Serve (next step) publishes it to your tailnet over HTTPS.

### Share it with Tailscale Serve

```bash
sudo tailscale serve --bg 8787
```

The command prints a URL like this:

```text
https://veena-pi.<your-tailnet>.ts.net/
```

If Tailscale asks you to enable HTTPS certificates, open the link it shows, enable HTTPS in the admin console, and run the command again. `--bg` keeps the rule active after reboots.

Open the printed URL on any device that has Tailscale connected. The Veena player opens. The server creates an **admin** user automatically with no password. You are signed in as **admin** right away. Open **More → Server settings** and set an admin password before other people can reach the server.

After the admin has a password, each device asks for the user name and password on its first visit. Each user has a separate library. If you update from an older Veena version, your existing library is moved into the **admin** user automatically and the admin starts without a password.

Useful commands:

```bash
sudo tailscale serve status          # show the active rule
sudo tailscale serve --https=443 off # stop sharing on port 443
```

### Alternative: plain HTTP over Tailscale

If you do not want Tailscale Serve, you can bind the container to your Tailscale or LAN interfaces and open the HTTP address directly. This does not use HTTPS, so some browser features (for example clipboard access) can be limited.

```bash
cd ~/veena
echo 'VEENA_BIND=0.0.0.0' > .env
docker compose up -d
```

Then open `http://<pi-tailscale-ip>:8787` on a device with Tailscale connected. On the Pi itself, use `http://127.0.0.1:8787`. To keep the port away from your local network, set a firewall rule or use Tailscale Serve instead.

## 6. Use the website

- **Add music**: click **Search** at the top of the left sidebar and type in the search dialog. Use the source filter buttons and **More results** inside the dialog. Click a local result or an online result to play it right away, or click `+` to add a playable result to the active playlist.
- **Playlists, queue, Recap**: the controls work the same as in the extension. Open **Veena Recap** from the bottom of the sidebar.
- **Move your extension library**: in the extension player, click **Export**. In the website, click **Import** and choose the file. **Merge with my library** is the default; choose **Replace all data** only when you want to overwrite the website library.
- **Add media from pages**: use the browser extension for the **Add to Veena** buttons on YouTube Music, SoundCloud, Spotify and Mediathek pages. The website has no toolbar button because it runs as a normal web page.
- **Sync between devices**: playlists, queue and listening history are stored on the Pi for each user, so the same library opens on every device that signs in as that user. Offline media copies are stored in each browser separately.
- **Users and sign-in**: open **More → Server settings**. The admin can set or change their own password, add users with a user name and a password, and remove users. Each user can change their own password. The admin cannot see user passwords; passwords are stored as hashes on the Pi. Each user has their own playlists, media files and history.

## 7. Update Veena

```bash
cd ~/veena
git pull
docker compose up -d --build
```

Your library stays in the `veena-data` Docker volume across updates.

## 8. Back up and restore

Everything is saved in the Docker volume `veena-data`: the user list in `/data/users.json`, sign-in sessions in `/data/sessions.json`, and each user's library and media files in `/data/users/<name>/` (the state file is `/data/users/<name>/state.json`). Back up the whole volume to a file in your home folder:

```bash
cd ~/veena
docker run --rm -v veena-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/veena-backup-$(date +%F).tgz -C /data .
ls -lh veena-backup-*.tgz
```

Restore a backup (replace the date in the file name):

```bash
cd ~/veena
docker compose stop
docker run --rm -v veena-data:/data -v "$PWD":/backup alpine \
  sh -c 'rm -rf /data/* && tar xzf /backup/veena-backup-YYYY-MM-DD.tgz -C /data'
docker compose start
```

You can also use **Export** and **Import** in the player for a JSON backup.

## 9. Troubleshooting

- **`permission denied` when running `docker`**: the user is not in the `docker` group yet. Run `sudo usermod -aG docker $USER`, log out, and log in again. You can also test with `sudo docker compose ...`.
- **The Tailscale URL does not open**: run `tailscale status` on the Pi and on the device. Make sure both show connected. Run `sudo tailscale serve status` on the Pi and check that it proxies to `http://127.0.0.1:8787`. Check the container with `docker compose ps`.
- **The page opens on the Pi but not from another device**: the other device must have Tailscale connected and must be allowed to reach the Pi by your tailnet access rules.
- **Port 8787 is already in use**: edit `.env` and set `VEENA_PORT=8788`, run `docker compose up -d`, then use `sudo tailscale serve --bg 8788` (or the matching URL) instead.
- **Search returns errors**: the Pi needs internet access for search. Test with `curl -I https://music.youtube.com`. Spotify changes its web-player signing secret from time to time; update the project and rebuild if Spotify search stops working.
- **A YouTube item does not play**: some videos block embedding or are region-locked. Open the item on YouTube instead. Using HTTPS through Tailscale Serve is recommended for embedded players.
- **Docker build fails on an old Pi or a 32-bit system**: use a Pi 4 or newer with 64-bit Raspberry Pi OS (`uname -m` must show `aarch64`).
- **The page asks for a user name and password**: the admin has set a password. Sign in as **admin** with that password, or with a user name and password that the admin added under **More → Server settings**.
- **Logs**: run `docker compose logs -f --tail=100` in `~/veena`.
- **Reset everything**: `docker compose down -v` stops the website and deletes the `veena-data` volume, including all users, playlists and history. This cannot be undone.

## Security notes

- The server supports multiple users and a sign-in screen. A fresh server (and an upgraded server) has an **admin** user with no password. Set an admin password in **More → Server settings** right away. While the admin has no password, anyone who can reach the URL can use the admin account.
- Do not run `tailscale funnel` unless you want the server on the public internet. Set an admin password first, and keep the tailnet private when possible.
- Passwords are stored as scrypt hashes on the Pi. The admin can add and remove users but cannot see user passwords. A user who forgets a password cannot recover it; remove the user and add it again.
- Each user has a separate library and media folder. The admin cannot read other users' libraries in the player or in **Server settings**.
- Keep the data volume and backups private; they contain your playlists, listening history and user list.
- The website does not depend on Brave or on Brave Playlist. It only uses the open source code in this repository.
