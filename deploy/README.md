# Running the side projects on a VPS

Pages stay on Cloudflare (the portfolio). Only the small servers run here.

| Address | Service in the tunnel | Now on Render as |
|---|---|---|
| `sunaan-api.aashutoshbhattarai.com.np` | `http://sunaan:4747` | groove-0flt |
| `juwa-api.aashutoshbhattarai.com.np` | `http://juwa:8787` | juwa-server |
| `kudaan-api.aashutoshbhattarai.com.np` | `http://kudaan:8000` | rightrightright-relay |
| `khelaan-api.aashutoshbhattarai.com.np` | `http://khelaan:8787` | khelaan-relay |

## Which VPS

Games can share the client VPS: they are tiny and capped. Put Sunaan on its own cheap VPS
(1 CPU, 1 to 2 GB RAM, 20 GB disk). It streams from YouTube against YouTube's terms, so a complaint or a
blocked address must never touch the machine that runs client products.

## Steps

1. Install Docker: `curl -fsSL https://get.docker.com | sh`
2. `git clone https://github.com/Aashu9019/Sunaan.git && cd Sunaan/deploy && cp .env.example .env`
3. Cloudflare dashboard, Zero Trust, Networks, Tunnels: create a tunnel (one per VPS), put its token in `.env`,
   and add the public hostnames from the table that run on that VPS.
4. Fill in `GROUP_KEY` and `DATABASE_URL` with the same values as on Render, so tokens and group playlists carry over.
5. Start:
   - Sunaan: `docker compose --profile sunaan up -d --build`
   - Games: clone `juwaa`, `Rightrightright` and `khelaan` into `deploy/src/`, then `docker compose --profile games up -d --build`
6. Check: `curl https://sunaan-api.aashutoshbhattarai.com.np/api/health` prints `ok`.

The Sunaan app and website try the VPS first and fall back to Render, so they switch over by themselves.
The games have their Render address built in, so change it only after their VPS address answers:
`juwa/config.js`, `games/src/config.js`, and the Khelaan build.

Update later: `git pull && docker compose --profile sunaan up -d --build`

## YouTube blocks and cookies

No setup is immune, but these keep blocks rare:

- Songs load without an account, using the `pot` helper. Leave `YTDLP_COOKIES` empty at first.
- Every played song is kept on disk, so YouTube is asked once per song.
- yt-dlp updates itself daily. An old version is the most common reason for failures.
- After three bot checks in a row the server stops asking for ten minutes.
- Keep the group key private and the group small.

If songs still fail, add cookies from a spare Google account, never your main one, because YouTube can ban it:

1. Open one private window and sign in to YouTube.
2. In the same tab open `https://www.youtube.com/robots.txt`.
3. Export the cookies for `youtube.com`, then close the window and never use that session again.

Cookies kept changing because the session stayed open in a browser, and YouTube rotates those.

`/api/cookies` shows the state: `pot`, `lastOk`, songs `cached`, and `pausedUntil`.

Cloudflare's standard terms limit serving large amounts of audio through its proxy. A small group is unlikely to
matter. If it ever does, serve Sunaan with a normal reverse proxy and a DNS-only record instead.
