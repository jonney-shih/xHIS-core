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
| `XHIS_API_DEV_IDENTITIES` | none | DEV ONLY. JSON `[{ "id", "displayName", "roles": [] }]` for the in-memory identity provider. **Refused together with `XHIS_POSTGRES_URL`** (and with LDAP). |
| `XHIS_LDAP_URL` | none (roles come from `XHIS_API_DEV_IDENTITIES`) | `ldaps://host:636`. Setting this, or **any** `XHIS_LDAP_*` variable, makes the whole LDAP block below required and excludes `XHIS_API_DEV_IDENTITIES`. Plain `ldap://` is refused unless `XHIS_LDAP_ALLOW_INSECURE=true`. See *Identities from a directory* below. |
| `XHIS_LDAP_BIND_DN`, `XHIS_LDAP_BIND_PASSWORD` | required with the URL | A read-only service account. The password is never logged or echoed. |
| `XHIS_LDAP_BASE_DN` | required with the URL | Search base, e.g. `ou=staff,dc=hospital,dc=local`. |
| `XHIS_LDAP_GROUP_ROLE_MAP_FILE` | required with the URL | Path of a JSON object `{ "<group DN>": "<role>" }`. |
| `XHIS_LDAP_USER_FILTER`, `XHIS_LDAP_ID_ATTRIBUTE`, `XHIS_LDAP_DISPLAY_NAME_ATTRIBUTE`, `XHIS_LDAP_GROUP_ATTRIBUTE` | `(objectClass=person)`, `sAMAccountName`, `displayName`, `memberOf` | Active Directory defaults; plain LDAP usually wants `uid` for the id. |
| `XHIS_LDAP_REFRESH_SECONDS` | `300` | 10-3600. How often the directory is re-read; also the worst-case delay before a revoked role stops working. |
| `XHIS_LDAP_MAX_CACHE_AGE_SECONDS` | `900` | At least twice the refresh interval, at most 86400. A snapshot older than this is no longer served. |
| `XHIS_LDAP_ALLOW_INSECURE` | unset | `true` only for a local test directory: allows `ldap://`, whose bind password crosses the network unencrypted. |
| `XHIS_POSTGRES_URL` | none (in-memory shell) | Connection string for `@xhis/postgres-shell`. Setting it requires `XHIS_API_TENANT_ID` **and the LDAP block** (roles from the directory); development identities are refused with it, and there is no switch to allow them. Never logged or echoed in errors. |
| `XHIS_API_TENANT_ID` | none | 1-128 chars; the tenant every row is scoped to. Required with `XHIS_POSTGRES_URL`. |
| `XHIS_API_RELAY_INTERVAL_SECONDS` | `5` | 0-3600. Pause between passes of each department's relay (lab, imaging, pharmacy), which deliver committed orders into that department's record. `0` turns the delivery off (every order then stays "awaiting" and a warning is printed at start). |
| `XHIS_API_RELAY_STALE_SECONDS` | 6 intervals, at least `60` | 0-86400. A relay with no good pass for this long makes `/readyz` 503. At least twice `XHIS_API_RELAY_INTERVAL_SECONDS` (or the lag is not told apart from a slow pass), or `0` to report the lag without ever failing readiness. |
| `XHIS_API_READ_ROLES` | `physician` only | Comma-separated roles allowed to READ clinical data (`GET /encounters...`). Set it explicitly to say who may read; an empty entry or duplicate stops startup. Writes are unaffected: they are decided per instruction by the approval policy. |
| `XHIS_API_READ_RATE_LIMIT` | `120` | Reads per actor per minute (1-100000); `429` with `Retry-After` beyond it. Per process, fixed window: it bounds one stolen token, it is not a global quota. |
| `XHIS_API_APPROVAL_POLICY_FILE` | none (built-in `EXAMPLE` policy, with a warning) | Path of the institution-approved approval policy (JSON). **Required with `XHIS_POSTGRES_URL`.** A malformed or unreadable file stops startup. See [`docs/APPROVAL_POLICY.md`](../../docs/APPROVAL_POLICY.md). |

Bad configuration is reported in full and the process exits 1 before listening.

## Endpoints

| | Auth | |
|---|---|---|
| `GET /healthz` | public | liveness |
| `GET /readyz` | public | can the shell be read, and is every department relay getting through; 503 without saying why, and a ready answer carries each relay's lag (see "Relay health") |
| `GET /whoami` | token | the actor and roles the server resolved from the token |
| `GET /encounters?status=&limit=&offset=` | token + a known identity holding at least one role | newest check-in first; unknown query parameters are a 400 |
| `GET /encounters/:id` | same | the encounter with its SOAP notes and CPOE orders; each order carries `fulfilment` (see *Order status after placing*) |
| `POST /encounters/:id/orders` | same, plus a role the approval policy lets place orders | place a lab / imaging / pharmacy order |

`POST /encounters/:id/orders` takes `{ "orderId", "detail": { "orderType": "lab", "testCode" } | { "orderType": "imaging", "modality" } | { "orderType": "pharmacy", "medicationCode" } }`.
Nothing else is accepted: the encounter comes from the path, the actor from the
token and the time from the server, so a body carrying `actorId`, `placedAt` or
`encounterId` is a 400. Bodies over 16 KiB are a 413.

| Outcome | Status | Body |
|---|---|---|
| placed | 201 | `{ "outcome": "placed", "order": {...} }` |
| same `orderId`, same content (a retry) | 200 | `{ "outcome": "already-placed", "order": {...} }` |
| role not allowed to order | 403 | `forbidden` (the attempt is audited, nothing is committed) |
| unknown encounter | 404 | `order_rejected`, `reason: "EncounterNotFound"` |
| encounter not checked in | 409 | `order_rejected`, `reason: "EncounterNotCheckedIn"` |
| same `orderId`, different content or encounter | 409 | `order_id_reused` |
| lost an optimistic-concurrency race | 409 | `conflict` (safe to retry) |
| invalid body | 400 | `bad_request` with `issues: [{ path, message }]` |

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

## Identities from a directory (LDAP)

With `XHIS_LDAP_URL` set, who holds which role comes from the directory,
through `@xhis/ldap-identity`, instead of `XHIS_API_DEV_IDENTITIES` (the two
cannot be combined: there is exactly one source of roles). A person's roles are
the roles of the directory groups they belong to, per the group-to-role file.

- **Startup.** The group file is read and the directory is loaded once before
  anything listens. An unreadable file, a wrong URL, password or base DN exits
  1; the service never starts up and then turns everyone away.
- **Refresh.** Re-read every `XHIS_LDAP_REFRESH_SECONDS`. A person moved out of
  a group keeps the role until the next refresh: revocation takes up to one
  interval, not zero. Pick the interval with that in mind.
- **Directory outage.** The last good snapshot keeps being served until it is
  `XHIS_LDAP_MAX_CACHE_AGE_SECONDS` old. After that every request is refused
  (`403`), and `/readyz` returns `503` so an orchestrator pulls the instance
  (`/healthz` stays `200`: the process is alive). It heals by itself on the
  next successful refresh. `/readyz` flips up to about a second before the
  requests are refused (the request path reads the clock in whole seconds).
- **Role names must match.** The approval policy and the group file are
  written by different people and meet only by exact string equality; a typo
  fails closed and silently. At startup the service prints any role the policy
  lists that no group grants (nobody can hold it) and any role a group grants
  that the policy never lists (fine for read-only access, also what a typo looks
  like). Both are advisory.
- **Group DNs match exactly** as the directory returns them, case and spacing
  included. A DN that differs only in case grants nothing.

**Verified** against a throwaway local OpenLDAP 2.6 with the `memberOf`
overlay: bind, search and `memberOf` mapping, a role revoked in the directory
reaching the running API within one refresh, a directory outage (readiness
`503`, requests refused, recovery in under one refresh), and each way of
failing to start (wrong password, unreachable directory, missing file, half a
configuration, plain `ldap://`; none printed the password).
**Not verified against Active Directory**, and one limit is known and open:
`memberOf` lists direct groups only (nested groups are not expanded).

The directory search is **paged** (RFC 2696, 500 entries per page, so under
Active Directory's usual 1000 per-search limit). A directory larger than the
server's limit is read in full; before paging, such a directory made every
refresh fail with a size-limit error (loud, not a silent truncation). This was
checked against a throwaway OpenLDAP whose per-search limit was lowered to 10
with 40 people in it: the unpaged search failed, the paged one returned all 40
with no repeats at page sizes 1, 7, 10 and the default. It has **not** been
run against a real directory of 1000+ people. If any page fails, the whole
refresh fails and the previous snapshot is kept; a partial list is never used.

## Order status after placing

A physician who has placed an order needs to know whether the department that
fills it has it. The lab, imaging and the pharmacy are each a separate domain
with their own state, fed from the committed CPOE orders by their own relay
(`relayOutpatientEffectsToLabFrom`, `...ToImagingFrom` and `...ToPharmacyFrom`,
the three relays `@xhis/core/clinical` exports). This service runs the three
relays on timers (`XHIS_API_RELAY_INTERVAL_SECONDS`, one loop per department so
a slow or failing one does not hold up the others), never two passes of one
department at once, and `GET /encounters/:id` reports, per order:

| `fulfilment` | meaning |
| --- | --- |
| `{ tracked: true, department, stage: "awaiting" }` | saved, and the department has not been given it yet (normal for the first few seconds) |
| `{ tracked: true, department, stage: "received" }` | the department's record holds the order; nothing has happened to it. **This is not "someone has seen it"**: no department has a screen yet |
| `{ tracked: true, department: "imaging", stage: "performed" }` | imaging only: the study was done, no report yet |
| `{ tracked: true, department, stage: "completed", completedAt, amended }` | a result was reported (lab, imaging; `amended` is true if it was corrected after first being reported) or the medication was dispensed (pharmacy; no `amended`) |
| `{ tracked: true, department, stage: "cancelled" }` | lab and imaging only; a prescription cannot be cancelled today |
| `{ tracked: true, department, stage: "unknown" }` | that department's state could not be read right now; the encounter is still served and the other departments' orders are answered from their own state. **Never** reported as "awaiting": that would invite reordering something that was in fact delivered |
| `{ tracked: false }` | an order type nothing follows (none today) |

No result or report text is in the answer: showing results is a separate
decision (who may see whose results is undecided,
`docs/GO_LIVE_GAP_ASSESSMENT.md` A5).

How it is stored. On Postgres each department's state is a stream of the same
tenant (`<tenant>#lab`, `<tenant>#imaging`, `<tenant>#pharmacy`, each with its
own version sequence and row-level-security key), and each relay's position is
a row in `xhis_relay_cursors` (`outpatient-to-lab`, `-imaging`, `-pharmacy`),
so all of it survives a restart. In memory they are plain variables. A pass
reads at most 500 commits per batch and at most 20 batches per tick.

Safe to run on several instances at once and to repeat after a crash: a
department refuses a second order with the same id (counted as already
delivered, not a failure), each cursor only ever moves forward, and an
instance that loses a race on a department's version abandons the pass and
retries on the next tick. This is checked against a real Postgres
(`tests/postgres.integration.test.ts`, for each department: two instances
relaying at once, a cursor reset as after a crash, two tenants with the same
order id, one department unreadable).

What to know before relying on it:

- **"Received" means the order is in that department's record in this system.**
  There is no lab, radiology or pharmacy screen or endpoint yet, so nobody
  there is known to have seen it. The encounter screen says so beside the list.
- **A refused order is skipped, not retried**, and then shows as "awaiting"
  indefinitely. Each engine can only refuse a duplicate today, so this cannot
  happen yet, but the server logs `<department>-relay-refused` with the order id
  if it ever does; there is no dead-letter store or alert on it.
- **A stuck relay no longer looks like "awaiting" to an operator** (see "Relay
  health" below), but the physician's screen still reads "awaiting" for an
  order a stuck relay has not delivered: the screen cannot know. The oldest
  undelivered order's age is not measured.
- **A prescription is only a medication code.** The pharmacy receives no
  quantity, dose, route, frequency or duration, and nothing checks allergies or
  interactions (`docs/PHARMACY_QUESTIONS.md`).
- Not verified against a hospital's own database.

## Relay health

A relay that cannot get through (its cursor cannot be saved, its stream cannot
be read, the database is unreachable for it only) leaves every new order
showing "awaiting", which looks the same as "just slow". So each relay loop
reports how every pass ended, and `/readyz` carries the result:

```json
{ "status": "ready",
  "relays": { "lab": { "state": "ok", "secondsSinceOk": 1, "consecutiveErrors": 0,
                       "caughtUp": true, "refusedOrders": 0 }, "imaging": { ... }, "pharmacy": { ... } } }
```

- `secondsSinceOk` is the lag metric: seconds since the relay last finished a
  pass. A pass with nothing to do counts; so does one that lost a race to
  another instance (someone else is advancing the cursor, so this instance is
  not stuck); a failed pass does not.
- `state`: `starting` (no good pass yet, still within the allowance), `ok`, or
  `stale` (no good pass for `XHIS_API_RELAY_STALE_SECONDS`).
- **While any relay is `stale`, `/readyz` is `503 {"status":"unavailable"}`**
  (no relay named, no reason given), and the log says which relays and how late
  (`readiness check failed: no successful relay pass in time for: ...`, with
  each relay's status). It is ready again on the first good pass.
- `caughtUp: false` means the last pass stopped at its batch limit with commits
  still unread (a backlog after downtime); the next pass carries on.
- `refusedOrders` counts orders a department refused since this process
  started (skipped, never retried; the log names each one).

Things to know before relying on it:

- **A stale relay takes the instance out of rotation, although orders would
  still be accepted.** That is deliberate, since the alternative is physicians
  reading "awaiting" for orders that may have been delivered, but if the
  relay's failure is shared (one broken stream), every instance goes unready
  together. `XHIS_API_RELAY_STALE_SECONDS=0` turns the 503 off and keeps the
  numbers.
- The check runs when something probes `/readyz`; nothing logs the moment a
  relay turns stale or recovers. An orchestrator probing every few seconds
  gives that.
- The figures are per process: they reset on restart, and each instance
  reports its own.
- Checked against a real Postgres by revoking the right to save the cursor:
  `/readyz` went 503 after the allowance with every relay stale, and was ready
  again on the first pass after the grant came back, the stuck order delivered.

## What it does not do yet

No order cancel/amend. Nothing at the department end acts on a received order yet (no lab, radiology or pharmacy screens).

Durable storage (`XHIS_POSTGRES_URL`) is exercised end to end by
`tests/postgres.integration.test.ts`: an order surviving a restart, the audit
row under the policy version, tenant isolation, an idempotent retry, and
concurrent orders (one instance, then two) in which every order answered `201`
is really stored. It runs whenever `XHIS_POSTGRES_TEST_URL` is set (the CI job
sets it) and is skipped otherwise. I ran it against PostgreSQL 16 with a
non-superuser role, as CI does; it has not been run against a hospital's own
database. **An order and its audit record are written in one
transaction** (`ImperativeShell.commitAndAudit`, which `actHuman` uses when the
shell offers it; the Postgres shell does): both are stored or neither is. Before
this they were two transactions, and a failure between them left a committed
order with no audit record. What is verified: against a real Postgres, an audit
record the database refuses (a NUL character, which `jsonb` cannot store) rolls
the order back too, at the shell and over HTTP (the request is a 500, nothing is
placed, and the same order placed afterwards is stored once). What is **not**
tested: a process actually killed mid-transaction (that rests on Postgres's own
atomicity). The in-memory, file and SQLite shells do not offer `commitAndAudit`
and still write the two separately.

Every request opens its own shell (`ApiServices.openShell`). The Postgres shell
numbers a commit from the version its own last read saw, so one shell shared by
overlapping requests silently loses orders; the integration test found exactly
that in the first version of this wiring.

Unless `XHIS_API_APPROVAL_POLICY_FILE` is given, the approval policy is the
`EXAMPLE_` placeholder, not a real one. Roles can come from a directory (below),
but **who the caller is** is still the stub token: no real SSO/session
management. Reads are limited to a role allowlist (`physician` by default) with
no need-to-know rule beyond role (nothing like "only my patients"), and every
read is recorded in a read audit before the data is returned: `xhis_read_audit`
in Postgres (append-only, tenant-isolated), in memory otherwise. If the audit
cannot be written the read is refused with `503 audit_unavailable`. Refusals of
a known caller are recorded too; 401, 404 and 429 are not. Retention and what
the regulator requires are undecided.
