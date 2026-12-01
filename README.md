# Discord Auto Bump Selfbot
[<img src="https://img.shields.io/github/license/appu1232/Discord-Selfbot.svg">](https://github.com/MonkoTubeYT/Disboard-Auto-Bump-Selfbot/blob/main/LICENSE)

A selfbot that automatically bumps on **Disboard** (every 2 hours) and **Discadia** (every 24 hours). Each configured channel is bumped on both services independently, on their own cooldowns.
# WARNING
Selfbots are against Discord's Terms of Service.
Which can be found at https://discord.com/guidelines and https://discord.com/terms

This code is strictly educational.

I am not liable for any accounts that get moderated by Discord due to the use of this selfbot.

# Setup
Copy **.env.example** to **.env** and fill it in:
```
TOKENS=
BUMP_CHANNELS=
```
**TOKENS** — one or more alt-account user tokens, comma-separated for multiple accounts. Bumps are spread across accounts (least-recently-used first).

**BUMP_CHANNELS** — one or more channel IDs to send **/bump** in, comma-separated for multiple servers. Each channel is bumped on every service independently.

> Single-value `TOKEN` / `BUMP_CHANNEL` are still accepted as a fallback.

Each bump waits for the service to confirm (or report its remaining cooldown) before scheduling the next one, retrying only if no reply arrives. Cooldowns are persisted to **state.json**, so restarting the bot won't reset timers or cause premature re-bumps.

Anti-detection measures:
- Up to 1 hour of random jitter on bump scheduling
- 3–15 second human-like delay before each slash command
- Staggered account logins (5–15 seconds apart)
- Reconnect-safe event handling (no duplicate bumps on WebSocket drops)

# Running

With Docker (recommended):
```
docker compose up -d --build
```
The container restarts automatically and mounts **state.json** so cooldowns survive restarts. Set the timezone in **docker-compose.yml** (`TZ`).

Without Docker:
```
npm ci
npm start
```

# How to get user token
1. Open Discord
2. Press `CTRL+SHIFT+I` to open the Developer Console
3. Copy and paste the code below into the console to automatically copy your user token to the clipboard.
```js
window.webpackChunkdiscord_app.push([
  [Math.random()],
  {},
  req => {
    if (!req.c) {
      console.error('req.c is undefined or null');
      return;
    }

    for (const m of Object.keys(req.c)
      .map(x => req.c[x].exports)
      .filter(x => x)) {
      if (m.default && m.default.getToken !== undefined) {
        return copy(m.default.getToken());
      }
      if (m.getToken !== undefined) {
        return copy(m.getToken());
      }
    }
  },
]);
console.log('%cWorked!', 'font-size: 50px');
console.log(`%cYou now have your token in the clipboard!`, 'font-size: 16px');
```
