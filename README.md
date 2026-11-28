# SNAKEVERSE – Cloudflare edition

Website and multiplayer server in one project. Upload to GitHub, connect it to
Cloudflare once, and it is live for everyone. No other host, no address to edit.

```
wrangler.jsonc          Cloudflare settings
package.json
package-lock.json
src/worker.js           connections, matchmaking, game loop
src/room.js             game rules
public/index.html
public/style.css
public/game.js
public/multiplayer.js
```

## Put it live
1. Create a GitHub repository and upload **everything inside this folder**, keeping `src/` and
   `public/`. `wrangler.jsonc` must be at the top level. On a computer, drag the files and folders
   into "Add file → Upload files". On a phone, use "Add file → Create new file", type the full
   path (for example `src/worker.js`) and paste the contents.
2. Cloudflare dashboard → **Workers & Pages** → **Create application** → **GitHub** →
   pick the repository.
3. Project name: **snakeverse** (it must match `name` in `wrangler.jsonc`).
   Build command: empty. Deploy command: `npx wrangler deploy`.
4. **Save and Deploy**, then open the `workers.dev` address and share it.

This is a **Workers** project, not a **Pages** project. Pages alone cannot run the game arena.
Every later push to GitHub redeploys automatically. A redeploy ends the games in progress.
Your own domain: open the Worker → Settings → Domains & Routes.

## Settings (`vars` in wrangler.jsonc)
| Name | Default | Meaning |
|---|---|---|
| MAX_ROOMS | 2 | number of arenas |
| MAX_PLAYERS_PER_ROOM | 30 | players in each arena |
| BOTS | 10 | bots in a quiet arena (labelled BOT), 0 turns them off |
| FOOD | 3500 | food per arena |
| LOCATION_HINT | apac | preferred region when an arena is first created |
| WORLD_RADIUS | 6000 | map size |
| ALLOWED_ORIGINS | none | other websites allowed to connect |

## Free plan limits
Cloudflare's free plan allows 100,000 Durable Object requests per day (20 incoming game
messages count as 1) and 13,000 GB-seconds of running time per day. Estimated from this game:
about 55 player-hours per day, and about 28 arena-hours per day, whichever runs out first.
Past a limit, requests fail until the reset at 00:00 UTC (5:30 AM in India).
These are calculations, not measurements. Watch usage in the dashboard; upgrade if you outgrow it.

## Notes
- Each arena runs in one location. Players far from it will see higher ping.
- The 30-player arena size was tested only in Cloudflare's local runtime, not on the live network.
- Uses standard WebSockets in place of Socket.IO and Node.js, which this setup does not run.
- Test on a computer: `npm install`, then `npm run dev`.

## Not built yet
Other maps and modes, private rooms, power-ups, events, more cosmetics, chat and friends,
daily/weekly leaderboards, database, monetization, music.
