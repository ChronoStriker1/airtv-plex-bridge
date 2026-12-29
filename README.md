# AirTV 2 Plex Bridge

Use an AirTV 2 to watch over-the-air channels in Plex. The bridge exposes your existing channel lineup as an HDHomeRun-compatible tuner and streams video directly from the AirTV.

- Up to two simultaneous streams, shared with Sling.
- H.264 video and AAC audio over your local network.
- Automatic tuner discovery in Plex, with manual setup available.
- An M3U playlist for compatible players.

This is an unofficial project. Live playback has been tested in Plex Web; scheduled recordings, other Plex clients, and long-running sessions still need testing.

## Requirements

- An AirTV 2 connected to an antenna, with setup and channel scanning completed in Sling.
- A Plex Media Server with Live TV & DVR available.
- A computer that can reach both Plex and the AirTV.
- [Bun](https://bun.sh) to import device credentials or run the bridge directly.
- Docker Compose on Linux for the container setup below.

## How it works

The bridge reads the channel lineup from the AirTV and presents it through
HDHomeRun discovery and lineup endpoints. When Plex requests a channel, it
opens an authenticated tuner session with the AirTV and forwards the MPEG-TS
stream over HTTP. Closing playback releases that tuner. The bridge waits up to 45 seconds for the first video data before reporting a tuning failure. Closing playback during that wait cancels the request.

The bridge does not transcode video or supply a program guide. Plex handles
guide selection and any client-specific transcoding. Channel scanning stays
in Sling; restart the bridge after changing the lineup.

## Setup

### 1. Get the device credentials

Clone or download this repository, open its directory, and install dependencies:

```sh
git clone https://github.com/ChronoStriker1/airtv-plex-bridge.git
cd airtv-plex-bridge
bun install --frozen-lockfile
```

The bridge needs the **AirTV device password**, which is different from your Sling account password.

To import it, capture your AirTV's TCP traffic while the Sling app connects and starts playback. Save the capture as a classic PCAP file at `.local/sling.pcap`. It must include the start of the connection. If Sling connects through a relay, capture traffic on the AirTV side, for example at your router.

Replace `AIRTV_IP` with the AirTV's local IP address:

```sh
bun start analyze-capture .local/sling.pcap AIRTV_IP
bun start channels AIRTV_IP
```

The importer saves `.local/credentials.json`. Keep this file and packet captures private. The tablet or phone is no longer needed once credentials are imported.

### 2. Start the bridge

On the computer that will run the bridge, place the credential file in this repository's `.local/` directory. Create a `.env` file:

```dotenv
AIRTV_HOST=AIRTV_IP
BRIDGE_URL=http://BRIDGE_IP:8098
```

Replace both placeholders with local IP addresses. `BRIDGE_IP` is the computer running the bridge, and must be reachable from Plex.

```sh
docker compose up -d --build
```

The container restarts automatically with Docker. To view logs or stop it:

```sh
docker compose logs -f
docker compose down
```

**Without Docker**, run this from the repository directory:

```sh
bun start serve AIRTV_IP http://BRIDGE_IP:8098
```

### 3. Add it to Plex

1. Open **Settings → Live TV & DVR** in Plex.
2. Add the discovered tuner. If it does not appear, enter `BRIDGE_IP:8098` manually.
3. Select your ZIP code and local broadcast guide.
4. Review the channel mapping, then open **Live TV** to watch.

For other compatible players, use `http://BRIDGE_IP:8098/lineup.m3u`.

## Troubleshooting

| Problem | Check |
| --- | --- |
| Plex cannot find the tuner | Add it manually and confirm Plex can reach the bridge on TCP 8098. Automatic discovery uses UDP 65001. |
| Authentication fails | Confirm the capture included the beginning of a Sling connection and the importer saved device credentials. |
| Channels do not load | Confirm Sling completed its channel scan and the bridge can reach the AirTV on TCP 5401. |
| All tuners are in use | Stop an existing stream in Plex or Sling. Both apps share the AirTV's two tuners. |
| Playback fails | Check the container logs and `http://BRIDGE_IP:8098/healthz` for the last stream error. |

Keep the bridge on a trusted network. Its HTTP streams have no authentication.

## Development

```sh
bun run typecheck
bun test
```

Protocol references: [Slinger](https://github.com/GerryDazoo/Slinger) and [libhdhomerun](https://github.com/Silicondust/libhdhomerun).
