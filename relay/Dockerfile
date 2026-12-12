# Tetherline Relay, self-hosted. Build from the REPOSITORY ROOT (it needs the bridge's ws.js):
#   docker build -f relay/Dockerfile -t tetherline-relay .
#   docker run -d -p 127.0.0.1:8787:8787 -v tetherline-relay:/data \
#     -e PUBLIC_URL=https://relay.example.com -e GITHUB_CLIENT_ID=... \
#     -e GITHUB_CLIENT_SECRET=... -e STATE_SECRET=... -e TRUST_PROXY=1 tetherline-relay
# Put it behind an HTTPS reverse proxy (docs/relay.md). No npm install: there are no dependencies.
FROM node:24-alpine

WORKDIR /app
COPY relay/src/ ./src/
# node.mjs prefers ./ws.cjs (the bridge's dependency-free WebSocket server).
COPY extension/bridge/ws.js ./src/ws.cjs

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_FILE=/data/relay.json

# State (accounts, device public keys, token hashes) lives on a volume owned by the
# unprivileged "node" user that ships with the image.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
VOLUME ["/data"]
USER node

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/api/info || exit 1

CMD ["node", "src/node.mjs"]
