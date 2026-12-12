# Tetherline Relay

The relay lets you sign in with GitHub and reach your computers from anywhere. It only forwards end-to-end encrypted frames. It has no dependencies, and it runs on Cloudflare Workers (free plan) or Node/Docker.

- Setup, deployment and privacy: [docs/relay.md](../docs/relay.md)
- Protocol: [docs/relay-protocol.md](../docs/relay-protocol.md)
- Tests: `node --test 'relay/test/*.test.mjs'`, run from the repository root.
- Docker: `docker build -f relay/Dockerfile .`, run from the repository root.
