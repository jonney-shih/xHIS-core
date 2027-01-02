# @xhis/client

The physician's CPOE screens: sign in, pick a checked-in encounter, see its
orders, place a lab, imaging or pharmacy order. React 19 + Vite + TypeScript. It talks to
[`@xhis/api`](../xhis-api) over HTTP and to nothing else.

See [`docs/CPOE_CLIENT_PLAN.md`](../../docs/CPOE_CLIENT_PLAN.md) (step 5) and
the client-side guardrail in [`CLAUDE.md`](../../CLAUDE.md).

## Run it (development)

Three things, in this order. The first two are the API side.

```sh
# 1. the API (in-memory shell; add XHIS_POSTGRES_URL + XHIS_API_TENANT_ID for Postgres)
export XHIS_API_AUTH_SECRET='<at least 32 random characters>'
export XHIS_API_DEV_IDENTITIES='[{"id":"dr-lin","displayName":"Dr. Lin","roles":["physician"]}]'
npm run build --workspace=@xhis/core && npm run build --workspace=@xhis/postgres-shell
npm run build --workspace=@xhis/api && npm run start --workspace=@xhis/api

# 2. a session token for that identity (same XHIS_API_AUTH_SECRET in the environment)
npm run mint-token --workspace=@xhis/api -- dr-lin

# 3. the client; open the URL Vite prints and paste the token
npm run dev --workspace=@xhis/client
```

The in-memory API starts **empty**, so there is no encounter to order against
until something checks a patient in. Use Postgres with existing data, or the
tests, to see the full flow.

`npm run dev` serves the client and proxies `/api/...` to
`http://127.0.0.1:3000` (override with `XHIS_API_URL`). The API has no CORS
configuration on purpose; a real deployment does the same job with a reverse
proxy that serves `dist/` and forwards `/api` same-origin.

## What the screens promise

- An order is shown as **placed** only after the server said so.
- A rejection shows the server's **reason code verbatim**.
- A timeout, a 5xx or an unreadable success is **not confirmed**, never
  "failed" and never "placed". Submitting again is safe: the same order id is
  sent, so the server answers "already placed" instead of creating a second
  order.
- The order list is whatever the server returned on the last read.
- The session token lives in memory only. Reloading the page signs you out.

## Layout

| | |
|---|---|
| `src/api/client.ts` | the only place `fetch` is used; decides what a request may carry |
| `src/api/parse.ts` | response validation; a body that does not match the contract is `malformed_response` |
| `src/api/types.ts` | the wire contract, written out by hand (no `@xhis/*` import) |
| `src/failureMessages.ts` | how each failure is worded, and which ones leave the outcome unknown |
| `src/orderDraft.ts` | local pre-validation and the order id; no catalogue of codes or modalities (the server accepts any non-empty string) |
| `src/useLoad.ts` | server state: no local setter; a re-read keeps the screen, a change of inputs drops it |
| `src/components/` | token gate, encounter list, encounter detail, `OrderForm` (lab, imaging and pharmacy) |
| `tests/architecture/` | the boundary guard CI runs |

## Order status

Each order in an encounter shows where it stands, as the server reports it
(`fulfilment`): awaiting the lab, received, resulted (and whether corrected),
cancelled, or **unknown**. A status the client cannot read (missing, malformed,
a stage it does not know) is shown as unknown, never as waiting or received. It
is only as fresh as the last read: the *重新整理狀態* button re-reads, and a
failed re-read keeps the old status on screen flagged as possibly out of date.
Result text is not shown.

## Not here yet

Styling, a prescription with more than a medication code (quantity, dose, route, frequency, duration, allergy and interaction checks: the pharmacy department defines it, the server and core do not have it, and the pharmacy form says so), a SOAP note screen, imaging and pharmacy order status (lab orders show theirs), showing results, real SSO,
i18n (strings are inline Traditional Chinese), React lint rules, a production
server for the built bundle.
