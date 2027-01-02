# Plan: server API + first physician-facing CPOE screen

Status: **proposal; build step 1 (clinical export seam, Decision 1b) done, steps 2 (`xhis-api` skeleton) and 3 (read endpoints, with a stub auth) done, step 4 (`POST /encounters/:id/orders`) done and verified against the in-memory shell only, step 5 (`xhis-client` skeleton + lab-order screen) done, step 6 mostly done (imaging and pharmacy order forms done, the pharmacy one deliberately minimal; SOAP screen not started), step 7 not started.** Written from a read of the code on
`master` (post-#58), not from running a prototype. It extends
[`HYBRID_ARCHITECTURE_ALIGNMENT.md`](HYBRID_ARCHITECTURE_ALIGNMENT.md),
whose conclusion was "no client code exists yet; here are the seams to
build against." This document picks those seams and orders the work.

## What exists today (verified)

- **Write path for a human physician:** `actHuman()` (`src/human/actHuman.ts`)
  takes instructions plus an already-resolved authorization, re-executes
  against `shell.readLatest()` (optimistic concurrency), commits through
  an `ImperativeShell`, and writes an audit record. Authorization comes
  from `resolveActorForInstructions()` (role check via `IdentityProvider`
  + `RiskTierRegistry` + `ApprovalPolicy`).
- **CPOE domain:** `outpatient` (`CheckInPatient`, `RecordSoapNote`,
  `FinalizeSoapNote`, `PlaceCpoeOrder`, `CompleteEncounter`). A CPOE order
  carries `orderType: lab | imaging | pharmacy` and is relayed to those
  domains by `integration/outpatientTo*.ts` + outbox relays.
- **Durable store:** `@xhis/postgres-shell` — a real multi-writer
  `ImperativeShell` (tenant RLS + `UNIQUE(tenant_id, version)` OCC).
- **UI seam:** `agentic/ui/*` — typed, validated `UiRenderOutcome`
  (`render | fallback`). It describes *what* to show; it renders nothing.
  Note: the existing components (e.g. `ApprovalConfirmationPanel`) cover
  the **AI-proposal approval** flow, not a physician composing an order.
- **Only interactive surface:** `scripts/roleplay-cli.mjs` (a demo).

## Gaps found while reading (these shape the plan)

1. **No HTTP/API layer anywhere.** Nothing accepts a request from a client.
2. **Clinical domains are not in `@xhis/core`'s public export**
   (`src/index.ts` exports the engine/shell/identity machinery, not
   `outpatientEngine`, `actHuman`, or the outpatient validators/risk
   tiers). `roleplay-cli.mjs` works around this by deep-importing
   `packages/xhis-core/dist/...`. `CLAUDE.md` forbids that for any
   sibling package, so a new API package **cannot** be built cleanly
   until this is resolved (see Decision 1).
3. **No read model.** The context is plain JSON (`OutpatientContext`), so
   a screen *can* be fed from `readLatest()`, but there is no query API
   (patient list, an encounter's orders, order status after relay).
4. **No authentication.** `IdentityProvider` resolves an asserted actor
   id to roles; nothing yet establishes who the caller really is (session,
   token). The API must not trust a client-supplied actor id.
5. **No "physician composes an order" UI component.** The UI seam would
   need one new descriptor family, or the client builds this form itself
   (it is local input, not an Agent-selected component — see Decision 3).

## Decisions needed before building

1. **How the API reaches the clinical domains.** Options:
   - (a) The API is a new sibling package that, like `roleplay-cli`,
     imports domain pieces by deep path. Violates the guardrail; only
     acceptable if `CLAUDE.md`/guard are deliberately amended.
   - (b) Add a *second, explicit* public entry point to `@xhis/core`
     (e.g. `@xhis/core/clinical`) exporting the example domains +
     `actHuman`. Keeps the one-way dependency rule and keeps domains out
     of the domain-agnostic root export. **Recommended.**
   - (c) Put the API inside `packages/xhis-core`. Rejected: breaks the
     "no HTTP framework under `src`" CI guard.
2. **Auth.** Start with a stub that maps a signed session/token to an
   `actorId`, feeding the existing `IdentityProvider`; real SSO is later
   work. Never accept `actorId` from the request body.
3. **Who owns the order-entry form.** Recommended: the client owns it
   (guardrail 2: local input pre-validation), and the server re-validates
   with the existing `outpatientInstructionValidators`. The Agent-driven
   `UiRenderOutcome` path is reserved for AI proposals (e.g. showing a
   CDSS suggestion for the physician to accept).

## Proposed shape

```
packages/
  xhis-core/      (unchanged shape; + clinical entry point, Decision 1b)
  postgres-shell/ (unchanged)
  xhis-api/       NEW  server: HTTP + auth + read model, thin
  xhis-client/    NEW  client: physician UI (React), renders only
```

`xhis-api` is a thin adapter, no domain logic:

| Endpoint | Does |
|---|---|
| `GET /encounters?status=checked-in` | read model from `readLatest()` |
| `GET /encounters/:id` | encounter + SOAP notes + orders |
| `POST /encounters/:id/orders` | validate → `resolveActorForInstructions` → `actHuman({PlaceCpoeOrder})` |
| `POST /encounters/:id/soap-notes` (+ `/finalize`) | same pipeline |
| `GET /proposals/:id`, `POST /proposals/:id/decision` | AI proposal approve/reject via existing `act()` + `UiRenderOutcome` |

Mapping of `actHuman` outcomes to HTTP: `committed` → 201,
`unauthorized` → 403, `rejected` → 409/422 with the typed
`OutpatientError`, OCC conflict → 409 + client refetch.

## Build order (each step independently mergeable, `verify` green)

1. ~~**Clinical export seam** (Decision 1b) + extend the architecture
   guard so the new entry point is the *only* sanctioned path.~~
   **Done** (merged to `master` as #66): `@xhis/core/clinical`
   (`src/clinical.ts`, re-exports only), guarded by
   `tests/architecture/clinicalEntryPoint.guard.test.ts`;
   `scripts/roleplay-cli.mjs` migrated off its `dist/` deep imports. The
   guard also keeps an allow-list (`CLINICAL_CONSUMERS`, today only
   `xhis-api`) of the packages that may import the entry point at all, and
   `xhis-api` has its own `coreBoundary.guard.test.ts` that allows exactly
   `@xhis/core` and `@xhis/core/clinical`. The entry point deliberately
   exports no ID constructors and exactly three outbox relays
   (`relayOutpatientEffectsToLabFrom`, added for the order-status work in
   step 7, and the imaging and pharmacy ones added for the same work): nothing
   else outside `xhis-core` has needed one yet; add them when a real caller
   does.
2. ~~**`xhis-api` skeleton**: server, config, health check, in-memory
   shell wiring; extend the boundary guard so HTTP frameworks are
   allowed in this package but still banned in `xhis-core`.~~
   **Done:** `packages/xhis-api` (Fastify 5). `GET /healthz` (liveness),
   `GET /readyz` (can the shell be read; 503 without leaking why), a stable
   JSON error shape (500 never carries the error message), env config
   (`XHIS_API_HOST` default `127.0.0.1`, `XHIS_API_PORT`, `XHIS_API_LOG_LEVEL`)
   validated before listening, and an in-memory outpatient shell behind an
   `ApiServices` interface so step 4 swaps in `@xhis/postgres-shell` in
   `server.ts` only. Its own `coreBoundary.guard.test.ts` allows only
   `@xhis/core` and `@xhis/core/clinical` and bans DB drivers and client
   code; `hybridArchitectureBoundary.guard.test.ts` still bans `fastify`
   under `xhis-core/src`. No domain routes and no authentication yet.
3. ~~**Read endpoints** over `readLatest()`; contract tests.~~
   **Done, behind a stub auth** (built first, so no endpoint ever existed
   unauthenticated): `GET /whoami`, `GET /encounters`, `GET /encounters/:id`.
   Stub token `xhis1.<payload>.<HMAC-SHA256>`, actor taken only from the
   verified token (guard-enforced), reads need a known identity with at least
   one role (else 403), unknown query parameters are a 400 (Fastify's default
   would silently strip them), reads logged with actor + resource. See
   `packages/xhis-api/README.md`. Not done: real SSO, a need-to-know policy
   (which role may read which encounter), a real access audit, the order
   status after relay (since done: step 7), and anything durable (in-memory
   shell; since done: step 4).
4. ~~**`POST …/orders`** end to end against Postgres (reuse the
   `postgresShellIntegration` test support), including the stale-commit
   and unauthorized paths.~~
   **Done; the Postgres path is covered by `packages/xhis-api/tests/postgres.integration.test.ts`**
   (run locally on PostgreSQL 16, and wherever `XHIS_POSTGRES_TEST_URL` is set,
   as CI does). That test found a lost-update bug in the first version of this
   wiring (one shell shared by overlapping requests); each request now opens
   its own (`ApiServices.openShell`). `POST /encounters/:id/orders`
   (lab / imaging / pharmacy detail): encounter id from the path only, actor
   from the verified token only, `placedAt` stamped by the server clock; a body
   that tries to set `actorId`, `placedAt`, `encounterId` or `kind` is a 400.
   Runs `resolveActorForInstructions` then `actHuman`, so an unauthorized role
   is a 403 with the attempt audited and nothing committed, and a domain
   rejection is reported verbatim (404 `EncounterNotFound`, 409
   `EncounterNotCheckedIn`). Retries are safe: same `orderId` + same content is
   200 `already-placed` with no second commit; same `orderId` with different
   content or encounter is 409 `order_id_reused`; a lost optimistic-concurrency
   race is 409 `conflict`; any other storage failure is a bare 500. Setting
   `XHIS_POSTGRES_URL` + `XHIS_API_TENANT_ID` selects `@xhis/postgres-shell`
   (via the new `createPostgresShellHandle`); otherwise the in-memory shell is
   used and the server warns on stderr. **Not verified: a hospital's own
   database**, or a process killed mid-transaction. The order and its audit row
   are now one transaction on Postgres (`commitAndAudit`); an unstorable audit
   record rolls the order back, checked against a real Postgres. **The approval policy is the `EXAMPLE_` placeholder**
   (it lets a charge nurse place orders), not a real one. Not done: order
   status after relay (since done for lab: step 7), cancel/amend. (Identities from LDAP have since been
   wired into `xhis-api`; see its README, *Identities from a directory*.)
5. ~~**`xhis-client` skeleton + first screen:** pick a checked-in
   encounter → compose a lab order → submit → show committed/rejected
   and, later, relayed status. Lab first (smallest payload: `testCode`).~~
   **Done:** `packages/xhis-client` (React 19 + Vite 8 + TypeScript).
   Paste a dev token → the checked-in encounters → one encounter with its
   orders → a lab-order form. The client calls `@xhis/api` only, through
   one module (`src/api/client.ts`); the dev server proxies `/api` to the
   API so the API has no CORS configuration. Behaviours that are tested,
   not just intended: an order is never shown as placed before the server
   said so (201, or a 200 `already-placed`); a rejection shows the server's
   reason code verbatim; a timeout / 5xx / unreadable success is
   "尚未確認" (not confirmed), and the retry reuses the same order id so it
   cannot create a second order; one request in flight at a time; the
   order list is re-read from the server after a confirmation rather than
   appended locally, and that re-read does not tear the form down; a
   failed re-read keeps the last list but flags it as possibly out of date.
   CI-enforced boundary guard (no `@xhis/*` import or dependency, `fetch`
   only in the API client, no browser storage, no raw HTML). Verified once
   in a real Chromium against a real `@xhis/api` (seeded in-memory shell)
   including a dropped response followed by a retry: the server held exactly
   one order per code. **Not done:** styling / a design system,
   the order's status after relay (since done for lab: step 7), real SSO (the
   token is pasted), serving the built bundle in production (a reverse
   proxy must serve `dist/` and forward `/api` same-origin), traditional-
   Chinese strings only (`zh-TW`, an assumption; they are inline, not yet
   behind an i18n layer), and React-specific lint rules (the root ESLint
   config does not parse `.tsx`). If the user switches encounter while an
   order is in flight, that order's confirmation is not shown (the order
   still appears in the list once the encounter is re-read).
6. Imaging + pharmacy orders, then SOAP note screen.
   - **Imaging: done.** The lab form became `OrderForm`, one component
     driven by the order kind, so lab and imaging share every behaviour that
     matters (never shown as placed before the server says so; reason code
     verbatim; "not confirmed" on timeout/5xx with a same-id retry; one
     request in flight) instead of two copies that could drift. Both forms
     sit on the encounter screen, each with its own order id and draft:
     ordering imaging does not clear a half-typed lab order, and the
     confirmation appears only in the form that placed it. `modality` is a
     free-text field because that is what the server accepts (any non-empty
     string, 1-128 characters); the client deliberately carries no list of
     modalities, which is the radiology department's catalogue to define
     (`GO_LIVE_GAP_ASSESSMENT.md` A7). Verified in a real Chromium against a
     real `@xhis/api`, including a dropped response and a retry.
   - **Pharmacy: done, and deliberately minimal.** A prescription is only a
     `medicationCode` today -- no quantity, dose, route, frequency or
     duration, no allergy or interaction check, and although the API now
     delivers the order into the pharmacy's record (step 7) there is no
     pharmacist screen, so nobody at the pharmacy is known to have seen it
     (`GO_LIVE_GAP_ASSESSMENT.md`, `PHARMACY_QUESTIONS.md`). The form
     adds no fields the server does not take -- what a prescription contains
     is the pharmacy department's to define -- and instead says, beside the
     field and before anything is sent, exactly what the order does not carry
     or do (`ORDER_FORMS.pharmacy.notice`). That sentence is a statement about
     the system as built: when a pharmacist screen or any of those fields
     land, it must change in the same commit. Verified in a real Chromium against a
     real `@xhis/api`, including a dropped response followed by a retry (same
     order id, "already placed", one order on the server). The imaging form
     carries the same kind of notice (`ORDER_FORMS.imaging.notice`): what it
     records (the modality only) and that no radiology screen exists.
   - **SOAP note screen: not started.**
7. AI-proposal approval screen using the existing `UiRenderOutcome`.

## Explicitly out of scope for now

Real SSO, offline cache, hardware bridges (IC card, barcode, printer),
dictation/ambient edge assistants, order cancellation/amendment (the
domain itself doesn't model them yet), and any visual design system.

## Risks

- Order-status feedback to the physician depends on the outbox relays
  running. **Done for lab, imaging and pharmacy orders** (step 7): `xhis-api`
  runs one relay per department on a timer and reports awaiting / received /
  (performed) / completed / cancelled / unknown per order. A relay that stops
  getting through is now visible: `/readyz` reports each relay's lag and is 503
  once one is stale (`XHIS_API_RELAY_STALE_SECONDS`). Still open: the
  physician's screen cannot tell a stuck relay from a slow one, the age of the
  oldest undelivered order is not measured, a refused order is skipped rather
  than retried or dead-lettered, and "received" only means the order is in that
  department's record -- no department has a screen, so the encounter screen
  says that beside the list.
- CPOE is high-stakes: the UI must show the server's rejection reasons
  verbatim and never optimistically display an order as placed.
7. ~~**Order status after placing.**~~ **Done for lab, imaging and pharmacy
   orders** (lab first, then the other two the same way): `xhis-api` delivers
   committed CPOE orders to each department on a timer, one loop per
   department (`XHIS_API_RELAY_INTERVAL_SECONDS`, default 5s, 0 = off), and
   `GET /encounters/:id` carries a `fulfilment` (`department`, `stage`) per
   order; the client shows it with a refresh button, in each department's own
   words, and says beside the list that "received" does not mean anyone has
   seen the order. A department whose state cannot be read makes only its own
   orders "unknown". On Postgres each department's state is its own stream of
   the tenant (`<tenant>#lab`, `#imaging`, `#pharmacy`) and each relay
   position is a row in `xhis_relay_cursors`, so both survive a restart; two instances relaying at
   once deliver each order once, checked against a real Postgres. To make that
   possible `@xhis/core`'s relay and cursor accept asynchronous readers, the
   clinical entry point exports `relayOutpatientEffectsToLabFrom` (and the
   imaging and pharmacy equivalents), and
   `ensureSchema` now runs behind an advisory lock (two instances starting
   together used to deadlock on the DDL; found by these tests) and, when the
   tables, forced row-level security, policies and index are all already
   there, runs no DDL at all: even a no-op `ALTER TABLE` / `CREATE INDEX`
   takes a table lock, and an instance starting while others committed orders
   deadlocked one side (60 starts under load: 25 failed starts and 59 failed
   writes; CI caught the same race once). A policy or index that already
   exists is therefore no longer re-created on every start; changing one needs
   an explicit migration. **Not done:**
   any department-side screen, so nothing is known to have been seen or
   acted on; result and report text, the age of the oldest undelivered order,
   dead-lettering of a refused order.
