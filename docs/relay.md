# Tetherline Relay: running it

The relay lets you use Tetherline from anywhere by signing in with GitHub, with no Tailscale and no open ports. Computers dial out to it, phones sign in through it, and it forwards **end-to-end encrypted** frames between devices of the same GitHub account.

The wire protocol that every part follows is in [relay-protocol.md](relay-protocol.md). This page covers how the relay works inside, how to deploy it, and what it stores.

## How it works

```
 Phone ──HTTPS: Sign in with GitHub──► Relay ──OAuth──► github.com
   │                                    ▲
   └──WSS (ciphertext)──► Relay ◄──WSS──┘ Bridge in VS Code (outbound only)
```

| File | Role |
|---|---|
| `relay/src/core.mjs` | Everything shared: sign-in, tokens, the per-account `Room`, routing, HTTP routes. It uses web-standard APIs only, so it runs in Node and in Cloudflare Workers. |
| `relay/src/worker.mjs` | Cloudflare Workers. There is **one Durable Object per GitHub account** (`AccountRoom`, SQLite-backed, so it runs on the free plan). Its sockets use the Hibernation API, so an idle account costs nothing, and pings are answered without waking it. While sockets are open, an alarm closes the ones that went silent for 75 s. |
| `relay/src/node.mjs` | Node and Docker. State is a single JSON file, and sockets are served by the bridge's dependency-free `ws.js`. |
| `relay/test/` | `node --test 'relay/test/*.test.mjs'`. This runs the Node relay end to end against a fake GitHub, plus the Workers adapter on a fake runtime. |

**Signing in:**

1. **Phone.** The relay sends the browser to GitHub with a signed, 10-minute `state`, asking for no scopes, so it only learns your public profile.
2. GitHub sends the browser back. The relay swaps the code for a token, reads `GET /user` once, and **revokes the token straight away**.
3. The relay redirects to the app with a one-time `relay_login` code in the URL **fragment**. Browsers never send fragments to servers or in a `Referer`.
4. The app exchanges that code for a device token.

**Computer:** GitHub's device flow with the relay's own OAuth app. VS Code shows a short code, you enter it at `github.com/login/device`, and the relay polls GitHub for the token, reads `GET /user` once and revokes it. The relay never accepts a GitHub token minted for another app, so a token some other site holds for you can't add devices to your account.

**Isolation.** Each account's devices, codes and sockets live only in that account's Room. A frame addressed to a device of another account is never delivered; the sender just gets `{t:'offline'}`.

**Being signed in is not enough to control a computer.** Each phone is approved once on each computer, after comparing a safety code (see the protocol, §3).

### Codes and secrets

None of these are short numbers.

| What | Strength | Looks like |
|---|---|---|
| Device token (`gh<id>.<device>.<secret>`) | 256 random bits, base64url (letters, digits, `-`, `_`). Only `sha256(secret)` is stored. | `gh123.Xk2…` |
| `relay_login` code | 192 random bits, base64url. Single use, 2 minutes, only its hash is stored. Bound to the app instance with PKCE (below). | `gh123.q9Z…` |
| OAuth `state` | HMAC-SHA256 with `STATE_SECRET`, expires in 10 minutes. | — |
| Safety code shown on both screens | 60 bits from both keys and two commit/reveal nonces, Crockford base32: letters **and** digits, with no look-alikes (`I L O U`). | `K7QF-9XWM-H3RD` |

Secrets are compared in constant time. Tokens are sent in the `Authorization` header or the WebSocket subprotocol, never in a URL, and the relay never logs them.

### PKCE binding

The web and Android apps bind the `relay_login` code to themselves:

1. Make a random `verifier` of 43 to 128 characters from `A-Z a-z 0-9 - . _ ~`.
2. Open `/auth/github?return=…&challenge=<base64url(sha256(verifier))>`.
3. Send `verifier` along with `code` to `POST /api/login`.

A code issued this way is useless to anyone who intercepts it, for example another Android app that registered `tetherline://`. A wrong or missing verifier spends the code. Return addresses that aren't `https://` (app links) are refused without a challenge. `GET /api/info` reports `pkce: true`.

### Limits

| Limit | Value |
|---|---|
| Sign-in attempts (`/api/login`, `/api/login/device`) | 20 per minute per IP (`LOGIN_PER_MINUTE`); device-flow polls have their own budget of the same size |
| Failed token checks | 60 per 10 minutes per IP, then 429 |
| Devices per account | 50 (`MAX_DEVICES`) |
| Live sockets per device | 5 |
| Traffic per socket | 3000 frames or 200 MB per minute, then close code 4008 |
| Frame size | 24 MB; larger frames are dropped |

On Workers the per-IP limits are kept per isolate. For a hard limit, add a Cloudflare rate-limiting rule; the free plan includes one. Point it at `/api/login*` and `/auth/*`.

## Deploy on Cloudflare (free)

You need a Cloudflare account, a GitHub account, and Node 22+ locally, or you can let GitHub Actions deploy.

### 1. Create a free Cloudflare account

1. Sign up at <https://dash.cloudflare.com/sign-up>. No card is needed for the free Workers plan.
2. Open **Workers & Pages** once, and pick your `workers.dev` subdomain.
3. Your relay will be at `https://relay.<subdomain>.workers.dev`. That address is your `PUBLIC_URL`.

### 2. Create the GitHub OAuth App

1. Go to **GitHub → Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Fill it in:
   - **Application name:** `Tetherline`
   - **Homepage URL:** your web app, for example `https://deep-zspace.github.io/tetherline/`
   - **Authorization callback URL:** `{PUBLIC_URL}/auth/github/callback`, for example `https://relay.<subdomain>.workers.dev/auth/github/callback`
   - Turn **Enable Device Flow** on. Computers sign in with it.
3. Note the **Client ID**, then use **Generate a new client secret** and copy the secret. You'll only see it once.

### 3. First deploy and secrets (from your computer)

```sh
cd relay
npx wrangler@4 login                       # opens Cloudflare in the browser
npx wrangler@4 deploy --var GITHUB_CLIENT_ID:<client id>
npx wrangler@4 secret put GITHUB_CLIENT_SECRET     # paste the OAuth client secret
openssl rand -base64 48 | npx wrangler@4 secret put STATE_SECRET
```

`STATE_SECRET` signs sign-in state. It must be at least 32 characters, and GitHub sign-in stays off until it is set. Secrets are stored encrypted by Cloudflare. They are never in `wrangler.toml` or the repository.

Check that it works: `curl https://relay.<subdomain>.workers.dev/api/info` should show `"github":true`.

**If your web app is not at `https://deep-zspace.github.io/tetherline/`,** edit `RETURN_URLS` in `relay/wrangler.toml`. It is a comma-separated list of the addresses sign-in may return to:

- Keep `tetherline://auth` for the Android app.
- Each entry must be `https://`, or `http://` on localhost only.

### Deploy from GitHub only (no Node on your computer)

Everything above can run in GitHub Actions instead of `npx wrangler` on your machine. Add these under **Settings → Secrets and variables → Actions** (or with `gh secret set` / `gh variable set`), then run the **Relay** workflow (Actions → Relay → Run workflow):

| Kind | Name | Value |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | A Cloudflare API token from the **Edit Cloudflare Workers** template |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account ID (dashboard → Workers & Pages, right side) |
| Secret | `RELAY_GITHUB_CLIENT_SECRET` | The OAuth App's client secret |
| Secret | `RELAY_STATE_SECRET` | 48+ random characters, e.g. `openssl rand -base64 48` |
| Variable | `RELAY_GITHUB_CLIENT_ID` | The OAuth App's client ID |
| Variable | `RELAY_PUBLIC_URL` | `https://relay.<subdomain>.workers.dev` |

The workflow deploys the Worker, then uploads the two secrets to Cloudflare through stdin (never on the command line or in the log).

### 4. Deploys from GitHub Actions (optional)

`.github/workflows/relay.yml` tests every change to `relay/**`. On pushes to `main`, it also deploys, but only once these are set:

1. **Create a Cloudflare API token.** Go to **My Profile → API Tokens → Create Token** and use the **Edit Cloudflare Workers** template, limited to your account.
2. **Add the repository secrets.** Go to **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN`: the token from step 1.
   - `CLOUDFLARE_ACCOUNT_ID`: shown on the Workers & Pages overview.
3. **Add the repository variables.** On the **Variables** tab:
   - `RELAY_GITHUB_CLIENT_ID`: the OAuth Client ID.
   - `RELAY_PUBLIC_URL` (optional): set it if you use a custom domain.
4. **Set the secrets once.** `GITHUB_CLIENT_SECRET` and `STATE_SECRET` are still set with `wrangler secret put` (step 3), and later deploys keep them.

Without `CLOUDFLARE_API_TOKEN`, the deploy job just prints that it skipped.

### 5. Point Tetherline at your relay

- **VS Code:** set `tetherline.relayUrl` to your `PUBLIC_URL`, then run **Tetherline: Sign In with GitHub**.
- **Web app:** in its relay setting, enter your `PUBLIC_URL`. A hosted copy can ship it as the default: build it with `RELAY_URL=https://… scripts/build-web.sh`, or set the repository variable `RELAY_PUBLIC_URL` and the Pages workflow does it. The page's address must be in `RETURN_URLS`.
- **Android app:** it has its own settings (its page has its own storage), so the relay is either baked in at build time (`RELAY_URL=https://… android/build.sh`; the release workflow passes `RELAY_PUBLIC_URL`) or entered under Settings → Relay server in the app. Sign-in returns through `tetherline://auth`.

### Updating and removing

- **Update:** run the same `npx wrangler@4 deploy --var GITHUB_CLIENT_ID:<client id>` again, or push to `main`. Leaving out `--var` would unset the client ID, and GitHub sign-in would turn off.
- **Roll back:** `npx wrangler@4 rollback`.
- **Remove:** `npx wrangler@4 delete` deletes the Worker and all relay data. Everyone has to sign in again on a new relay.

## Self-host with Docker

The image is `node:24-alpine`, runs as the unprivileged `node` user, has no npm dependencies, and keeps its state in `/data/relay.json` (mode 0600). Build it from the **repository root**, because it includes the bridge's `ws.js`:

```sh
docker build -f relay/Dockerfile -t tetherline-relay .
docker run -d --name tetherline-relay --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v tetherline-relay:/data \
  -e PUBLIC_URL=https://relay.example.com \
  -e GITHUB_CLIENT_ID=<client id> \
  -e GITHUB_CLIENT_SECRET=<client secret> \
  -e STATE_SECRET="$(openssl rand -base64 48)" \
  -e TRUST_PROXY=1 \
  tetherline-relay
```

For a bind mount instead of a named volume, give the folder to uid 1000: `chown 1000:1000 ./data && chmod 700 ./data`.

**Always serve it over HTTPS.** Bind it to `127.0.0.1`, as above, and put a reverse proxy in front. Caddy obtains certificates by itself:

```
relay.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

- Set `TRUST_PROXY=1` only when exactly one proxy sits in front. The relay then takes the client address from the **last** `X-Forwarded-For` entry.
- The OAuth callback is `https://relay.example.com/auth/github/callback`.
- One Node process holds all live sockets, so run a single instance.

**Without Docker:** `node relay/src/node.mjs`, with the same environment variables. `DATA_FILE` defaults to `./relay-data.json`.

### Settings

| Variable | Where | Meaning |
|---|---|---|
| `PUBLIC_URL` | both | Public `https://` address of the relay. Workers default: the address it's reached at. Node default: `http://127.0.0.1:<port>`, which is for testing only. |
| `GITHUB_CLIENT_ID` | both | OAuth App client ID. A public value. |
| `GITHUB_CLIENT_SECRET` | both, **secret** | OAuth App client secret. |
| `STATE_SECRET` | both, **secret** | At least 32 characters, signs OAuth state. Node makes a random one per process if unset, which means sign-ins in flight fail after a restart. |
| `RETURN_URLS` | both | Comma-separated return-address prefixes. Default: `https://deep-zspace.github.io/tetherline/,tetherline://auth`. |
| `MAX_DEVICES` | both | Devices per account. Default 50. |
| `LOGIN_PER_MINUTE` | both | Sign-in attempts per IP per minute. Default 20. |
| `DATA_FILE`, `PORT`, `HOST`, `TRUST_PROXY` | Node | State file, listen address, and trusting one reverse proxy. |

There is no test or debug mode that relaxes any check. A deployed relay always behaves as tested.

## Privacy: what the relay stores

**Stored, per account:**

- Your GitHub numeric id, login, display name and avatar URL.
- For each device:
  - its id, kind (phone or computer) and name;
  - its **public** key;
  - the creation and last-seen times;
  - `sha256` of its token secret.
- Unredeemed sign-in codes, as hashes, until they expire.
- If a phone turned on closed-app notifications: its Web Push endpoint, and the account's VAPID key pair (made by the relay, used only to sign empty pushes).

**Seen in passing but never stored:** which devices are online, the sizes and timing of encrypted frames, and IP addresses (kept in memory for rate limits only).

**Never seen:**

- Your messages, code, approvals, images or Claude credentials. Frames are AES-GCM encrypted between your devices.
- Your GitHub token. The OAuth token (web flow or device flow) is revoked right after the one `GET /user` call.

The relay writes no logs of its own. On Cloudflare, Workers observability is off in `wrangler.toml`.

**Removing your data:** sign out on each device, or remove devices from a signed-in computer (`DELETE /api/devices/{id}`; phones can only remove themselves). The account record (your public GitHub profile) stays until the operator deletes it. On Docker, that means removing the `gh<id>` entry from `relay.json`; on Cloudflare, deleting the Worker.
