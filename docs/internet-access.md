# Using Tetherline over the internet, and signing in

Today, the phone talks straight to each computer's bridge on your LAN or tailnet. This page covers how to reach it from anywhere, now and later, and how a signed-in multi-user service could work.

## Now: Tailscale (recommended)

Install Tailscale on the computer and the phone, and pair with the computer's `100.x` address or its MagicDNS name. You get:

- **No open ports:** nothing is reachable from the public internet.
- **Encryption:** WireGuard end to end.
- **Access control** from your Tailscale admin console.

For HTTPS, which the hosted web app and browser voice need, run `tailscale serve --bg 8765`, then use `https://<machine>.<tailnet>.ts.net`.

## Also possible now: your own tunnel

Any HTTPS tunnel in front of `127.0.0.1:8765` works, for example Cloudflare Tunnel or Tailscale Funnel. Set `tetherline.host` to `127.0.0.1` and `tetherline.publicUrl` to the tunnel URL.

The bridge's per-device keys and rate limits protect it, but it is then reachable by anyone who finds the URL. Prefer Tailscale unless you need a public URL.

## Next: Tetherline Relay, sign-in from anywhere

Goal: install the extension, sign in on the phone, and see all your computers, with no Tailscale and no port forwarding. The relay must not be able to read your code or conversations.

### Design

```
 Phone ──WSS──► Relay (stateless router) ◄──WSS── Bridge (outbound only, works behind NAT)
            sign-in + routing only; payloads are end-to-end encrypted
```

1. **Accounts:** sign in with GitHub (OAuth) or a passkey on the phone or web app. The relay stores only:
   - the account,
   - each device's public key and name,
   - push-notification tokens.
2. **Linking a computer:** VS Code shows a device code, like `gh auth login`. You approve it on the signed-in phone. Each new device must also be approved on a device the account already trusts, so a stolen account password alone can't add a phone.
3. **End-to-end encryption:**
   - Each computer and phone has its own key pair (ECDH P-256 via WebCrypto, available in Node and every current browser).
   - Each phone and computer pair derives a shared key, and every frame is sealed with AES-GCM.
   - The first pairing confirms the computer's key fingerprint by QR code or a short safety number, so the relay can't intercept the key exchange.
4. **Transport:** the bridge already carries everything over one multiplexed WebSocket (`{op:'req'}` / `{e:…}` frames). The relay forwards those same frames, encrypted. On the phone that's another transport for `LiveSocket`; on the bridge, an outbound relay client. The rest of the app doesn't change.
5. **Notifications:** Web Push (VAPID) for the web app and FCM for the Android app. A notification says only "Claude needs you on <computer>", and the details stay end-to-end encrypted.

### Hosting and scale

- **Cloudflare Workers and Durable Objects:**
  - One Durable Object per account routes that account's sockets.
  - Hibernating WebSockets make idle connections nearly free.
  - Accounts are spread across Cloudflare's network automatically.
  - Traffic is mostly small text frames.
- **Self-hosting:** the relay is open source and also ships as a small Node server and Docker image, so anyone can run their own. The extension takes a relay URL setting.
- **Abuse limits:** per-account connection and bandwidth caps. Images are chunked and size-limited.

### What doesn't change

- No Claude credentials ever reach the relay. Each user's own Claude Code keeps talking to their own provider (Bedrock, Vertex or the Anthropic API).
- Tailscale and LAN pairing keep working without an account.

### Before launching a public relay

- **Privacy:** write a privacy policy and terms. The relay only sees metadata: who is connected, when, and message sizes.
- **Security review:** have the encryption and pairing design reviewed.
- **Stores:** for the Play Store, a store listing and a privacy-policy URL. For iOS, a native shell like the Android one.

### Milestones

1. Relay MVP: GitHub sign-in, device codes, encrypted frames, self-hostable server.
2. Push notifications (Web Push, FCM).
3. Hosted public instance, Play Store listing.
