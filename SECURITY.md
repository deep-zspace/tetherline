# Security policy

Tetherline can send messages to, and approve tool calls in, a coding agent on your computer, so security bugs matter a lot.

**Please don't open public issues for vulnerabilities.** Report them privately through GitHub: **Security → Report a vulnerability** on this repository. You'll get a reply within a few days. Fixes are released as soon as they're ready, with credit if you want it.

In scope:

- the bridge (`extension/bridge/`),
- pairing and authentication,
- the process tap,
- the web and Android apps,
- the release pipeline.

The threat model and protections are described in [docs/architecture.md](docs/architecture.md#security-model).
