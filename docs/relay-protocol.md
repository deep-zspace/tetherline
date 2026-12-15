# Tetherline Relay: protocol

The relay lets people use Tetherline from anywhere by signing in with GitHub, with no Tailscale and no open ports. Computers dial out to the relay, phones sign in with GitHub, and the relay forwards **end-to-end encrypted** frames between devices of the same GitHub account.

What the relay can and can't see:

- It never sees messages, code, approvals or images.
- It never sees Claude credentials, which stay on each computer.
- It sees accounts, device names and public keys, who is online, and frame sizes.

```
 Phone (web app / Android) ──WSS──► Relay ◄──WSS── Bridge (VS Code), outbound only
          └──────────── AES-GCM end-to-end, relay sees ciphertext ────────────┘
```

Code:

| Part | Files |
|---|---|
| Relay | `relay/src/core.mjs` (shared logic), `relay/src/node.mjs` (Node/Docker), `relay/src/worker.mjs` (Cloudflare) |
| Crypto, both device sides | `extension/web/e2e.js` |
| Computer side | `extension/bridge/relay-link.js` |
| Phone side | `extension/web/app.js` (`RelayHub`, `RelayChannel`) |

## 1. Device ↔ relay

### Sign-in

The relay only accepts GitHub sign-ins it ran itself, with its own OAuth app. A GitHub token from any other app (or a personal access token) is never accepted.

**Phone or web app (GitHub OAuth web flow with PKCE):**

1. Make a random `verifier` (43 to 128 characters of `A-Z a-z 0-9 - . _ ~`) and keep it with the pending sign-in.
2. Open `GET {relay}/auth/github?return={returnUrl}&challenge={base64url(sha256(verifier))}`. `returnUrl` must start with one of the relay's `RETURN_URLS`, for example `https://deep-zspace.github.io/tetherline/` or `tetherline://auth`. A return address that isn't `https://` (an app link any installed app could claim) **must** carry a challenge.
3. GitHub redirects back to `{returnUrl}#relay_login={code}&relay={relayUrl}`. `code` is single use and valid for 2 minutes.
4. Exchange it: `POST {relay}/api/login {code, name, publicKey, verifier}` → `{device, token, account: {login, name, avatar}}`. A wrong or missing verifier spends the code.

**Computer (VS Code or the standalone bridge): GitHub device flow.**

1. `POST {relay}/api/login/device {}` → `{handle, userCode, verificationUri, interval, expiresIn}`. `verificationUri` is always `https://github.com/login/device`; clients refuse any other page. `handle` is signed by the relay and carries GitHub's device code.
2. The user enters `userCode` on that page.
3. Poll every `interval` seconds: `POST {relay}/api/login/device/poll {handle, name, publicKey, token?}`. `202 {pending, interval?}` means keep waiting (a larger `interval` means slow down); `200` returns the same shape as `/api/login`; `403` cancelled on GitHub; `410` expired.

The relay gets the OAuth token from GitHub itself, reads `GET api.github.com/user` once and revokes it. No GitHub token ever passes through the computer.

**Keeping a device id.** A device keeps its id on a new sign-in only by sending its current device token as `token`, for the same kind and public key. Without that proof (a public key alone proves nothing, since every device sees every key in presence), the sign-in is a new device. When a token is replaced this way, sockets still open with the old one are closed with 4002.

`POST /api/login/github-token` is gone (`410`).

**Tokens:**

- Format: `gh<githubUserId>.<deviceId>.<secret>`. The relay stores only `sha256(secret)`.
- Send as `Authorization: Bearer <token>` over HTTP, and in the WebSocket subprotocol `rt.<token>`.

**Authenticated HTTP:**

- `GET /api/me`
- `GET /api/devices` → `{devices: [{id, kind, name, publicKey, created, lastSeen, online}], you}`
- `DELETE /api/devices/self` (sign out). `DELETE /api/devices/{id}` removes another device, and only a **computer** may do that (`403` for phones); any device may remove itself.

### Live socket

Connect with `new WebSocket(relay.replace(/^http/, 'ws') + '/ws', ['tetherline-relay', 'rt.' + token])`.

| Direction | Frame |
|---|---|
| relay → device | `{t:'presence', devices:[…]}`, sent on connect and whenever any device of the account connects, disconnects, is added or is removed |
| relay → device | `{t:'msg', from, data}` |
| relay → device | `{t:'offline', to}`, when the target device isn't connected |
| relay → device | `{t:'pong'}` |
| device → relay | `{t:'msg', to, data}`, to another device of the same account |
| device → relay | `{t:'ping'}`, every 25 s |
| computer → relay | `{t:'push'}`: wake this account's offline phones (Web Push, see below). Ignored from phones |

Both relays close sockets that have been silent (no frame and no ping) for 75 s, so presence stays true after a device drops off the network without closing its socket.

**Close codes:**

| Code | Meaning | What the device does |
|---|---|---|
| 4001 | The device was removed | Treat as signed out (the computer keeps its key and approved phones until the user decides, see §3) |
| 4002 | The token was replaced by a newer sign-in of this device | Reconnect |
| 4008 | Rate limit exceeded | Reconnect with backoff |

A handshake rejected with 401 means the token is invalid: treat it as signed out.

The web app keeps one relay connection per browser: tabs share the phone's device id and key, so only the tab holding the `tetherline-relay` Web Lock connects, and the others say Tetherline is open in another tab.

### Web Push (waking offline phones)

Pushes carry **no payload**. The phone's service worker shows a generic "Claude needs you", and the app fetches the details end-to-end encrypted once opened. So the relay never holds the phone's push encryption keys, and the push service learns only that something happened.

| Request (phone, `Authorization: Bearer <token>`) | |
|---|---|
| `GET /api/push/key` | `{key}`: this account's VAPID public key (base64url, uncompressed P-256). Made on first use and kept in the account's storage |
| `POST /api/push {endpoint}` | Store this phone's push endpoint. Only `https` endpoints of known push services (FCM, Mozilla, Apple, Windows) are accepted, so the relay can't be pointed at other hosts |
| `DELETE /api/push` | Forget it (also forgotten when the device is removed) |

On `{t:'push'}` from a computer, the relay sends an empty `POST` with `TTL: 3600`, `Urgency: high` and a VAPID `Authorization` (RFC 8292, ES256) to every subscribed phone that has no open socket, at most once per phone per 15 s. A `404` or `410` drops the subscription. The bridge sends `push` when something starts waiting for an answer (a permission, a question, a new phone to approve), at most once per 15 s.

## 2. Device ↔ device: inside `data`

All of this uses `extension/web/e2e.js`, which works in the browser and in Node.

1. **Keys.** Each device has an ECDH P-256 key pair.
   - **Phone:** the private key is non-extractable, kept in IndexedDB. Every sign-in makes a new one.
   - **Computer:** the key is a JWK in `~/.tetherline/relay.json`, mode 0600.
2. **Pair key.** `deriveKey(myPrivate, theirPublicKey, myId, theirId)` produces the AES-GCM key. Use the public key from the relay's presence list, checked against a pinned key (see Trust).
3. **Session (`Channel`).**
   - The phone sends `await ch.hello({name, login})`.
   - The computer answers with `await ch.welcome(status, extra)`. `status` is one of:
     - `'approved'`, after which data flows;
     - `'pending'`, during approval (see the safety code exchange below);
     - `'denied'`, or `'denied'` with `extra = {reason: 'busy'}` when too many requests are already waiting (no cooldown; the phone asks again later).
   - After the first welcome, both sides send `await ch.seal(payload)` and read with `await ch.open(data)`. Before approval the computer only accepts the safety code nonce.
   - The phone sends a fresh `hello` after every reconnect, whenever the computer comes back online, and when a request on an approved session gets no answer within 45 s (at most every 10 s).
   - If the computer's own relay socket drops and comes back while the relay never reported it offline, the computer resumes the approved session when the phone keeps using it.
4. **Replay protection** is built into `Channel`: a session id from the phone, a nonce from the computer, and strictly increasing counters on every frame after the hello (welcomes included). Frames from an earlier session are dropped, and the phone accepts only one computer nonce per session.

### Safety code exchange (commit/reveal)

For a phone the computer doesn't trust yet, in one session:

| Step | Frame |
|---|---|
| computer → phone | `welcome('pending', {commit})`, `commit = E2E.commit(nonceC)` |
| phone → computer | data `{op:'sas', nonce: nonceP}` (once per session, only after a commitment) |
| computer → phone | `welcome('pending', {nonce: nonceC, code})` |

The phone checks `E2E.commit(nonceC) === commit` (a mismatch means tampering: it refuses the computer), then both sides compute `code = E2E.sasCode(phonePublicKey, computerPublicKey, nonceP, nonceC)`. The computer's `code` is only a cross-check; the phone shows its own. Because each side fixes its nonce before seeing the other's, someone in the middle gets one blind 60-bit guess per session instead of an offline collision search over keys. A new hello starts a new exchange and a new code.

### Payloads after approval

The same protocol as the bridge's local WebSocket (`/api/ws`):

| Direction | Payload |
|---|---|
| phone → computer | `{op:'req', id, method, path, body}`, `{op:'watch', sessionId}`, `{op:'media', id, ref}` |
| computer → phone | `{e, d}` events, exactly what `Bridge.addClient` / `toWatchers` push, including `hello` and `res` |
| computer → phone, media reply | `{e:'res', d:{id, status:200, body:{type, data: base64}}}`, or status 404 |

Requests from one phone run concurrently, as on the local WebSocket; replies are sealed in order.

## 3. Trust (who may control a computer)

Being signed in with GitHub is not enough. **Every phone is approved on the computer once:**

1. An unknown phone, or a known phone id with a different public key, sends `hello`.
2. The computer and phone run the safety code exchange (§2), then the computer asks the user in VS Code:
   > Allow "Pixel 8" (@login) to control this computer? Check that the phone shows **K7QF-9XWM-H3RD**.
3. The phone shows the same code and a button: **The code on <computer> matches**.
4. **Allow** stores `{deviceId, publicKey, name, approvedAt}` under `trusted` in `relay.json` and sends `welcome('approved')`. **Deny** sends `welcome('denied')`.

Rules:

- Each request has its own id. Allow and Deny act only on that exact request (`approve(phoneId, requestId)`), never on whatever is pending for the phone id now. A request is cancelled when the phone's key changes, when it says hello again, or when it expires; an answer to a cancelled request does nothing.
- At most 3 approval requests are pending at a time; a 4th phone is told `busy`.
- A request expires after 5 minutes.
- Requests from a phone that was denied in the last 10 minutes are ignored.

**Pinning:**

- The phone pins a computer's public key only when the user tapped "the code matches" for that key **and** the computer approved. It refuses to talk to a computer whose key later changes and shows a warning. Pins survive the computer being missing from presence; only signing out resets them. A computer that signs in again under a new id with the same key is recognized by its key.
- The computer pins the phone's key in `trusted`.
- If the relay signs the computer out (4001 or a 401), the computer drops its token only. Its key and approved phones stay until the user signs in again (same account and relay: kept; otherwise dropped) or signs out in VS Code.

Revoking a phone in VS Code removes it from `trusted` and ends its session immediately.

**Approving from another phone.** A pending request is also listed (name, safety code, request id) in the state that the computer sends to its trusted clients: phones already approved over the relay or paired on the LAN. One of them can answer with `POST /api/relay/decide {phoneId, requestId, allow}` after the user compares the code with the new phone. It goes through the same `approve(phoneId, requestId)` / `deny(...)` calls, with the same rules. A waiting phone isn't a client yet, so it can't answer its own request. This is what lets a computer with VS Code closed (the background service) take new phones.

## 4. Codes

| Code | Format | Alphabet |
|---|---|---|
| Relay safety code | 12 characters, `XXXX-XXXX-XXXX` (60 bits of `sasCode`) | Crockford base32: `0-9 A-Z` without `I L O U` |
| GitHub device code (computer sign-in) | GitHub's own, for example `WDJB-MJHT` | GitHub's |
| Wi-Fi / LAN pairing code | 8 characters, `XXXX-XXXX` (40 bits), single use, 5 minutes, 5 wrong guesses, rate limited | Crockford base32 |

When reading a typed code, use `normalizeCode`: uppercase, `O→0`, `I/L→1`, separators removed.
