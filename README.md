# AirTV 2 → Plex bridge

A custom native-protocol bridge that presents an AirTV 2 as an HDHomeRun-compatible tuner to Plex. Requires an AirTV already configured through Sling, its device credentials, Bun, and network access from the bridge to the AirTV on TCP 5401.

## Development status

Physical-device results from September 8, 2026:

- Discovered the AirTV, imported its device login from the owner's app traffic, authenticated, and retrieved 32 broadcast channels.
- Acquired tuners and received local MPEG-TS containing H.264 video and AAC audio. FFmpeg decoded a 1920×1080 sample.
- Deployed the bridge to the Plex host. Plex registered the tuner, imported its channel lineup, and matched all 32 channels to the local broadcast guide.
- Plex Web played one live channel and switched to another. Server readback confirmed playback and AAC audio passthrough.
- Three sequential native acquisitions produced clean 1080p H.264/AAC samples. A second HTTP channel streamed while Plex played the first; a third request returned HTTP 503. Both slots released after playback stopped.
- Sling on the owner's Android tablet played successfully after the Plex tests.

**Live playback is working in Plex.** The bridge runs on the Plex host with automatic container restart enabled. Initial development left stale tuner allocations after disconnects, cleared by a device power cycle. Explicit same-session stream-stop before logout fixed the observed lifecycle problem. The bridge waits for cleanup before reusing a slot and during service shutdown. A socket-level regression test verifies stop acknowledgement ordering and repeated close calls.

Scheduled recordings, long-duration stability, closed-caption quality, and Plex clients other than Plex Web have not been verified. Two simultaneous streams were tested using Plex Web plus an HTTP media consumer.

## Run locally

```sh
bun install --frozen-lockfile
bun start discover DEVICE_IP
bun start analyze-capture .local/sling.pcap DEVICE_IP
bun start channels DEVICE_IP
bun start serve DEVICE_IP http://BRIDGE_IP:8098
```

`analyze-capture` accepts classic PCAP traffic from your own Sling app and AirTV. It reassembles native TCP control messages and saves the device username/password in `.local/credentials.json` with mode 0600. This is the device password, not your Sling account password. A capture must include the start of an authenticated control session. Routed app connections may use a cloud relay; capture on the AirTV side of that connection. TLS interception is not required for this native protocol.

Alternatively, supply `AIRTV_DEVICE_PASSWORD`, which uses the device username `admin`. `inspect-auth DEVICE_IP` performs a single login and logout without acquiring a tuner. Without saved credentials or the environment variable, inspection tries an empty password once.

HTTP endpoints:

| Path | Purpose |
| --- | --- |
| `/discover.json` | HDHomeRun device identity and tuner count |
| `/lineup.json` | Channel numbers, names, and playback URLs |
| `/lineup_status.json` | Existing antenna lineup status |
| `/auto/v5.1` | Live MPEG-TS for channel 5.1 |
| `/lineup.m3u` | Playlist for other media consumers |
| `/healthz` | Startup readiness, channel count, active sessions, last stream error |

Health readiness means the channel list loaded at startup. It does not prove current tuner availability or playable media. The bridge allows up to two concurrent requests and never evicts an existing Sling viewer. Plex and Sling share the device's two physical tuners. UDP 65001 provides HDHomeRun discovery. Set `AIRTV_BRIDGE_ID` to a distinct valid HDHomeRun ID if running multiple bridge instances.

## Deploy on the Plex host

The supplied Compose configuration uses Linux host networking. Place the imported credential file in `.local/credentials.json` on that host, then set these values in an ignored `.env`:

```dotenv
AIRTV_HOST=DEVICE_IP
BRIDGE_URL=http://PLEX_HOST_IP:8098
```

```sh
docker compose up -d --build
docker compose logs -f
docker compose down
```

The container runs with a read-only filesystem, no Linux capabilities, a read-only credential mount, and a 30-second shutdown grace period. Keep the bridge on a trusted network; its HTTP streams have no authentication.

In Plex, add the bridge under Settings → Live TV & DVR using `BRIDGE_IP:8098`, select your ZIP code and local broadcast listings, and review the channel mapping. Use the server's reachable LAN address in `BRIDGE_URL`, since Plex consumes those advertised stream URLs.

## Verify

```sh
bun run typecheck
bun test
# Uses one tuner repeatedly and writes private media samples. Requires ffprobe.
bun scripts/verify-stream.ts DEVICE_IP 5.1
```

The hardware script performs three acquisitions in sequence to expose leaked slots on a two-tuner device. It requires actual H.264 media and awaits stream-stop cleanup each time. Follow with real Plex playback, channel changes, two concurrent players, and a Sling playback check. Sample decoding alone does not prove Plex compatibility.

## Protocol and privacy

The bridge implements UDP discovery, TEA login encryption, the negotiated session-key transform, native channel/encoder controls, and a local stream socket. It requests 1080 video at 8 Mbps with 96 kbps AAC; actual output depends on device and broadcast behavior. It does not depend on a running phone/tablet after credentials are imported.

`.local/`, `.audit/`, `.env`, captures, and dependencies are ignored by Git and excluded from the Docker build. Keep addresses, Finder IDs, credentials, app binaries, and captured account tokens out of source and test fixtures. No proprietary SDK code is distributed. The local development evidence is in `.audit/development.tsv`.

References used for protocol research:

- [GerryDazoo/Slinger](https://github.com/GerryDazoo/Slinger), legacy discovery and native protocol.
- [Wheeler and Needham's TEA specification](https://www.cl.cam.ac.uk/techreports/UCAM-CL-TR-355.html).
- [SiliconDust libhdhomerun](https://github.com/Silicondust/libhdhomerun), discovery framing and device-ID checksum.
- [Sling AirTV connection help](https://www.sling.com/help/en/troubleshooting/airtv-help/error-16-31).
