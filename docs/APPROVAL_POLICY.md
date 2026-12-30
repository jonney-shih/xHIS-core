# Approval policy: how a deployment supplies one

An `ApprovalPolicy` says which roles may issue which risk tier of
instruction (`auto`, `review-required`, `approval-required`; the tier of
each instruction is fixed in code, e.g. `agentic/risk/outpatient.ts`). It
is the single place where "who is allowed to do what" is decided, so it is
a **credentialing decision of the institution**, not an engineering one.

`@xhis/core` ships only `EXAMPLE_*` policies, documentation of the shape.
The outpatient example lets a `charge-nurse` place a CPOE order, which is
a plausible demo and not something to take on trust.

This page covers the mechanism `@xhis/api` provides so a real policy can
be supplied, reviewed and traced. **It does not contain the policy.**

## What the mechanism guarantees

- **A durable deployment cannot run on the placeholder.** With
  `XHIS_POSTGRES_URL` set, `XHIS_API_APPROVAL_POLICY_FILE` is required;
  without it the process exits 1 before connecting or listening.
- **A bad policy stops the process.** An unreadable file, invalid JSON or a
  malformed document exits 1 with every problem listed. There is no
  fallback to a more permissive policy.
- **Strict format.** Typos are errors, not ignored (see below).
- **Deny by default.** A role not listed in a tier gets nothing from it,
  and an explicit empty tier (`[]`) means "no role". If an identity holds
  several listed roles, the audit records the first one in the tier's list
  order, not every role it holds.
- **Every decision names the rules it was made under.** The policy
  `version` is written to the audit record of every attempt, refused ones
  included (`HumanActionAuditRecord.policyVersion`), and to the request log.
  The built-in placeholder reports the version `EXAMPLE-UNAPPROVED`, so an
  audit record written under it is recognisable as such, and a document
  may not claim that version.
- The policy is read **once at startup**. Changing it means restarting
  with the new file; there is no hot reload, so a running process never
  silently changes who may act.

## File format

```json
{
  "version": "<an identifier the institution controls, e.g. a document number and revision>",
  "approvedBy": "<who or which body signed this off>",
  "approvedAt": "<ISO-8601 instant, e.g. 2026-07-01T09:00:00.000Z>",
  "policy": {
    "auto": [],
    "review-required": ["<role>"],
    "approval-required": ["<role>"]
  }
}
```

The role names above are **placeholders**: they must be the role names
your identity provider actually returns (for LDAP, the values in the
group-to-role file `XHIS_LDAP_GROUP_ROLE_MAP_FILE`; at startup `xhis-api`
prints any role the two files spell differently, advisory only because a
read-only role legitimately appears in no tier). Rules enforced when the file
is read:

- all four top-level keys are required, and no others are allowed;
- all three tiers are required (omitting one is an oversight, not a
  decision), and no other tier names are allowed;
- a role is a non-empty string without surrounding whitespace, at most 128
  characters, listed at most once per tier;
- `version` and `approvedBy` are non-blank strings of at most 128 characters;
- `approvedAt` is a real ISO-8601 instant (a date alone is rejected).

## Decisions the institution has to make

These are deliberately not made in code:

1. **Who may place a CPOE order?** `PlaceCpoeOrder` is `review-required`,
   so this is the `review-required` list. Physicians only? Residents?
   Nurse practitioners? Is a verbal order from a nurse ever valid, and if
   so, is that this tier or a separate workflow?
2. **Who may finalize a SOAP note and complete an encounter?** Both are
   `approval-required`. Note that `review-required` and `approval-required`
   are separate lists, but a role present in the first and absent from the
   second may do the lighter things only.
3. **Which instructions deserve a stricter tier?** The tier of each
   instruction is in code, not in the policy file. If, say, medication
   orders should need more than lab orders, that is a code change to
   `risk/outpatient.ts` first, because today all three order types share
   one tier (`pharmacy` orders especially: see
   `docs/GO_LIVE_GAP_ASSESSMENT.md`).
4. **Who drafts, who signs, and how is a change made?** The format records
   `approvedBy` and `approvedAt`, but the process behind them (committee,
   review cadence, emergency changes, how an old version is retained) is
   the institution's. A version must never be reused for different content,
   because the audit trail relies on it naming one exact set of rules.
5. **Time-limited credentials.** A role may depend on a licence or
   credential that lapses; the identity provider already receives the
   decision time for this (`nursingIdentityProvider`), but a policy file
   cannot express it.

## Not covered yet

- Only the **outpatient** policy is wired through `@xhis/api`; it is the
  only domain the API exposes. Other domains' policies stay `EXAMPLE_` until
  they are exposed.
- **Agent proposals** (`act()`) are not governed by this file: the API has
  no endpoint for them yet.
- The audit store itself is still undecided (agent audits and human audits
  may be merged or not), so the version is recorded, but where it is kept
  and for how long is open.
- There is no separation of duties (the same person may draft and sign a
  policy file); that is an organizational control, not code.
