# @xhis/api

Thin server-side HTTP adapter (Fastify) over `@xhis/core`'s clinical domains.
It holds no domain logic. See [`docs/CPOE_CLIENT_PLAN.md`](../../docs/CPOE_CLIENT_PLAN.md).

**Status: skeleton + read endpoints. The authentication is a stub. Do not expose
this to a network or put real patient data behind it.**

## Configuration (environment)

| Variable | Default | Meaning |
|---|---|---|
| `XHIS_API_AUTH_SECRET` | **required**, >= 32 chars | Signs and verifies stub session tokens. No default, on purpose. |
| `XHIS_API_HOST` | `127.0.0.1` | Loopback unless you say otherwise. |
| `XHIS_API_PORT` | `3000` | |
| `XHIS_API_LOG_LEVEL` | `info` | `fatal` ... `trace`, `silent` |
| `XHIS_API_DEV_IDENTITIES` | none | DEV ONLY. JSON `[{ "id", "displayName", "roles": [] }]` for the in-memory identity provider. |

Bad configuration is reported in full and the process exits 1 before listening.

## Endpoints

| | Auth | |
|---|---|---|
| `GET /healthz` | public | liveness |
| `GET /readyz` | public | can the shell be read; 503 without saying why |
| `GET /whoami` | token | the actor and roles the server resolved from the token |
| `GET /encounters?status=&limit=&offset=` | token + a known identity holding at least one role | newest check-in first; unknown query parameters are a 400 |
| `GET /encounters/:id` | same | the encounter with its SOAP notes and CPOE orders |

Errors are always `{ "error": { "code": ... } }` with a stable code
(`unauthenticated` 401, `forbidden` 403, `not_found` 404, `bad_request` 400,
`internal_error` 500); a response never contains an internal error message.

## The authentication stub

`Authorization: Bearer xhis1.<payload>.<HMAC-SHA256>`. The actor is whatever the
verified token says and nothing else: a body, query, params or custom header can
never name the actor (an architecture guard enforces it). Expiry is checked, and
every failure is the same `401` to the caller; the reason is logged, never the
token. It is **not** JWT and not SSO. Real SSO replaces `src/auth/token.ts` and
the header reader in `src/auth/authenticator.ts`; nothing downstream sees tokens.

Mint a token by hand (dev only):

```bash
export XHIS_API_AUTH_SECRET="$(openssl rand -hex 32)"
npm run build --workspace=@xhis/api
npm run --silent mint-token --workspace=@xhis/api -- dr-lin 3600
```

## What it does not do yet

No write endpoints, no durable storage (the shell is in-memory, so a restart
loses everything and the list is empty until step 4 wires `@xhis/postgres-shell`),
no real SSO/session management, no need-to-know policy beyond "a known identity
with a role", and no access audit beyond a structured log line per read.
