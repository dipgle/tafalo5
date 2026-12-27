# tfl5 API Reference

> Companion to [app-builder-guide.md](./app-builder-guide.md) (concepts),
> [acl-model.md](./acl-model.md) (authorization) and
> [security-model.md](./security-model.md) (trust boundaries). Endpoint
> reference for app developers + AI agents consuming tfl5 via REST.

## How to read this document

The API is **stable by contract**: the route surface is fixed, and only the
tfl5 platform adds routes to it. Your app never defines its own HTTP routes —
it composes behaviour out of the endpoints below (plus tenant-authored code
that runs *inside* them: schema validators, JS hooks, WASM operators). Routes
are added over time; existing request/response fields are additive.

Endpoints fall into three groups, and this document keeps them apart:

| Group | Who calls it | Marker |
|---|---|---|
| **App-developer API** | your app / your users, with a session cookie or a service token | the bulk of this document |
| **Optional subsystems** | only on deployments where they are enabled | flagged inline; see also [security-model.md §10](security-model.md) |
| **Unauthenticated surfaces** | browsers, webhooks | auth line says *Anonymous* |

Do not assume an optional subsystem is live just because its endpoints are
documented here; it may be unavailable on your deployment.

## Conventions

- **Transport:** HTTPS, bodies `application/json` unless the endpoint is
  marked *multipart*.
- **HTTP method:** POST for every endpoint except the GETs flagged inline
  (`/platform/info`,
  `/billing/catalog`, `/auth/magic`, `/auth/vneid/callback`, `/auth/sso`,
  `/auth/sso/logout`, `/_sso/accept`, `/_signed/:token`, `/verify-email`, `/app/site/preview`,
  `/public/:app_tid/:resource_ma/:public_code`, `/sdk.js`, `/sdk.mjs`,
  `/sdk-ui.js`, `/sdk-ui.mjs`, `/_tfl5/vendor/:file`, `/ws/chat`,
  `/ws/durable/subscribe`).
- **Unknown body keys on list endpoints (since 2026-12-18):** a key the endpoint does not read is refused with 400
  `unknown_field`, and `field` names it. Before, it was ignored, so a misspelt filter returned the unfiltered list.
  - Covered: `/app/doc/list`, `/app/member/list`, `/app/roles/list`, `/app/acl/list`, `/app/file/list`,
    `/app/file/site-list`, `/app/file/trash-list`, `/app/release/list`, `/app/bundle/list`, `/app/domain/list`,
    `/app/domain/whitelist/list`, `/app/durable/mail-grant/list`, `/app/audit/list`, `/app/msg/channel/list`,
    `/app/listing/request`, `/org/member/list`, `/org/invite/list`, `/org/msg/export/list`, `/msg/channel/manage_list`,
    `/msg/mentions/list` and the `/admin/*` lists.
  - Exceptions: `/admin/public-form/list` also accepts `admin_app_tid`. `/app/resource/list` still ignores unknown
    keys, because a v2 page's `sources` may post any arguments to it.
- **Identifiers (`tid`)** are prefixed, hyphenated UUIDs: `u-…` users,
  `a-…` apps, `r-…` resources *and* roles, `d-…` docs and file rows,
  `g-…` groups, `sh-…` shares, `iv-…` invites, `src-…` signed sources,
  `bv-…`/`bf-…` bundle versions/files, `lr-…` license requests,
  `u-svc-…` service principals. Legacy rows created before the platform
  standardised on `-` may still carry `u_<uuid>`; the ACL layer
  canonicalises both forms to the same identity, so compare canonically
  rather than by string prefix.
- **Session:** cookie `_token` (the platform may rename it).
  Issued by `/login`, `/auth/google`,
  `/auth/microsoft`, `/auth/magic`, `/auth/qr/poll`,
  `/auth/telegram/login`, `/auth/phone/verify`, `/auth/vneid/callback`,
  `/_sso/accept`. Cleared by `/logout`.
- **Service token (server-to-server):** `Authorization: Bearer <token>` is
  tried **before** the cookie. The token must be a live
  tfl5 service token;
  revoked/expired tokens fall through to anonymous rather than erroring.
  Tokens are issued by the platform and act **as the
  subject user** — same ACL, no extra powers. A bearer token that isn't a
  tfl5 service token (e.g. someone else's JWT) is ignored, not rejected.
  A token may additionally be **scoped to a set of request paths** —
  see [Service-token scopes](#service-token-scopes).
- **Success envelope:**
  ```json
  { "result": true, "data": <object|array>, "timestamp": 1700000000000 }
  ```
  Some endpoints put their payload in a named key instead of `data`
  (`/login` → `user`, `/app/site/list` → `entries`, `/app/chat/history` →
  `messages`, …). The per-endpoint sections below give the real key.
- **Error envelope:** always carries `code`; match on `code`, never on
  `msg` (messages are reworded and localised).
  ```json
  { "result": false, "msg": "...", "code": "<code>", "timestamp": ... }
  ```
- **HTTP status is meaningful again.** Older tfl5 releases returned HTTP
  200 for validation failures; current builds do not:

  | Condition | Status | Body |
  |---|---|---|
  | Bad request (generic or coded) | **400** | `{result:false, msg, code}` |
  | Not signed in / expired session | **401** | `{isSignout:true, result:true, code:"unauthorized"}` |
  | Signed in but not permitted | **200** | `{result:false, msg:"Access denied", code:"access_denied"}` |
  | Not found | **200** | `{result:false, msg:"not found", code:"not_found"}` |
  | Refused — a quota is spent | **402** | `{result:false, msg, code}` (+ `data`) |
  | Refused — conflicts with current state | **409** | `{result:false, msg, code}` (+ `data`) |
  | Refused — payload over a cap | **413** | `{result:false, msg, code}` (+ `data`) |
  | Rate limited | **429** | `{result:false, code:"rate_limit_exceeded"}` + `Retry-After` |
  | Server error | **500** | `{result:false, msg:"internal error", code:"internal"}` — the real cause is never echoed |

  Some deployments may still answer HTTP 200 in place of these statuses,
  and **each class can differ independently** —
  the 400 class, 401, and the
  402/409/413 refusal class — while
  some statuses never move (see below). Because of all this, and
  because `access_denied` / `not_found` are 200 by design, a correct
  client checks `result` + `code` **and** the status — not the status
  alone.
- **Business refusals: the status is now per-refusal, and you may not
  hard-code it.** Older releases answered HTTP 200 for every
  business-rule failure. A refusal now carries a status chosen at the
  refusal site, because the three answers mean different things to a
  client deciding whether to retry, to pay, or to give up: **402** when a
  quota is spent, **409** when the request conflicts with a state the
  caller must change first, **413** when a payload is over a cap.

  The **envelope is unchanged**: `{result:false, msg, code, timestamp}`,
  plus a `data` object *only* at sites that have numbers to report (cap,
  used, remaining). Where a refusal has no numbers, `data` stays
  **absent** — it is never emitted as `"data": null`, so a `code`-based
  classifier written against the old 200s keeps working untouched.

  **There is no single "refusal" shape.** Three kinds of rejection produce
  non-200 statuses:

  | Kind | Status | Can some deployments answer it as 200? | Example codes |
  |---|---|---|---|
  | per-site refusal | 402 / 409 / 413 | yes | `quota_exceeded`, `owner_protected`, `resource_not_deleted`, `domain_quota_reached` |
  | coded bad request | 400 | yes | `conflict`, `pack_not_buyable`, `file_too_large` (write side) |
  | metered-credit refusal | 402 | **never** | `insufficient_credits` |

  The third row is not an oversight. Two consequences a
  client must handle: no deployment answers it as 200,
  and its envelope carries **no `timestamp`** — it is
  `{result:false, msg, code}` and nothing else, the one refusal shape in
  this document missing that field.

  Two more things follow, and both bite:
  - **ACL denials did not move.** `access_denied` is still HTTP 200, by
    design. A client that tests `res.ok` alone still reads "success" on
    every permission failure. That check has never been sufficient and
    still is not.
  - **The conversion is per-site, not universal.** Plenty of business
    refusals remain handler-authored 200 envelopes — `folder_not_empty`,
    `acl_token_unknown`, `user_not_found`, `acl_array_too_large`,
    `draft_disk_missing`, `share_not_found` and others. Treat the status
    as informative and the pair (`result`, `code`) as authoritative; the
    per-endpoint sections and the [error-code table](#error-codes) give
    the real status for each code.

  Sizes in refusal messages are rendered from binary values with decimal
  labels — 52,428,800 B prints as `50.0MB`. Compare the byte counts in
  `data`, never the words in `msg`.
- **Rate limits** (indicative values; they may differ on your deployment):
  `/login`, `/reg`, `/auth/*`, `/user/2fa/*` → about 10 req/min per IP;
  `/app/doc/*`, `/app/file/upload`,
  `/app/file/save` → about 500 req/min **per tenant** — the tenant is
  the one named by the `id_app` header, and the cap depends on the tenant's
  plan; a request without `id_app` falls
  into the per-IP general bucket; everything else → about 600 req/min per IP.
  Not rate limited: `/security/csp-report`, `/ws/chat`,
  `/ws/durable/subscribe`, and your app's pages and static files.
  Rejection is 429 + `Retry-After`.
- **Permission tags:** Anonymous / Authenticated / Reader / Editor /
  Designer / Manager / Owner / per-doc ACL. Union
  semantics — see [acl-model.md](./acl-model.md). Owner = the app's author
  only; Manager = Owner ∪ `managers[]`; Designer = Manager ∪
  `designers[]`; Editor = Designer ∪ `editors[]`; Reader = Editor ∪
  `readers[]`.
- **`noaccess[]` vetoes at every level — except the app `author`.** The
  author short-circuits every check, so ownership stays an unrescindable
  recovery path. The same bypass applies to per-doc ACL for the app
  owner/managers and for a doc's own author.
- **Signout envelope — three shapes, and `result` lies in two of
  them.** Most handlers answer **401** +
  `{"isSignout": true, "result": true, "code": "unauthorized"}`. The
  older handlers answer **HTTP 200** with a bare
  `{"isSignout": true, "result": true}` and no `code` instead. In this
  build that is: `/app/list`, `/app/update`'s create branch, `/user`, and
  the signed-in `/user/*` account routes (`profile`, `profile/update`,
  `change-password`, `set-password`, `username/change`, `link`,
  `send-verification`, `data/export`, `data/erase`, `data/erase/cancel`,
  `email/list`, `email/add`, `email/remove`, `email/promote-primary`,
  `email/send-verification`), plus `/license`, `/license/redeem`,
  `/license/my-tokens`, `/licenses/usage` and `/licenses/preview-upgrade`. Treat `isSignout: true` as "signed out" on
  any status. The
  [`/service/*`](#service-entitlements) pair answers **HTTP 200** with
  `{"isSignout": true, "result": false}`.

  Note what that first shape does: **`result` is `true` on a request
  that was refused for having no session.** A client branching on
  `result` alone reads "you are not logged in" as success, and the same
  client reads the `/service/*` variant as failure — two opposite
  conclusions from the same condition. The field is not a verdict on the
  request here; it is a legacy transport flag.

  **Treat `isSignout` as the signal** — check it before `result` and
  before the status, on every response.
- **Email-verification gate — owner-only.** Every level above Reader
  (Owner / Manager / Designer / Editor) additionally requires
  a verified email address **only when the caller is the app's own
  author** — whatever the endpoint does, so read-only calls gated above
  Reader (for example the Owner-gated billing reads `/billing/history`,
  `/billing/credits/balance`, `/billing/invoice/get`) answer HTTP 400
  `email_not_verified` to an unverified author too. The one exception is
  document CRUD: `/app/doc/*` never applies this gate (files and app
  creation still do). A user who reached
  write-class through an explicit ACL grant is exempt — the owner already
  vouched for them. Reader is always exempt, and accounts with no email on
  record at all (phone-OTP, VNeID) are exempt because there is no inbox to
  verify. Creating a *new* app is gated separately and does require a
  verified email. Failure code: `email_not_verified`.
- **CORS:** a platform-configured origin whitelist gates credentialed
  cross-origin calls; absent → permissive but **non**-credentialed (cookies
  are not sent). Allowed request headers include `Authorization`,
  `Content-Type`, `Cookie`, `id_app`, `x-tfl5-sdk-version`,
  `x-share-token`.

---

## Service-token scopes

A service token may carry a `scopes` list that restricts **which request
paths it may reach**. The restriction is enforced before the request
reaches the endpoint, so it applies before any ACL check and independently of
what the subject user is allowed to do. Scopes only narrow a token; they
can never grant it something its subject lacks.

**A scope is a request path prefix, matched on segment boundaries, or
the literal `*`.**

| Scope | Permits | Refuses |
|---|---|---|
| `/app/bundle` | `/app/bundle`, `/app/bundle/upload`, `/app/bundle/activate` | `/app/bundlefoo`, `/app/bundle-admin/wipe` |
| `/app/bundle/` | identical — a trailing slash is ignored | — |
| `*` | everything | nothing |
| `""` (blank entry) | nothing | everything |

The boundary rule is the point: a prefix match alone would let
`/app/bundle` reach `/app/bundle-admin/wipe`. Matching requires the next
character to be `/`, or an exact equality.

### Two grandfather clauses, both load-bearing

**1. An empty `scopes` list means unrestricted.** *Every token minted before
scopes existed* has an empty list and is unaffected. Enforcement is opt-in by minting, never
retroactive.

**2. A scope the gate cannot evaluate does not restrict.** Only entries
equal to `*` or beginning with `/` are evaluated. A token whose scopes
are all dot-named labels — `["app.list"]`, `["user.read"]` — has nothing
evaluable in it and is therefore treated as **unscoped**. This is the trap worth stating plainly: a label list
*looks* like a restriction and is not one.

**A mixed list is enforced against the evaluable half only.** Given
`["app.list", "/app/bundle"]`, the path scope is enforced and the legacy
label neither widens it back nor matches anything itself — `app.list`
does not match `/app/list`. So adding a path scope beside your old
labels does tighten the token; it does not leave a hole.

### Refusals

| Code | Status | When |
|---|---|---|
| `token_scope_denied` | **403** | the request path is outside the token's evaluable scopes. `data: {path, scopes}` |
| `token_scope_unavailable` | **503** | the gate could not read the token's scopes — fail-closed, retry |

`data.scopes` is the **full** stored list, including any unevaluable
legacy labels, while `msg` names only the evaluable subset — so the two
can legitimately differ in length.

The 503 fires only when a service-token bearer is
present *and* the scope lookup itself errors (an internal problem). An
**unknown** token does not produce it: the gate falls through to the
normal anonymous path, deliberately, so it cannot be used to
distinguish "no such token" from "wrong scope".

### What the gate does not cover

The gate covers the application API, not every route. These are
reachable by a scoped token regardless of its
scopes: `/security/csp-report`,
`/ws/chat`, `/ws/durable/subscribe` and the public asset routes.
Scopes are a blast-radius control for the
application API, not a substitute for the platform's own access checks.

### Getting a token

Service tokens are issued by the platform. The plaintext is
shown **once**, at issue — store it as a secret. Scopes take effect only
when at least one entry is `*` or starts with `/`; a scope list without
such an entry leaves the token unrestricted. When you ask for a
restricted token, confirm that its scopes are enforced before relying
on the restriction.

---

## Authentication

### POST /reg

**Auth:** Anonymous.

**Body:**
```json
{
  "username":        "string",  // required
  "password":        "string",  // required, >= 6 chars
  "re_password":     "string",  // required, must match password
  "email":           "string",  // required, plausible address (see below)
  "mobile":          "string",  // optional
  "name":            "string",  // optional
  "turnstile_token": "string"   // required when the platform's bot gate is on
}
```

**Response (success):**
```json
{ "result": true, "data": { "tid": "u-...", "username": "..." },
  "timestamp": 1700000000000 }
```

**Notes:**
- All validation failures return HTTP 200 with `msg` + `code` in
  (`validation_invalid`, `validation_password_short`,
  `validation_username_taken`, `validation_email_taken`).
- `email` must be a *plausible* address: exactly one `@`, non-empty
  local part, no whitespace, ≤ 254 chars, and a domain with at least two
  non-empty dot-separated labels. (`/auth/email-link` is looser — it only
  requires an `@` and ≤ 320 chars.)
- PII (email/name/mobile) is encrypted at rest; lookup is by SHA-256
  hash of the address.
- `validation_password_short` is returned as HTTP 400; the other
  `/reg` validation codes are HTTP 200 envelopes.
- Fires `auth.register` audit + best-effort verification email.

### POST /login

**Auth:** Anonymous.

**Body:**
```json
{ "username": "string", "password": "string" }
```

**Response (success):** sets `_token` cookie.
```json
{ "result": true, "user": { "tid": "u-...", "username": "..." },
  "timestamp": ... }
```

**Response (failure):** the same message for a wrong username and a wrong
password.
```json
{ "result": false, "msg": "<localised message>",
  "code": "auth_invalid_credentials", "timestamp": ... }
```

`msg` is a fixed server string (in this build, Vietnamese; there is no
locale negotiation) — branch on `code`.

**Temporary lockout.** Failed password sign-ins are counted
per ACCOUNT (the folded username), so every address shares one count — the
per-IP limiter stays separate. At the
policy's limit the account is closed for a while and **even the right password
is refused** until it passes:
```json
{ "result": false, "msg": "<localised>", "code": "login_locked",
  "retry_after": 843, "timestamp": ... }
```
`retry_after` is whole seconds. A successful sign-in deletes the count, and
failures older than the window start it over. Unknown usernames are counted
too, so `login_locked` says nothing about whether an account exists.
Repeated failures lock the account temporarily; wait `retry_after`
seconds before trying again. The same lock applies to
`/auth/device/login` and the password step of biometric enrolment.

**Bot gate.** When the bot gate is enabled on your deployment, `/login` requires a
`turnstile_token` (same switch as `/reg`) and refuses before any password work:
```json
{ "result": false, "code": "turnstile_failed", "timestamp": ... }
```
The sign-in page renders the widget when `/platform/info` reports
`turnstile_enabled` and a `turnstile_site_key`.

**Username matching folds case and Vietnamese diacritics.** `/reg`
stores the *folded* form of whatever username was typed, so someone who
registered as `rdA_x` is stored as `rda_x` — and signing in as `rdA_x`
used to fail. Login now matches the raw string **or** the folded form,
preferring an exact raw match when both exist (rows written before the
folding existed may hold usernames that no longer round-trip).

The folding is Vietnamese-specific, not general Unicode normalisation:
it maps the precomposed Vietnamese vowel families to their base letters
folds the Vietnamese letters d-with-stroke (U+0111 / U+0110) to `d`/`D`,
strips a fixed set of punctuation (`! % ^ * ( ) + = < > ? / , : ; ' " & # [ ] ~ $` — `@`, `.`, `_` and
`-` survive), turns whitespace runs and edge dashes into `_`, then
lower-cases. Accents outside that table (u-umlaut, n-tilde, Cyrillic, …) pass
through untouched. Envelope and error codes are unchanged.

**Notes:** legacy SHA-256 hashes silently rehash to argon2id on
successful login. Fires `auth.login.success` / `auth.login.fail`
audit rows.

### POST /logout

**Auth:** Anonymous (idempotent). Clears `_token` cookie (both
host-scoped and Domain-scoped variants) and the `_2fa_verified`
cookie, so the next sign-in in that browser is asked for its 2FA code
again. Returns `{ "result": true }`.
The cookie is not revoked on the server: a copy of its value keeps working
until it expires (24 h from sign-in). To end every session of a user, change
the password; `/user/change-password` bumps the session watermark.

### POST /auth/email-link

**Auth:** Anonymous. Magic-link request.

**Body:**
```json
{ "email": "string", "redirect_to": "/path or #frag" }
```

**Response:** always the same opaque success message regardless of
whether email exists (anti-enumeration).

**Notes:**
- TTL 15 min; max 3 outstanding tokens per email.
- 32-byte random token; only SHA-256 hash stored.
- Best-effort email; failure does not change response.

### GET /auth/magic?token=...

**Auth:** Anonymous.

Consumes a magic-link token, sets `_token` cookie, redirects to the
sanitised `redirect_to` (or `/#/apps`). Returns an HTML interstitial
(`text/html`). First-time email → auto-creates a user with
placeholder username `user_<8hex>` and a verified email.

### POST /auth/google

**Auth:** Anonymous. Google Sign-In with One Tap / button.

**Body:**
```json
{
  "credential": "<google-id-token JWT>",   // required
  "password":   "string"                   // required only when linking
                                           // to an existing unverified
                                           // local account
}
```

An optional `app_tid` field may also be sent: when it names an app that
configured its own Google OAuth client, the token's audience is verified
against **that app's** client id instead of the platform-global one, so
an app can use its own consent screen. `GET /platform/info?app_tid=…`
returns the matching client id for rendering the button.

**Response:** sets `_token` cookie on success.
- New email → creates user (`auth_methods=['google']`, verified).
- Verified existing account with same email → auto-link.
- Unverified existing account → demands `password` to prove ownership.
  Without it: `{ "requires_password": true, "username_hint": "..." }`.

### GET /auth/google/start · GET /auth/google/callback

**Auth:** Anonymous. Google sign-in by **server-side redirect**: one
redirect URI on the OAuth client instead of one authorized origin per host.
Runs only on the SSO authority host (`sso_authority_host` in
`GET /platform/info`); every other host reaches it through `/auth/sso`.

Usable when `GET /platform/info` says `"google_redirect_ready": true`
(Google redirect sign-in is available on your deployment). Otherwise
`/start` answers 404 with a page saying what is missing.

**Start:** navigate the browser (do not `fetch`) to
`https://<authority>/auth/google/start?return_to=<path>`. `return_to` is a
path on the authority host (default `/`); to come back to another host,
pass `/auth/sso?return_to=<absolute url on that host>`. The server answers
303 to Google (authorization code, PKCE S256, `nonce`) and sets a sealed,
HttpOnly flow cookie scoped to `/auth/google/callback` (10 minutes).

**Callback:** Google sends the browser to
`https://<authority>/auth/google/callback`. The flow cookie must be the one
this browser started (otherwise refused — another browser, or a forged
`state`); the code is exchanged with the client secret and PKCE verifier,
the ID token is checked exactly like `POST /auth/google` plus its `nonce`,
and the same account-linking rules apply. Success: `_token` cookie + 303 to
`return_to`. An unverified existing account with the same email cannot be
linked here (there is no password field on a redirect) — the page says to
sign in with that account's password. Every refusal is a short HTML page
with a link back to the sign-in page.

### POST /auth/microsoft

**Auth:** Anonymous. Microsoft (MSAL) sign-in — same shape and same
link-decision policy as `/auth/google`.

**Body:** `{ "credential": "<MSAL id token>", "password"?: "...",
"app_tid"?: "a-xxx" }`.

**Verification:** RS256 against Microsoft's published keys,
audience pinned to the resolved client id (per-app when `app_tid` names
an app with its own, otherwise the platform-global one), issuer checked
against the token's own tenant.

**Email trust:** work/school (organisational directory) accounts are
trusted. Personal Microsoft accounts are trusted only when the token
carries the "email domain owner verified" claim — otherwise the flow
falls back to `requires_password` even for an already-verified local
account.

**Response:** sets `_token` cookie; `{result:true, user:{tid, username}}`.
Link-required replies carry `requires_password: true` and
`username_hint` rather than a `code`.

Note: `/user/link` with `provider: "microsoft"` is stricter — it refuses
an untrusted email outright instead of offering the password fallback.

### POST /auth/qr/start

**Auth:** Anonymous (desktop side).

**Body:** `{}` (no input).

**Response:**
```json
{ "result": true, "data": {
    "session_id":  "<base64url, 43 chars>",
    "poll_token":  "<base64url, 43 chars>",
    "approve_url": "https://<host>/#/qr-approve?s=<session_id>",
    "expires_at":  1700000000000,
    "ttl_ms":      300000
}, "timestamp": ... }
```

`poll_token` is for the desktop that called `start` and nobody else: keep it in
memory, never put it in the QR or the URL. `/auth/qr/poll` needs it — the
`session_id` alone (which IS in the QR) cannot be polled into a session.

### POST /auth/qr/approve

**Auth:** Authenticated (mobile side).

**Body:** `{ "session_id": "..." }`.

**Response:** `{ "result": true, "data": { "approved": true } }` or a
soft error if expired / already approved.

### POST /auth/qr/info

**Auth:** Authenticated (mobile side) — read before offering Approve.

**Body:** `{ "session_id": "..." }`.

**Response data:** `{ "desktop_ip", "desktop_ua", "created_at", "expires_at" }`
of the browser that called `start` — show them, so a code relayed from someone
else's browser shows a place and a browser that are not the approver's. A soft
error (`result: false`) if the session is unknown, decided or expired.

### POST /auth/qr/poll

**Auth:** Anonymous (desktop polling). Sets cookie when transitioning
to `consumed`.

**Body:** `{ "session_id": "...", "poll_token": "..." }` — both from `start`.
A wrong or missing `poll_token` answers `expired`, exactly like an unknown
session.

**Response data:** `{"status": …}`, one of `"pending"`, `"expired"`,
`"rejected"` or `"consumed"`. On the poll that *performs* the
transition to `consumed`, the reply also carries `user: {tid, username}`
and sets the cookie; a later poll of the same already-consumed session
reports `consumed` with neither.

`"approved"` is never observed on the wire — an approved session is
transitioned to `consumed` within the same request. `"expired"` is also
what an **unknown** `session_id` returns, deliberately, so polling is
not an oracle for which ids exist.

### POST /auth/qr/reject

**Auth:** **none — deliberately.** Body: `{session_id}`. Cancels a
pending QR handshake from the phone side.

**Response:** `data: {rejected: true}` on success, or HTTP 200
`{result:false, msg:"QR session not found, expired, or already
approved."}` — byte-identical to `/auth/qr/approve`'s failure message,
so neither endpoint can be used to probe which session ids are real.

**Why there is no gate here, when `/approve` requires one.** Approving
*asserts an identity* ("sign that desktop in as me"), so it needs a
session. Refusing asserts nothing; the person holding the phone that
scanned the code just wants to say "not this" — and that phone very
often has not signed in yet, which is the exact situation the flow
exists for. So the gate is possession of the `session_id` and nothing
more.

That is not an open door. The session id is 32 random bytes — 256 bits
— and it is the *same* secret that already gates `/auth/qr/poll`, which
is strictly more powerful because it mints a cookie. Anyone who could
guess it could already consume the sign-in; being able to cancel it adds
no capability. The blast radius of a mistaken reject is one aborted
handshake, and the desktop simply starts another.

**Rejection is legal only from `pending`.** A Cancel that races in after
an Approve cannot revoke a session that has already been handed out.

### POST /auth/telegram/link

**Auth:** Authenticated. Binds a Telegram identity to the caller's
account. Body is the raw Telegram Login Widget payload:
`{ id, first_name?, last_name?, username?, photo_url?, auth_date,
hash }`. Verifies the HMAC with the platform's Telegram bot token. Rejects if the
Telegram ID is already linked to another user.

### POST /auth/telegram/unlink

**Auth:** Authenticated. Body ignored. Removes the link row.

### POST /auth/telegram/login

**Auth:** Anonymous. Same body shape as `/link`. Sets `_token` cookie
when the Telegram ID matches a linked user.

### POST /auth/telegram/status

**Auth:** Authenticated (401 without a valid cookie). Body ignored.

**Response `data`:** `{ configured: bool, bot_username: string|null,
linked: { telegram_id, telegram_username, linked_at, last_login_at } |
null }`.

### POST /auth/phone/start

**Auth:** Anonymous. Phone OTP request.

**Body:** `{ "phone": "0xxxxxxx | +<country>xxxxxxx", "redirect_to": "..." }`.

**Response:** opaque success regardless of phone validity.
A development deployment may include a `dev_otp` field; never rely on it.

**Caps:** at most 3 outstanding OTPs per phone number.

**Delivery:** phone OTP may be unavailable on your deployment. A
delivery failure is swallowed so the response shape cannot be used to
probe; the OTP stays valid, so a retry works once delivery is restored.

### POST /auth/phone/verify

**Auth:** Anonymous. Validates the OTP, sets `_token` cookie.

**Body:** `{ "phone": "...", "code": "6-digit", "redirect_to": "..." }`.

**Response (success):**
```json
{ "result": true,
  "data": { "user_tid": "u-...", "redirect_to": "/#/apps" },
  "timestamp": 1700000000000 }
```
(An older release exposed a standalone `ok` field; it has been removed.)

**Notes:** 10-min TTL per OTP, max 5 attempts. New phones auto-create
a user with placeholder username `phone_<last4>_<rand4>`.

### POST /auth/vneid/start

**Auth:** Anonymous. The handler only requires that the named app has
the `vneid` operator enabled and configured — it does not read the
session cookie.

**Body:** `{ "app_tid": "...", "redirect_to": "..." }`.

**Response:** `{ result, state, authorize_url, warning?, timestamp }`.

**May not be live on your deployment.** Unless a real merchant URL is
configured for the app, the response carries an explicit
`warning` field so a UI can degrade gracefully. Check for `warning`
before treating this as a live identity flow.

### GET /auth/vneid/callback?code=&state=

**Auth:** Anonymous. Validates the state, sets the `_token` cookie.

### GET /auth/sso?return_to=<absolute-url>

**Auth:** Authority host only. Issues a
30-second handoff token bound to `return_to` host, redirects to
`https://<host>/_sso/accept?_sso=<token>&return_to=<path>`. If not
yet logged in on the authority, bounces to `/?continue=...`.

### GET /auth/sso/logout?return_to=<absolute-url>

**Auth:** Authority host only. Ends the **shared** session: clears the
authority's `_token` (and the 2FA marker), answers 303 to `return_to` —
which must be a host this platform serves, exactly like `/auth/sso`, so a
logout can never be an open redirect. Audited as `auth.logout.sso`.

Why it exists: `POST /logout` on an app host can only clear THAT host's
cookie. With one sign-in for every app, the session that matters lives on
the authority, so the next page load would be handed the same session
straight back and the sign-out button would appear to do nothing. `POST /logout`
therefore leaves a single-use, HttpOnly cookie `tfl5_signed_out=1` when an
authority is configured; a browser that opens a page of an app with
`login_required` while that cookie is present is sent HERE instead of to
`/auth/sso`, and the cookie is cleared in the same response. Apps do not
change: their existing "log out, then reload" already produces the hop.

### GET /_sso/accept?_sso=&return_to=

**Auth:** Verifies the handoff HMAC + host binding, sets a local
`_token` cookie (no Domain attr — per-host), redirects to the safe
relative `return_to`.

---

## User account

### POST /user

**Auth:** Authenticated. Body: none.

**Response:**
```json
{ "result": true,
  "user": {
    "tid": "u-...", "username": "...", "license_tid": "...",
    "app_count": 3,
    "groups":    [ { "tid": "g-...", "name": "..." } ],
    "app_roles": { "a-...": [ { "tid": "r-...", "name": "..." } ] },
    "scope_bindings": { "a-...": [ { "scope": "...", "params": [...],
                                     "role_code": "..." } ] }
  },
  "platform": { "test_subdomain_base", "google_client_id",
                "microsoft_client_id", "telegram_bot_username" },
  "timestamp": ... }
```
`groups` / `app_roles` / `scope_bindings` are always present — this is the
call a client uses to render "what am I allowed to do". Returns
`{ "isSignout": true, "result": true }` if the cookie is missing/invalid.

### POST /user/profile

**Auth:** Authenticated. Body: none. Extended account info for a settings
page. No `platform` block (that is only on `/user`).

**Response `user` fields:** `tid, username, license_tid,
license:{tid,name,description,user_max_apps,user_max_total_storage,
app_max_storage}|null, email, name, mobile, email_verified,
emails:[{email_hash,email,unreadable,is_primary,verified,added_at,verified_at}],
auth_methods[], has_password, app_count, total_used_storage, created_at,
erase_requested_at, erase_after, unreadable[]`.

**PII is decrypted on the fly, and `unreadable` tells you when that
failed.** A `null` PII field used to mean two incompatible things —
"the user never filled this in" and "the ciphertext exists but the platform
cannot open it right now" — and nothing on the wire distinguished them.
It does now:

- **`user.unreadable`** is an array of field names whose stored
  ciphertext could not be decrypted on this request. It contains only
  `"email"`, `"name"` and/or `"mobile"`; it is `[]` on a healthy
  account and is never null or absent.
- **`emails[].unreadable`** is a **boolean** on each address row (not an
  array). When true, that row's `email` is `null` for the same reason.
  The identical flag appears on `/user/email/list` rows.

**The reading rule:** a null field is "not filled in" **only if its name
is absent from `unreadable`**. Present in `unreadable` means the value
exists and the platform could not open it — typically a temporary
key problem. Do not render it as empty, do not offer to
"restore" it by having the user retype it, and do not treat it as
consent to overwrite. The response still succeeds: one unopenable column
does not fail the profile.

> Note the deliberate contrast with document data. Account PII degrades
> per field; encrypted **doc** fields do not degrade at all — one
> unopenable cell fails the whole read with a 500. See [One unopenable
> cell fails the whole read](#one-unopenable-cell-fails-the-whole-read).

### POST /user/profile/update

**Auth:** Authenticated.

**Body:** `{ "name"?: "...", "mobile"?: "..." }`. Omitted = leave
unchanged; empty string = clear the column. Does **not** touch email or
username — those have their own flows. Returns
`{result:true, msg:"Profile updated"|"Nothing to update"}`.

### POST /user/change-password

**Auth:** Authenticated.

**Body:** `{ "current": "...", "new": "...", "re_new": "..." }`.

**Notes:**
- New password must be ≥ 6 chars and match `re_new`.
- Refuses for accounts without `'password'` in `auth_methods`
  (e.g. Google-only). Opaque "Current password is incorrect" on
  failure (no timing leak vs `/login`).
- Fires `auth.password.changed` audit row.

### POST /user/set-password

**Auth:** Authenticated. Gives a **passwordless** account (Google /
Microsoft / magic-link / phone) its first password.

**Body:** `{ "new": "...", "re_new"?: "...", "code"?: "<totp>" }`.
`re_new` is only compared when non-empty. `code` is required when the
account has a confirmed 2FA enrolment.

**Codes:** `has_password` (account already has one — use
`/user/change-password`), `totp_required`.

**Side effects:** adds `'password'` to `auth_methods`, invalidates every
other session, re-mints the caller's own cookie.

### POST /user/username/change

**Auth:** Authenticated. **Body:** `{ "new_username": "..." }` (min 2
chars). Rejects duplicates. Invalidates other sessions and re-mints the
caller's cookie. Returns `{result:true, msg, username}`.

### POST /user/link

**Auth:** Authenticated. Attaches an OAuth identity to the signed-in
account.

**Body:** `{ "provider": "google" | "microsoft", "credential": "<id token>" }`.

The provider's verified email must already be one of the account's own
emails (primary or a verified secondary) — there is **no** cross-account
merge. Otherwise `code: "email_mismatch"`. Success returns the updated
`auth_methods[]`.

### Email addresses (multi-email)

An account has one **primary** email (the one used for login recovery and
the account's verified status) plus any number of verified secondaries. Only
`/user/email/promote-primary` changes the primary.

| Endpoint | Auth | Body | Notes |
|---|---|---|---|
| `POST /user/email/list` | Authenticated | none | `{result, emails:[{email_hash, email, is_primary, verified, added_at, verified_at}]}`, primary first |
| `POST /user/email/add` | Authenticated | `{email}` | Added unverified; sends a verification mail. Duplicate against *anyone's* address → `validation_email_taken` (deliberately indistinguishable) |
| `POST /user/email/remove` | Authenticated | `{email_hash}` | hex SHA-256 of the address, from `/user/email/list`. Cannot remove the primary → `validation_email_primary` |
| `POST /user/email/promote-primary` | Authenticated | `{email_hash}` | Refuses unverified addresses → `validation_email_unverified`. Already-primary is a no-op success |
| `POST /user/email/send-verification` | Authenticated | `{email_hash}` | Re-sends for **any** of the caller's addresses |

Shared codes: `validation_invalid` (malformed address / bad hash),
`not_found`.

### POST /user/send-verification

**Auth:** Authenticated. Body: none. Sends a verification mail for the
account's **primary** address only (use `/user/email/send-verification`
for a specific one). Returns `{result, msg}`; `result:false` with a
reason when already verified or when email sending is unavailable on your
deployment.

### GET /verify-email?token=...

**Auth:** Anonymous. Returns an HTML page (`text/html`), always HTTP 200,
whatever the outcome. Marks the matching address verified (24 h token
TTL), and the account as verified when that address is still the
account's primary. Idempotent.

### Data export & erasure (PDPD / GDPR)

### POST /user/data/export

**Auth:** Authenticated — strictly self-scoped, any account may export
its own record.

**Response `data`:** `exported_at`, `regulation`,
`account:{tid,username,license_tid,created_at,email_verified,used_storage,app_count}`,
`emails:[{is_primary,verified,added_at,verified_at}]` (**no plaintext
addresses** — those come from `/user/email/list`),
`app_memberships:[{app_tid,app_name,manager,editor,reader}]` (direct
membership only, not membership inherited through a group or role), plus
two explanatory `note` strings. Documents and files inside an app are
exported through that app's own `/app/doc/*` and `/app/file/*` APIs.

### POST /user/data/erase

**Auth:** Authenticated **plus a second factor**: the account's password
if it has one (`code: "password_required"`), otherwise a valid TOTP /
backup code when 2FA is enrolled (`code: "totp_required"`).

**Body:** `{ "password"?: "...", "code"?: "..." }`.

**Refused** with `code: "owns_apps"` (and the offending `app_tids[]`) if
the caller still authors any live app — transfer or delete them first.

**Behaviour:** stamps an erasure request and logs the caller out
immediately. The actual erase runs later, after a grace window
(`erase_after` in the response; 24 h by default). Repeat calls keep the **first** timestamp — the grace
window never restarts.

### POST /user/data/erase/cancel

**Auth:** Authenticated (sign in again inside the grace window).
Body: none. `code: "no_pending_erasure"` when there is nothing to cancel.

### POST /user/2fa/enroll

**Auth:** Authenticated. Always overwrites prior enrolment.

**Response data:** `{ provisioning_uri, secret_base32, backup_codes[],
confirmed: false }`. Frontend renders the URI as a QR for the
authenticator app. **The secret + backup codes are returned ONLY here;
never re-fetchable.** User must call `/user/2fa/confirm` to activate.

Re-enrolling over a **confirmed** enrolment is refused
(`twofa_already_confirmed`) — disable first.

### POST /user/2fa/confirm

**Auth:** Authenticated. Body: `{ "code": "6-digit" }`. Activates the
enrolment when the TOTP matches. Codes: `twofa_not_enrolled`,
`twofa_invalid`. Confirming twice is a no-op success.

### POST /user/2fa/verify

**Auth:** Authenticated. Body: `{ "code": "6-digit OR backup-code" }`.
In-session step-up challenge. On success sets the `_2fa_verified`
cookie and returns `{verified:true, valid_until}` (30-minute TTL by
default). Backup codes are consumed on use.

**Lockout:** 5 failed challenges within 15 minutes locks the account out
of this endpoint — HTTP **429**, `code: "twofa_locked"`, with
`retry_after_ms`. While locked, even a correct code is refused.

Other codes: `twofa_not_enrolled`, `twofa_not_confirmed`,
`twofa_invalid`.

### POST /user/2fa/disable

**Auth:** Authenticated + valid TOTP/backup code. Body: `{ "code": "..." }`.
Wipes the enrolment and drops the 2FA cookie. Calling it while not
enrolled is a no-op success (`{disabled:true, was_enrolled:false}`).

### POST /user/2fa/regenerate-backup-codes

**Auth:** Authenticated + valid TOTP/backup code. Body: `{ "code": "..." }`.
Returns a fresh `backup_codes[]` array; every prior code is invalidated.

### POST /user/2fa/status

**Auth:** Authenticated. Body: none. Returns
`{ enrolled, confirmed, enrolled_at, last_used_at,
backup_codes_remaining }`. Never returns the secret or code hashes.

---

## Identity facets (avatar / display name sharing)

A user stores a small set of personal **facets** and chooses who may see
them. Two facets exist today: `avatar` (a `data:image/{png,jpeg,webp}`
URL, ≤ 96 KB) and `display_name` (1–64 chars). All endpoints are
self-scoped — you can only write your own facets and read what others
have granted you.

| Endpoint | Auth | Body | Returns |
|---|---|---|---|
| `POST /user/identity/get` | Authenticated | none | `{facets:{avatar,display_name}}` — your own |
| `POST /user/identity/set` | Authenticated | `{facet, value}` | `{result:true}` |
| `POST /user/identity/remove` | Authenticated | `{facet}` | `{result:true}`; also revokes every grant on that facet |
| `POST /user/identity/share` | Authenticated | `{facet, audience_type, audience_ref, expires_at?}` | `{grant_id}`; idempotent per tuple |
| `POST /user/identity/revoke` | Authenticated | `{grant_id}` **or** `{facet, audience_type, audience_ref}` | `{revoked: <count>}` |
| `POST /user/identity/grants` | Authenticated | none | your own active grants |
| `POST /user/identity/resolve` | Authenticated | `{user_tids[], app_tid?, facets?}` | `{identities:[{user_tid, username, facets}]}` |
| `POST /user/identity/access-log` | Authenticated | `{facet?, since?, limit?}` | who viewed **your** facets |

`audience_type` ∈ `user | group | role | app_members | org | conversation_peers`.
`org` (ref = organization tid): live members of that organization at role
`member` or above see it — guests do not — and only while the subject is
still a member too; sharing to an organization you are not in is
`audience_invalid`. `conversation_peers` takes no `audience_ref` (on share or
revoke): people who are `active` with you in at least one dm or group (a
pending request and channels do not count). Both are checked at every
`resolve`; leaving ends them without deleting the grant. `resolve` caps at
300 user tids per call (extras are dropped), defaults to both facets when
`facets` is omitted, and discloses nothing for banned or erased
subjects. `access-log` returns at most 200 rows (default 50), newest
first, and each row is `{viewer_username, facet, action, granted,
app_context, accessed_at}` — `viewer_username` and `app_context` may be
null. The payload key is `log`, not `data`.

**What the log records, and what it deliberately does not.** `action` is
either `"resolve"` (with `granted: true`) or `"deny"` (with
`granted: false`), and the writing rule is not symmetrical:

| Situation | Row written? |
|---|---|
| Someone else's facet disclosed to a viewer | **yes** — `resolve`, one per facet |
| A viewer refused **every** facet they asked for | **yes** — `deny`, one per refused facet |
| A viewer refused **some** facets but granted others | **no** row for the refused ones |
| You viewing your own facets | no |
| Any lookup of a subject with `erased_at` set | no — nothing at all |
| The subject simply has that facet unset | no |

The partial-refusal hole is deliberate, not an oversight. A viewer who
holds a grant on `avatar`, asks for the default `[avatar,
display_name]`, and gets one of them is what *every ordinary render of a
user list* looks like — for every viewer legitimately admitted, on every
page. Logging it would write a "denied" row per render and push the
probes actually worth seeing off the end of a log that holds at most 200
rows. So the log answers **"who was turned away entirely"**, which is
the shape of somebody fishing, and stays quiet about the routine partial
grant. If you are auditing for probing, a run of `deny` rows is your
signal; the absence of one does not prove nothing was refused.

Codes: `facet_invalid`, `avatar_too_large`, `avatar_invalid`,
`display_name_invalid`, `audience_type_invalid`, `audience_ref_required`, `audience_invalid`,
`revoke_target_missing`. These endpoints answer **401** when not signed
in (rather than the `isSignout` envelope).

---

## Apps

### POST /app/update

Dual-purpose:
- **`tid` absent** → create new app. Owner becomes the caller.
- **`tid` present** → edit existing app.

**Auth (create):** Authenticated + **email verified** + app-creation
quota.
**Auth (edit):** Manager on the app.

**Create quota — two models.** The account carries a consumable balance
(`app_create_rights` bought via [`/billing/app-rights/*`](#app-creation-rights)
minus `apps_created_total`). When that balance has never been
provisioned the platform falls back to the account's license-tier cap. Either way, exhaustion is
`code: "quota_exceeded"` — but at **HTTP 402**, and `data` names *which*
model you hit, because the remedy differs:

```json
{ "cap": "app_create_rights", "rights": 5, "created": 5,
  "remaining": 0, "refundable_on_delete": false }
```
```json
{ "cap": "user_max_apps", "max": 3, "used": 3,
  "refundable_on_delete": true }
```

`refundable_on_delete` is the field to branch a UI on: deleting an app
frees a `user_max_apps` slot immediately, and gives back **nothing** on
the rights model — rights are consumed for good. Note `remaining` appears
on the rights shape only.

**Body:**
```json
{
  "tid":  "a-xxx",                  // optional; presence = edit mode
  "data": {
    "name":        "string",        // required on create, ≤ 200 chars
    "description": "string",        // optional, ≤ 2000 chars
    "icon":        "data:image/...",// optional; small inline data URL
    "single_page": "index.html",    // optional SPA shell — see below
    "error_page":  "404.html",      // optional custom 404 — see below
    "browser_features": ["microphone"] // optional; edit mode only — see below
  }
}
```

**`single_page`** names an HTML file (relative to the app's served
root). When set, a deep link that matches no file serves that shell
instead of a 404 — HTML5-history routing for SPAs. It applies **only to
extension-less paths**: a miss that looks like an asset (`/img/a.png`)
is an asset fetch, not a route, and still gets a real 404.

**`error_page`** names an HTML file served when nothing else matched.
Unlike the SPA shell it is served at a **real HTTP 404**, with
`Cache-Control: no-store` and no ETag, so crawlers and caches read it as
the error it is. It works however the app's front-end is delivered —
individual files, a published site or a bundle.

Both are tri-state: a path sets, `""` clears, omitting preserves.
Editing either needs **Manager**.

**`browser_features`** lists what the app's own pages may ask the
visitor's browser for. Every response the platform sends carries
`Permissions-Policy` with all eight features off:

```
geolocation=(), microphone=(), camera=(), payment=(), usb=(),
magnetometer=(), gyroscope=(), accelerometer=()
```

A feature named here becomes `feature=(self)` on **this app's public
responses** (its bound domains and its test-stage host), so a page there
may call e.g. `getUserMedia({audio: true})`; the browser still asks the
visitor. `(self)` is the app's own origin — never another site — and API
responses, Studio and other apps keep everything off. Allowed names:
`geolocation`, `microphone`, `camera`, `payment`, `usb`, `magnetometer`,
`gyroscope`, `accelerometer`. The list is replaced whole (`[]` turns
everything off again; omitting it preserves), stored in the order above
without repeats, and one unknown name refuses the whole update with
`validation_browser_feature_unknown`. Edit mode only — a create ignores
it, like `single_page`. Needs **Manager**; `/app/get` returns the stored
list as `browser_features`, and the change is recorded in the audit log
(`app.update`, `browser_features: {from, to}`).

> **`error_page` does not un-soft-404 an SPA, and that is permanent.**
> When an app sets both, the SPA shell is tried **first**, so
> extension-less paths keep getting the shell at HTTP 200 and
> `error_page` never sees them. This is not a gap awaiting a follow-up:
> the server cannot know whether `/dashboard` is a real client-side
> route or a typo, and returning a 404 page for one would break the app.
>
> So the division of labour is fixed:
> - **asset-shaped misses** (anything with an extension) → `error_page`,
>   at a real 404;
> - **extension-less misses on an SPA** → the shell, at 200;
> - **static sites with no `single_page`** → `error_page`, at a real
>   404, for everything.
>
> If you are chasing soft-404 warnings in a search console for an SPA,
> `error_page` will not fix them. The fix has to come from your own
> router rendering a not-found view — the platform cannot make that call
> for you.

**ACL fields are rejected here, on both branches.** Passing
`managers`/`editors`/… (flat or nested under `acls`) fails with
`app_update_no_acl_fields` / `app_update_no_nested_acls` rather than
being silently dropped. Use [`/app/acl-set`](#post-appacl-set) or the
[member endpoints](#members--app-acl-admin).

**Response (success):** `{ result, data: <app row>, timestamp }`.

**Notes:**
- Validation soft-failure: `{"msg":"Name invalid","code":"validation_invalid"}`.
  A spent create quota is **not** in that class — it is a 402 refusal
  (above), with `data` naming the cap.
- Side effects on create: an encryption key is provisioned for the app, an
  `app.create` audit event is recorded and the owner's app counters are
  incremented atomically.
- `region` is **not** accepted here: a Manager sending it gets HTTP 400 with
  code `app_update_region_admin_only` and nothing is written. The declared
  data region is set by a platform operator and audited (`app.region`,
  from → to); it is shown read-only on `/app/get` and `/app/list`.
- Full-resolution logo: upload separately (e.g. to
  `assets/logo.<ext>`) — see [Publishing](#publishing-a-frontend).

### POST /app/list

**Auth:** Authenticated. Returns every app where the caller is `author`
or appears in `managers` / `designers` / `editors` / `readers` — directly
or through a role (`[r-…]`) or group token — minus any app where one of
the caller's tokens sits in `noaccess`. Soft-deleted apps excluded.

**Response data:** array of `{tid, name, description, icon, single_page,
used_storage, created_at, updated_at, mobile, code, region}`, sorted by
`created_at DESC`. `region` is the declared data-region code or `null`
(not declared).

### POST /app/get

**Auth:** Reader on the app.

**Body:** `{ "tid": "a-xxx" }`.

**Response data:** the app row — `tid, name, description, icon,
single_page, error_page, author, license_tid`, the six ACL arrays
(`managers, designers, editors, readers, deletable, noaccess`), joined
license info (`license: {tid, name, description, app_max_storage,
user_max_apps, user_max_total_storage}`), plus:

- **`my_level`** — what *this caller* may do here, one of `"owner"`,
  `"manager"`, `"designer"`, `"editor"`, `"reader"`. It is decided by the
  same function every gate calls, so a screen that hides a control on it
  cannot disagree with the server. **Use this instead of reading the ACL
  arrays.** Those arrays hold role and group tokens (`[r-…]`, `G_…`) that
  only the server can resolve, so a front-end that infers a level from
  them is building a second, wrong ladder.
- **`error_page`** — the custom 404 page path, or `null`.
- **`domains_quota`** — `{max, used}`, or **`null`** when the quota could
  not be resolved. Null means *unknown*, never zero and never unlimited;
  the server declines to guess, so a UI must not either.
- **`region` / `region_label_vi` / `region_label_en`** — the app's
  **declared data region** (a preference recorded for contracts and
  cross-border filings; it does **not** move or pin where data is stored).
  `region` is the stable code or `null` when not declared; the labels are
  resolved from the operator-curated catalogue and are `null` when the code
  is absent or no longer in the catalogue. Read-only here: only a platform
  operator assigns it.

### POST /app/region/list

**Auth:** Any signed-in account.

**Body:** `{}`.

**Response data:** active declared-region catalogue, ordered by
`sort_order, code`:
`{code, label_vi, label_en, sort_order}[]`. Used to render labels and
choices; an inactive region is omitted (an app already carrying it keeps
its value and still gets its labels on `/app/get`).

An unknown or inaccessible `tid` also answers `access_denied` — by
design you cannot tell "no such app" from "not yours".

### POST /app/acl-set

**Auth: Manager is the floor, not the gate.** The level actually required
is `strictest(Manager, ladder(buckets this call touches))`, where the
ladder is:

| Bucket touched | Level it demands |
|---|---|
| `managers` | **Owner** |
| `designers` (and the retired `developers`) | Manager |
| `editors`, `readers`, `deletable`, `noaccess` | Designer |
| *no bucket touched* | Designer |

The strictest demand across the buckets in play wins, then the endpoint
floor holds it at Manager or above. **Owner means the app's author and
nobody else** — no role, group or ACL entry can confer it — so appointing
or removing a Manager is reachable only by the app's author, however many
Managers an app has.

**This endpoint prices the *change*, not the payload.** Each bucket is
compared against its stored value by set-equality after normalisation
(sorted, deduped, role tids bracketed), so re-posting a `managers` array
identical to the one already there counts as untouched and demands no
escalation. Only a bucket whose contents actually differ pulls its rung
of the ladder in.

**Body:** every ACL field is optional; omitted = preserve. There are six
arrays — a `developers` key was retired from the API surface and is
dropped if you send it (tolerated, never stored).

**Unknown keys are refused (since 2026-12-17).** Any other key ⇒ 400 `acl_set_unknown_field`, `field` names it,
nothing is written — a typo such as `noacess` used to answer `result:true` and block nobody. Tolerated: `developers`,
and `tid` when it equals `app_tid`. The same rule holds for the bucket names inside `grants` on
`/app/acl/bulk-import`, and for `/app/doc/acl-set` and `/app/file/acl-set` below.
```json
{
  "app_tid":    "a-xxx",   // required
  "managers":   ["..."],
  "designers":  ["..."],
  "editors":    ["..."],
  "readers":    ["..."],
  "deletable":  ["..."],
  "noaccess":   ["..."]
}
```

**Guardrails — three checks, all skipped for the author.** They apply
only when the caller is *not* the app's author; the author is exempt
from all three, so ownership stays an unrescindable recovery path.

- **Cannot remove themselves from `managers`.**
- **Cannot add themselves to `noaccess`.**
- **Cannot remove the app's author from `managers`.** Without this a
  Manager could rewrite `managers` to a set excluding the owner. It is a
  **delta** check, not a presence check: it fires only when the author
  *was* in `managers` and the new array drops them. An app whose author
  was never listed in `managers` is unaffected, which is what lets a
  Manager edit an unrelated bucket without tripping it.

The first two are evaluated against the caller's **full** permission set
— role tokens (`[r-…]`), group tids, username and user tid — not their
bare user tid. Checking the tid alone both false-rejected managers who
hold their access through a role and gave false protection, because it
missed the removal of the very role that granted the access.

Failures are plain **400** `bad_request` with an explanatory `msg` and
no dedicated `code`; match on the status.

The same three checks apply to all three incremental
[`/app/acl/*`](#incremental-acl-editing-appacl) writers —
`/app/acl/set`, `/app/acl/revoke` and `/app/acl/bulk-import` — with
exactly the same behaviour as on this endpoint.

**`/app/member/set-direct-grants` does not run them.** It reaches the
same ACL arrays through a different path with no lock-out guard of its
own, so it is gated by the [bucket ladder](#post-appacl-set) alone —
touching `managers` demands Owner, and Owner is the one caller all three
checks exempt anyway. The practical consequence is narrow but real: the
ladder, not a self-lockout guard, is what protects those arrays on that
endpoint.

**Caps:** 5000 entries per array → `acl_array_too_large`.

**Role tids are bracket-wrapped.** A bare `r-…` is normalised to
`[r-…]` on the way in — the bracket form is what the evaluator matches.
This is the one place the legacy underscore form bites: an `r_…` string
is *not* recognised as a role tid, so it lands as an inert literal that
grants nothing.

**Response:** `{result, data:{tid, managers, designers, editors, readers,
deletable, noaccess, updated_at}, timestamp}`.

**Side effects:** the change takes effect immediately; an `app.acl_set`
audit event captures the full after-state.

### POST /app/transfer-ownership

**Auth:** Owner only.

**Body:**
```json
{ "app_tid": "...", "new_owner_tid": "u-xxx",
  "keep_old_as_manager": false, "reason": "..." }
```

**Files an offer — nothing changes yet.** The app changes hands only when
the person named accepts it (`/app/transfer-ownership/accept`), within
**7 days**; the owner can withdraw it before then. Until then the owner
keeps every right and the recipient gains none.

**Response:** `{"result": true, "data": {"offer_tid", "app_tid",
"status": "pending", "from", "to", "to_username", "kept_old_as_manager",
"expires_at"}}`. New owner unknown or banned → HTTP 200 `result: false`,
`"New owner not found or banned"`. Naming yourself → `result: true`,
`"Already the owner — no-op"`. An offer already waiting for this app →
**409** `code: "offer_pending"`, `data: {to, to_username, expires_at}`
(withdraw it first; one open offer per app). A soft-deleted app → **409**
`app_deleted`. `reason` over 500 characters → `reason_too_long` (the
recipient reads it). An open offer made by a previous owner of the app is
voided when the current owner makes theirs. Audit:
`app.transfer-ownership.offer`.

### POST /app/transfer-ownership/pending

**Auth:** Owner only. **Body:** `{ "app_tid": "..." }`

The app's latest offer, or `data: null` if there has never been one:
`{offer_tid, status, to, to_username, keep_old_as_manager, reason,
created_at, expires_at, decided_at}`. `status` is one of `pending`,
`accepted`, `declined`, `cancelled`, `expired`, `void` — judged against
the clock, so a pending offer past `expires_at` reads `expired`.

### POST /app/transfer-ownership/cancel

**Auth:** Owner only. **Body:** `{ "app_tid": "..." }`

Withdraws the open offer. None open → **409** `code: "no_pending_offer"`.
Audit: `app.transfer-ownership.cancel`.

### POST /app/transfer-ownership/received

**Auth:** any signed-in user. **Body:** `{}`

Open offers made **to the caller**: `[{offer_tid, app_tid, app_name, from,
from_username, keep_old_as_manager, reason, created_at, expires_at}]`.
Offers past their 7 days, for a deleted app, or for an app no longer the
offerer's to give are left out. Studio shows these on the app list.

### POST /app/transfer-ownership/accept

**Auth:** the recipient named in the offer, signed in as a person — a service
token is refused. **Body:** `{ "offer_tid": "..." }`

The handover, in one transaction: the caller becomes the app's author, the
caller is added to `managers[]`, the old owner is removed from it unless
the offer said `keep_old_as_manager: true`, the licence slot
moves from old owner to new, an append-only ownership record is written
(initiator = the old owner), and the
audit event `app.transfer-ownership` names the offer.
`apps_created_total` does not move. An account whose email is on record
but unverified is refused with `code: "email_not_verified"` (as when
creating an app) and the offer stays open. Other refusals, all **409**:
`offer_not_open` — answered, withdrawn, expired, or not addressed to
you (the same answer in every case, so the endpoint does not confirm
which offers exist); `offer_void` — the app was deleted or changed hands
another way while the offer waited.

### POST /app/transfer-ownership/decline

**Auth:** the recipient named in the offer. **Body:** `{ "offer_tid": "..." }`

Nothing changes; the owner's `/pending` reads `declined`. Not open →
**409** `offer_not_open`. Audit: `app.transfer-ownership.decline`.

### POST /app/invite-user

**Auth: Manager on `app_tid` is the floor** — since the 2026-12-17 server build (R2: «Owner appoints Managers,
Managers hand out every other grant»). Every invite hands over a grant — a role membership, or, when the
`role_tids` list is empty *after* the app-membership filter below, a direct grant in the app's `readers` list —
so no invite is cheaper than Manager. Before that build the floor was Editor (Designer for the roleless
invite). The table below can only RAISE it.

An invite that names roles costs **what joining those roles hands over** —
the same price as granting it directly, so this door is never the cheaper
one:

| A named role is listed in… | The invite costs |
|---|---|
| nothing but its own membership, or the app's `editors`, `readers`, `designers` or `developers` | **Manager** |
| the app's `managers` | **Owner** |
| any resource's `managers`, `designers`, `authors`, `editors`, `readers` or `deletable` | **Manager** — what `/app/resource/update` costs |

The strictest row that applies wins. A role a resource names only in
`noaccess` does not count: joining it takes access away and hands nothing
over. Below the price the answer is `access_denied`, and nothing is
written — no role membership, no invite row.

**The roleless invite now grants something.** It used to attach no role,
write no grant, and still answer `result:true`: the person accepted the
invitation and then could not open the app. A roleless invite now adds
the invitee to the app's `readers` (idempotently), on **both** branches — the
existing-user branch and the new-user magic-link claim path — so the
invitation and the access arrive together.

**Body:**
```json
{
  "app_tid":     "a-xxx",                          required
  "email":       "parent@example.com",             required
  "role_tids":   ["r_parent_of_xxx"],              optional
  "redirect_to": "https://app.example.com/#/...",  optional, validated like /auth/email-link
  "note":        "Parent of student 23001..."      optional, free-text
}
```

**Branches by user existence:**

- **No user with matching email:** record the invite +
  mint a magic-link token + send email (same engine as
  `/auth/email-link`). Response:
  `{result:true, data: {tid:"iv-xxx", email_hash_b64:"...", status:"sent"}}`.
  When the user clicks the link, the `/auth/magic` claim handler:
  - creates the user (email verified, `_token` cookie set),
  - looks up all unclaimed invites for this email,
  - atomically adds the new user to each invite's `role_tids` members
    + marks the invite as claimed.
- **User exists (email match):** do NOT send email. Add the
  existing user_tid to the listed `role_tids` immediately (idempotent
  membership append). Response:
  `{result:true, data: {tid:"iv-xxx", user_tid:"u-yyy", status:"user_already_exists"}}`.

**Anti-enumeration / rate-limit:**
- Invalid email shape → opaque success `{status:"would_send"}` with no
  invite recorded.
- Cap 20 unclaimed invites per (`app_tid`, email, rolling 24h).
  Beyond → opaque success without effect.

**Side effects:**
- An audit event is recorded for the invite create.
- `role_tids` not belonging to the app are silently filtered out
  (defence against stale UI).

### POST /app/del

**Auth:** Owner only.

**Body:** `{ "tid": "a-xxx" }`.

**Behaviour:**
- First call → soft-delete. Response:
  `{ tid, soft_deleted:true, deleted_at, hard_delete_after }`
  (90-day window).
- Second call on already-soft-deleted app → hard delete + best-effort
  storage cleanup across both stages. Response:
  `{ tid, hard_deleted:true, files_removed, errors[] }`.

### POST /app/upgrade-license

**Auth:** Manager on the `app_tid`.

**Body:**
```json
{ "app_tid": "a-xxx",
  "target": "app" | "user",
  "requested_tier": "free|pro|enterprise|...",
  "reason": "string" }
```

Creates a pending license request. Duplicate pending requests
for the same `(app, target, target_tid)` are rejected.

### POST /app/upgrade-license/list

**Auth:** Reader on `app_tid`. Returns the app's last 100 license
requests with status + decision metadata.

### POST /app/upgrade-license/cancel

**Auth:** Manager on `app_tid`. Body: `{app_tid, tid}`. Cancels **any**
pending request on that app — not just one the caller filed. Unknown or
already-decided requests answer `{result:false, msg}` (no `code`).

---

## Members & app ACL admin

Two families sit on top of the *same* data as `/app/acl-set` — the
app's ACL arrays plus role membership. Nothing here is a second
permission model; they are ergonomics for building an admin screen.

### The member view

A **member** of an app is anyone who appears in one of the app's role
member lists, in one of its ACL arrays, or is its author. Group
membership is deliberately **not** expanded into this view.

| Endpoint | Auth | Body | Returns |
|---|---|---|---|
| `POST /app/member/list` | Designer | `{app_tid, search?, role_filter?, limit?, offset?}` | `{data:[…], total, limit, offset, next_offset}` |
| `POST /app/member/get` | Designer | `{app_tid, user_tid}` | one member card; `not_found` if the user has no roles, no direct grant and isn't the author |
| `POST /app/member/search` | Designer | `{app_tid, query, limit?}` | `[{user_tid, username, display_name}]` — find a person who is **not yet** a member, so you can add them |
| `POST /app/member/set-roles` | **Manager** | `{app_tid, user_tid, role_tids[]}` | `{roles, added, removed}` |
| `POST /app/member/set-direct-grants` | see below | `{app_tid, user_tid, grants:{<array>:bool}}` | `{applied:{…}}` |
| `POST /app/member/remove` | Designer | `{app_tid, user_tid}` | strips the user from every role **and** every ACL array of the app |

A member card is `{user_tid, username, display_name, phone, email,
created_at, roles:[{tid,name}], direct_grants:[<array names>],
is_author}`. `list` caps at 200 rows (default 50). Dangling ACL entries
(a tid with no surviving user) come back as a `stale: true` stub with
null PII.

- `set-roles` edits **role membership** — it is
  Manager-gated because a role tid can itself sit in `managers[]`, so a
  Designer granting themselves such a role would be privilege
  escalation.
- `set-direct-grants` edits the app's ACL arrays directly, and its
  required level scales with what you touch by the [same
  ladder](#post-appacl-set): `managers` → **Owner**; `designers` /
  `developers` → **Manager**; anything else → **Designer**.
  Omitted array names are left unchanged. Unknown array name →
  `validation_invalid`. Two more refusals, both recent and both worth
  handling: an empty `user_tid` → `validation_invalid`, and a **grant**
  naming a user who does not exist → `user_not_found`. Existence is
  checked on grants only — a *revoke* deliberately skips it, so a deleted
  account's leftover access can still be stripped. Before those checks
  existed, such a call answered `result:true` and spliced a blank or dead
  entry into a live ACL array.
- `search` is the one person-lookup an ordinary app owner can reach.
  `query` must be ≥ 2 characters after trimming, else `query_too_short`;
  `limit` defaults to 10 and clamps to 25. It matches on **username
  only** (case-insensitively, with `%` and `_` treated as literals) and
  excludes banned accounts. This endpoint is how an admin screen finds
  somebody to invite.
- `remove` refuses only on the app's **author** (HTTP **409**, `code:
  "owner_protected"`) — transfer ownership first.

> **`remove` is Designer-gated and strips everything, including
> `managers`.** One call clears the user from every ACL
> array of the app — `managers, designers, developers, editors, readers,
> deletable, noaccess` — and clears every role they hold in the
> app. There is no lockout guard here beyond the author check, so:
> - a **Designer can demote any Manager** who is not the app's author;
> - the same call **lifts that person's `noaccess` veto**, because
>   `noaccess` is cleared along with the grants.
>
> If you deliberately vetoed someone by putting them in `noaccess`,
> "removing" them undoes the veto rather than reinforcing it. Only the
> author is unremovable, and only the author can put a Manager back.

### Incremental ACL editing (`/app/acl/*`)

`/app/acl-set` writes any of the six buckets in one call (each bucket it
carries is replaced whole; omitted buckets are preserved). These are the
surgical equivalents over the same buckets, all with **Manager as the
floor and the [same bucket ladder](#post-appacl-set) on top** — touch
`managers` and the call needs **Owner** — all subject to the same
5000-entries-per-array cap (`acl_array_too_large`) and the same
[three-check lock-out guard](#post-appacl-set) — a non-owner Manager may
not remove themselves from `managers`, add themselves to `noaccess`, or
remove the app's author from `managers`. All three share one
implementation with `/app/acl-set`, so the three endpoints below cannot
drift from it.

> **The one trap worth knowing before you port a screen.**
> `/app/acl-set` prices the **change**; `/app/acl/bulk-import` prices
> **presence**. Bulk-import asks only whether a bucket key was *supplied*
> — so a "save all six arrays" dialog that posts `managers` every time,
> unchanged, is free on `/app/acl-set` and **demands Owner** on
> `/app/acl/bulk-import`. The same dialog, moved from one endpoint to the
> other, silently stops working for every Manager who is not the author.
> On bulk-import, omission is the only discount: send only the buckets
> you mean to change.

| Endpoint | Body | Effect |
|---|---|---|
| `POST /app/acl/list` | `{app_tid}` | read all six buckets — the read counterpart `/app/acl-set` never had |
| `POST /app/acl/set` | `{app_tid, bucket, members[]}` | replace **one** bucket |
| `POST /app/acl/revoke` | `{app_tid, bucket, member}` | remove one principal from one bucket, idempotent |
| `POST /app/acl/bulk-import` | `{app_tid, grants:{managers?,designers?,editors?,readers?,deletable?,noaccess?}}` | replace the buckets you supply, preserve the rest |

Buckets are `managers, designers, editors, readers, deletable,
noaccess`. Bare role tids are bracket-normalised on the way in, so
passing `r-…` matches a stored `[r-…]`.

> **A misspelled bucket name is caught on two of these three endpoints
> and silently dropped on the third.**
>
> `/app/acl/set` and `/app/acl/revoke` take the bucket as a *string* and
> validate it: an unknown name is refused `unknown_acl_bucket`.
>
> `/app/acl/bulk-import` takes a typed `grants` **object** whose six
> keys are fixed fields. An unrecognised key does not match any of them
> and is **discarded during parsing** — before the handler runs, without
> a warning. The call then succeeds for whatever it did recognise and
> answers `result: true`.
>
> So `{"grants": {"manager": [...]}}` — singular, a plausible typo for
> `managers` — applies **nothing**, reports success, and leaves the real
> `managers` bucket untouched. There is no code to match on and no
> field in the response that reveals it.
>
> Two defences, since the server offers none: send only keys you have
> spelled from the list above, and **verify with
> [`/app/acl/list`](#incremental-acl-editing-appacl)** after a
> bulk-import rather than trusting `result: true`. This is the one place
> in the ACL surface where a successful response does not mean your
> request was understood.

### POST /app/role/list-for-user

**Auth:** Reader on `app_tid` to prove app visibility, **plus Manager**
unless you are asking about yourself.

**Body:** `{app_tid, user_tid}` → `{data:{roles:[{tid,name,description}]}}`.

Resolves the **effective** role set exactly as the permission check
does, so it can never drift from what access decisions actually use. An unknown user returns an empty list rather than an
error (no existence leak).

---

## App config blob

A per-app JSON object the platform stores but never interprets — your
app's own namespace for settings.

### POST /app/config/get

**Auth:** Reader on `app_tid`. **Body:** `{app_tid, key?}`. Returns
`{data:{config: <whole blob, or just that key>}}`. Nothing is redacted:
anyone who can read the app can read every key. **Do not put secrets
here** — use an integration config
([`/app/integrations/config-set`](#post-appintegrationsconfig-set)),
whose config is encrypted at rest and Manager-gated.

### POST /app/config/patch

**Auth:** Manager on `app_tid`.

**Body:** `{app_tid, key?, value?, patch?}`. `patch` is merged first,
then `{key,value}` is applied on top. The merge is a **shallow,
top-level** merge — a patched key replaces its whole subtree.

Codes: `config_patch_empty` (neither form supplied, HTTP 400),
`config_too_large` (a single patch may not exceed 256 KB serialised,
HTTP 413).

**Key the platform reads — `device_drivers`** (since 2026-12-18; Studio › App config › *Device access*). The device
drivers this app's v2 pages may use: a list of distinct names from the shell's driver table (`camera.photo`,
`location`, …). Anything else — not a list, not a name, a name the platform does not have, a duplicate — is refused
with 400 `device_driver_invalid`, `field: "device_drivers"`, nothing saved. Absent = none: `/app/site/put` refuses a
v2 page or component that uses a driver (a `device` step, or a key of the page's `watch`) the app has not declared,
naming the driver and where it sits (`tree`, `watch.<name>`). A driver the platform does not have at all is refused
the same way whatever is declared. The phone reads the list (`/app/config/get {key: "device_drivers"}`) to tell people
what the app uses.

### POST /app/device/drivers

**Auth:** Reader on `app_tid`. **Body:** `{app_tid, lang?}` (`vi` · `en`, default `en`; another ⇒ 400 `unknown_field`).
**Answer:** `data: {drivers: [{name, live, label_key, label, args: [{key, type, required, default}]}], declared: [..]}` —
the shell core's own driver table (`live` = a `watch` stream, else a one-shot step), each with the reader label the
phone shows in that language, plus this app's `device_drivers`.
The phone shell does not call this endpoint. `GET /app/screen` carries `data.device_drivers` (names only; `[]` when
nothing is declared) to whoever may read the page, including a stranger opening a listed public app. The shell labels
those names from its own `device.<name>` strings for its «This app uses: …» sheet.

**Key the platform reads — `login_required`** (Studio › App config ›
*Sign-in before opening pages*). The JSON `true` — nothing else — makes a
browser that opens a page of this app without a session go first to
`<scheme>://<sso authority>/auth/sso?return_to=<that page>` (HTTP 303), and
come back signed in. Only page opens are redirected: GET/HEAD with `Accept`
naming `text/html`, on a path that is not a file other than `.html`.
Assets, `fetch()` calls, the API (`/app/…`), `/login`, `/reg`, `/reset`,
`/auth/…`, `/_sso/…`, `/f/…`, `/share/…`, `/invite/…`, `/platform/…` and
the authority host itself are never redirected. On a deployment without a
shared sign-in host the key does nothing. It does not replace the app's ACL: any
signed-in account gets through, and what it may read is still decided per
row. A public site of the same app is locked too — turn it on for a
workspace app.

**Signing out of a locked app signs out of the shared session.** On such a
page, a browser that has just used `POST /logout` carries a single-use
`tfl5_signed_out=1` cookie for one page load; that page is sent to
`<authority>/auth/sso/logout?return_to=<that page>` instead of `/auth/sso`,
and comes back signed out (sign-in page, not the page). Without that hop
the authority's still-live session would sign the visitor straight back in
— the app's own "log out, then reload" therefore needs no change.

---

## Resources (schema)

Resources define the schema of a doc class (`Post`, `Student`, …).

### POST /app/resource/list

**Auth:** Reader on `app_tid`.

**Body:** `{ "app_tid": "...", "include_deleted": false }`.

**Response data:** array of resource summaries (`tid, ma, name,
description, fields, status, sharing, author, deleted_at, created_at,
updated_at`). Capped at 500 rows.

### POST /app/resource/get

**Auth:** Reader on `app_tid`. Body: `{app_tid, tid}`. Returns the
resource row: `fields`, `hooks`, `status`, `sharing`, `audit_writes` for
any Reader; the **control-plane** fields — the per-resource ACL arrays
(`managers, editors, designers, readers, authors, noaccess, deletable`)
and the four `*_code` hook bodies — are returned only to the app's
owner/managers. A plain Reader sees them as empty/`null`, so a rostered
user cannot enumerate the roster or read your hook source.

### POST /app/resource/create

**Auth:** Manager on `app_tid`.

**Body:**
```json
{
  "app_tid":     "a-xxx",                  required
  "ma":          "student",                required, [A-Za-z0-9_.:-]+
  "name":        "Student",                required
  "description": "string",                 optional
  "fields":      [ { "field": "...",       optional, default []
                     "name":  "...",
                     "level": 0,
                     "validator": "..." } ],
  "hooks":       [ { "type": "...", ... } ], optional, default []
  "readers":     ["..."], "editors": ["..."],   optional per-resource ACL
  "deletable":   ["..."], "noaccess": ["..."],
  "row_acl_default": { ... },               optional — see row_acl_default below
  "audit_writes": false,                    optional
  "status": 1, "sharing": true,             optional (since 2026-12-17) — as on /app/resource/update
  "before_create_code": "...", "after_create_code": "...",      optional (since 2026-12-17)
  "before_update_code": "...", "after_update_code": "...",      — the JS hooks, as on update
  "before_del_code": "..."
}
```

**Response:** `{data:{tid, ma, name}}`.

**Unknown keys are refused (since 2026-12-17)** with 400 `resource_update_unknown_field` (`field` names it) and
**no resource is created**. Before that build `status`, `sharing` and the five `*_code` hooks were not taken here and
were dropped silently (`result:true`, no guard) — they are now set at creation. `author`, `created_at`, `updated_at`,
`deleted_at` (what a cloned `/app/resource/get` carries) are tolerated and ignored.

**Notes:**
- `(app_tid, ma)` is unique among active resources; duplicates are a soft
  `result:false` with a message.
- `fields[*].level` >= 1 = encrypted at rest, and such a
  field can never be filtered on. It also puts the whole read path on an
  all-or-nothing footing — see [the decryption warning](#one-unopenable-cell-fails-the-whole-read)
  below before declaring a field encrypted.
- Creating a resource is all-or-nothing: if it cannot be fully set up, no
  partial resource is left behind.
- Hook shape is validated — bad shape fails with `hook_invalid_shape`.

### Field validators

`fields[*].validator` is a comma-separated token string, evaluated on
every doc write. Whitespace is tolerated; **unknown tokens are ignored**
(forward compatibility), so test a validator before relying on it.

| Token | Meaning |
|---|---|
| `required` | value must be present |
| `minlen:N` / `maxlen:N` | string length bounds |
| `min:N` / `max:N` | numeric bounds |
| `number` | value must be numeric |
| `email` | plausible email address |
| `date` | ISO `YYYY-MM-DD` · `datetime` — RFC 3339 |
| `choice:a\|b\|c` | value must equal one option |
| `multichoice:a\|b\|c` | array; every element must be an option |
| `link:<resource_ma>` | value is the tid of a doc in another resource |
| `multilink:<resource_ma>` | array of such tids |
| `rollup:<src_ma>:<link_field>:<agg>[:<value_field>]` | computed, read-only |

Options are `|`-separated so `,` stays the token separator; options
containing `|` or `,` are not supported — use a hook.

**Links are enforced, not decorative.** On every write the server
resolves each `link`/`multilink` value and rejects references to a
missing or deleted target: `link_resource_not_found` (the target
`resource_ma` doesn't exist) / `link_target_not_found` (the referenced
doc doesn't). Deleting a resource that another resource links to is
refused with `resource_referenced_by_link`.

**Rollups** are inverse-link aggregates (`count | sum | avg | min | max`)
computed at read time — e.g. `rollup:line_item:order:sum:amount` on an
`Order` field sums `amount` over the line items linking back to it.
`value_field` is required for every aggregate except `count`. Rollup
keys are stripped from write payloads; the value is always derived. A
rollup aggregates only the source rows the caller could list themselves
(the source resource's ACL, then the caller's scope on it); a source the
caller cannot read gives the empty aggregate. It also counts the source
rows the caller's scope rates aggregate-only, and so follows the app's
small-group threshold as [`/app/doc/aggregate`](#post-appdocaggregate)
does: with `field_map.<source>.min_group: N` declared, a parent whose
counted children include an aggregate-only row and number fewer than N
gets `{"suppressed": true, "min": N}` in place of the value — for every
rollup over that source, `sum` and `max` included.

**Derived fields** are computed by the server ONCE, when the row is
created, and stored as decimal text — money that must not move when a price
changes later. Declared beside `level` / `validator`:

```json
{"field": "prev_reading", "derive": {"lookup": {"resource": "meter_reading",
   "filter": {"site": {"$field": "site"}}, "sort": [{"key": "read_on", "dir": "desc"}],
   "pick": "reading", "when_empty": "input"}}}
{"field": "total", "derive": {"formula": "round((reading - prev_reading) * unit_price)", "guard": "reading - prev_reading"}}
```

- `lookup` — `pick` of the first row of `resource` whose fields equal `filter`
  (a constant, or `{"$field": f}` = field `f` of the row being written), in
  `sort` order then newest first. When NO row matches: `default` (a number)
  if declared, or with `"when_empty": "input"` the number the CLIENT sent for
  this field — a first meter reading has no earlier row and must be entered,
  not assumed 0. Only in that case is a client value read: missing / blank ⇒
  `derive_input_required`, not a decimal number ⇒ `derive_input_invalid`
  (both name `field`, so a form puts the sentence under that input). The two
  keys never go together; neither declared ⇒ `derive_refused`.
  An optional numeric `gt` requires the picked value to be greater than it;
  a value that is not ⇒ `derive_refused`. The lookup reads with the platform's rights:
  the writer needs only READ on `resource` (its resource ACL); row ACL and scope
  are not applied; `pick` and every filter / sort key must be level-0 fields,
  and only `pick` is read.
- `formula` — `+ − × ÷`, parentheses, `round()` (half up) over the row's
  fields, exact decimals (no floating point). `guard` must come out > 0.
- Values the client sends for a derived field are dropped. Any doubt refuses
  the write with `derive_refused` (source unreadable, a value that is not a
  number, guard ≤ 0, …).
- After create the value never changes: `/app/doc/update` and a create-many
  `update` may not change a derived field nor any field one is computed from
  (`derive_locked`; omitted ⇒ kept as stored). Correct a wrong row with a new
  row. A `before_create` hook may not change them either
  (`derive_changed_by_hook`).
- Only `/app/doc/create` and `/app/doc/create-many` compute them;
  `/app/doc/create-batch`, `/app/doc/import`, `/app/doc/upsert`, ingest
  sources, WASM operator writes and a `set_fields` hook on those fields refuse
  such a resource (`derive_path_unsupported`). A create-many call whose create
  looks up a resource another item of the same call writes is refused
  (`derive_batch_conflict`).

**Write checks** refuse a write that breaks a rule, on EVERY write
path — `/app/doc/create`, `/app/doc/update`, `/app/doc/create-many` (create
and update), `/app/doc/create-batch`, `/app/doc/import`, `/app/doc/upsert`,
ingest sources and WASM operator writes. They compute and store nothing, so a
resource declaring them keeps every path. Declared on the field the refusal
is about:

```json
{"field": "photo", "checks": [{
   "when": ["source == \"manual\"", "required > 0"],
   "check": "photo != \"\"",
   "msg": "A photo of the signed agreement is required",
   "lookups": {"required": {"resource": "settings",
      "filter": {"key": "orders/require_photo"}, "pick": "value", "default": 1}}}]}
```

- `check` — the condition the row must meet; `when` — one condition or a list
  of up to 5 that must ALL hold for the check to apply (omitted ⇒ always).
  Conditions: `name == "text"` / `name != "text"` (an absent field is `""`), or
  exact numeric comparisons `== != > >= < <=` over `+ − × ÷` (a text `"1"` is
  the number 1). Failing ⇒ `write_check` with `field` = the declaring field and
  `msg` = the declared sentence, so a form writes it under that input.
- `lookups` — names a condition may read: `{resource, filter, sort?, pick,
  default?}`, read exactly as a derive `lookup` (READ on `resource` needed;
  `pick` / filter / sort keys level 0). A lookup runs only when a condition
  reading it is reached — a row the first `when` excuses reads nothing. No
  row ⇒ `default`; no `default` ⇒ refused. A lookup name may not be a field.
- Any doubt refuses with `write_check_refused` (+ `field`): a value that is
  not a number where one is compared, a matched row whose `pick` is empty, a
  writer who may not read the lookup's resource, an ingest source reaching a
  lookup (no person to read it as).
- Every row field a check reads, and its own, must be level 0. A create-many
  `update` is judged on the stored row with the patch over it, and only by the
  checks that read a key it carries; `/app/doc/update` and `upsert` store the
  row whole and are judged whole. A `set_fields` hook's stamp is not judged.
- A declaration that does not parse, or reads a name that is neither a field
  nor one of its lookups (a typo would leave the check silently dead), is
  refused when the resource is saved (`write_check_refused`). In a best-effort
  create-batch / import each refused row is a `failures[]` entry carrying
  `field`.

A validator failure is `code: "field_validation_failed"`.

### Hooks

The resource's `hooks` field is an array of declarative rules. Each entry needs an
`id`, a non-empty `on` array of lifecycle events, and a `type` — one of:

| `type` | Does |
|---|---|
| `require_fields` | rejects the write when a listed field is absent (`hook_validation_failed`; optional custom `msg`) |
| `set_fields` | derives/copies fields on write |
| `webhook` | POSTs to `params.url` in the background — the URL is validated at registration time and non-`http(s)`, loopback, private-range and cloud-metadata targets are refused. Up to 5 attempts over about 75 minutes (retries after 30 s, 2 min, 10 min, 1 h). Each write queues its own delivery: every update of a doc sends an `after_update` webhook. Two writes to the same doc in the same millisecond share one delivery |
| `wasm` | invokes one of your [WASM operators](#wasm-operators--tenant-server-side-code); requires `params.op_id` |

Bad shape → `hook_invalid_shape`.

### JS code hooks

Beyond the declarative rules, a resource carries five nullable code
fields — `before_create_code`, `after_create_code`, `before_update_code`,
`after_update_code`, `before_del_code` — holding **JavaScript** that runs
in a sandbox on the server at the doc lifecycle. They are set through
`/app/resource/update` (and readable only by owner/managers).

**Every write path runs them** (since 2026-12-15): the `/app/doc/*`
routes, a [WASM operator](#wasm-operators--tenant-server-side-code)'s
`host_mutate`, and the signed `/ingest`. Before that date the operator and
ingest paths ran no hook, so a rule written as a hook held over HTTP only.
`ctx.via` says which path is asking, for a rule that should not hold on one
of them. An operator that runs **as** a hook writes without running hooks
again (that would recurse).

The code sees one global, `ctx`:

```js
ctx = {
  event: "before_create",     // which hook is firing
  data:  { ... },             // the incoming payload — mutable in before_create / before_update
  doc:   { tid, resource_tid, author, data } | null,
                              // before_update / before_del: the row as stored now;
                              // after_*: the row as written; before_create: null
  old_doc: { tid, resource_tid, author, data } | null,
                              // after_update: the row before this write; else null
  user: { tid, username, roles: ["r-…"], groups: ["G_author", "g-…"] },
                              // the writer's role and group tids in THIS app — the caller,
                              // the user an operator acts as, or a source's service principal
  resource: { tid, ma },
  app: { tid },
  now_ms: 1700000000000,      // the server's clock
  via: "http",                // "http" | "operator" | "ingest"
  reject: function (msg, code) { /* throws */ },
}
```

A `before_create` / `before_update` hook's mutations to `ctx.data` are
what gets written; calling `ctx.reject(...)` blocks the write
(`code: "hook_reject"`, with your own tag folded into the message).
`before_del_code` only decides: the row to be deleted is `ctx.doc`, and
`ctx.reject(...)` keeps it. `after_*` hooks are side-effect only — their
return value is ignored, and on an operator write they run once its
transaction has committed.

So "a grade is locked once its window closes; only the principal can
reopen it" is one rule on `before_update_code` (and the same check on
`before_del_code`):

```js
const principal = ctx.user.roles.includes("r-…");   // the principal's role tid
if (!principal && ctx.now_ms > (ctx.doc.data.open_until || 0))
  ctx.reject("This grade is locked", "locked");
if (!principal && "open_until" in ctx.data && ctx.data.open_until !== ctx.doc.data.open_until)
  ctx.reject("Only the principal can reopen a grade", "reopen");
```

`doc.data` / `old_doc.data` hold the row's plain (level-0) fields only —
fields stored encrypted (level 1+) are not in them. `user.roles` are the
role tids as `/app/role/*` returns them (`r-…`), not the bracketed
`[r-…]` form an ACL array uses. So "only the author may change `status`"
is `if (ctx.doc.author !== ctx.user.tid && "status" in ctx.data)
ctx.reject("author only", "not_author")`, and "leads only" is
`ctx.user.roles.includes("r-…")`.

**Sandbox:** ≤ 500 ms of the hook's OWN CPU time per invocation (platform default; see below), with a
2 000 ms wall backstop, and ≤ 16 MiB heap per
invocation; single-shot evaluation with no event loop, no `async`, no top-level
`await`; no `fetch`, no `require`, no `process`, no filesystem — only the
JS standard library. Anything needing network or heavier compute belongs
in a [WASM operator](#wasm-operators--tenant-server-side-code) or a
`webhook` hook.

**When a hook does not finish.** Three budgets bound one invocation; the defaults below are what a platform
operator can change in **Studio › Operator › Inventory › Hooks**:
- **CPU budget: 500 ms** (default, since **2026-12-27**; was 100 ms before). It counts only the CPU time your
  code actually uses — a moment where a busy server pauses the hook is not charged to it. The CPU budget may be
  set from 50 ms up to the wall backstop.
- **Wall backstop: 2 000 ms** (default), from the start of the eval. A host stall longer than this interrupts
  the hook even if the CPU budget is not exhausted.
- **Queue budget: 2 000 ms** (default): how long the hook may wait for a free server worker. Past it the hook
  never runs.
- **Since 2026-12-17**, the hook's run starts when your code starts — not while the server builds the sandbox
  or waits for a free worker. (From 17/12 to 27/12 the 100 ms budget was measured in wall-clock time over that
  own run; before 17/12 it included setup and queue.)
- `hook_timeout` (400) — the hook's CPU budget or the wall backstop interrupted it (since 2026-12-27 the default
  CPU budget is 500 ms and counts only the hook's own CPU time). A cheap hook can still be interrupted when the
  server host is busy: retrying once after 300–900 ms is reasonable, and if it keeps happening, make the hook
  cheaper.
- `hook_busy` (400) — the server had no free worker within the queue budget (default 2 s), so the hook never
  ran. Retry (with a bound).
- After either one from a **before** hook, **nothing was written** — the hook runs before the write, so a retry
  cannot double a row. An **after** hook's failure never fails the call (the write is already committed).

### `row_acl_default` — the ACL every NEW row of a resource gets (since 2026-12-17)

Accepted by `/app/resource/create` and `/app/resource/update` (Manager, like the rest of those calls); returned by
`/app/resource/get` as `data.row_acl_default` to the app owner/Managers only (others see empty arrays).

```json
"row_acl_default": {
  "editors":   ["$author", "u-…", "[r-…]"],   optional — omitted = keep (update) / empty (create); [] = clear
  "readers":   ["$author", "[r-qtv]"],
  "deletable": ["$author"],
  "noaccess":  []
}
```

- It is **not a gate**. The resource's own `editors` / `readers` / `deletable` / `noaccess` remain its L2 gate
  ([acl-model §6](acl-model.md)); these four are what the server WRITES into a new row's own arrays (L3).
- Applied on every create path: `/app/doc/create`, `/app/doc/create-batch` (and `/app/doc/import`),
  `/app/doc/create-many`, the create branch of `/app/doc/upsert`, a WASM operator's `host_mutate` create, and
  `POST /ingest/:source_tid`.
- Per array: what the caller SENT wins — only the app owner or a Manager may send one (anyone else gets
  `acl_at_create_manager_only`, [acl-model §1](acl-model.md)); an omitted array takes the default.
- `$author` is replaced by the creating user's tid when the row is written. On `/ingest` there is no person, so the
  token is dropped. Any other `$…` token is refused: 400 `row_acl_default_invalid`, `field` names the array.
- Existing rows are not touched — set those with `/app/doc/acl-set`.

Typical use — a table every staff member writes but where each sees only their own rows (contacts):
`editors` of the resource = the staff (so they may create); `row_acl_default` = `{readers: ["$author", <admins>],
editors: ["$author", <admins>], deletable: ["$author", <admins>]}`.

### POST /app/resource/update

**Auth:** Manager on `app_tid`.

**Body:** all fields optional except `app_tid` + `tid`. Omitted =
preserve.
```json
{
  "app_tid", "tid",
  "name?", "description?", "fields?", "status?", "sharing?", "hooks?",
  "before_create_code?", "after_create_code?",
  "before_update_code?", "after_update_code?",
  "before_del_code?",
  "readers?":   ["..."],
  "editors?":   ["..."],
  "noaccess?":  ["..."],
  "deletable?": ["..."],
  "row_acl_default?": { "editors?": [], "readers?": [], "deletable?": [], "noaccess?": [] },
  "audit_writes?": true
}
```

**Unknown keys are refused (since 2026-12-17).** Any other key ⇒ 400 `resource_update_unknown_field`, `field` names
it, and **nothing** of the call is written. Before that build such keys were dropped and the call still answered
`result:true` — a typo (`readres`) or a field this call does not set (`managers`, `designers`, `authors`) saved
nothing, silently. Tolerated so that sending back what `/app/resource/get` returned keeps working: `author`,
`created_at`, `updated_at`, `deleted_at`, and `ma` when it equals the resource's own (a different `ma` ⇒ 400
`resource_update_field_refused` — `ma` cannot be renamed here).

**Per-resource ACL:** `readers / editors / noaccess /
deletable` set the resource's own ACL arrays (the same seven arrays
`/app/resource/get` returns). `/app/resource/update` is the endpoint
that WRITES them — there is no separate resource-ACL route. Omitted =
preserve; an empty array clears the bucket. Role tids
are bracket-wrapped (`[r-…]`) when stored.

These arrays gate **almost** every `/app/doc/*` op on that resource —
`list`, `get`, `create`, `update`, `del`, `upsert`, `create-batch`,
`create-many` and `import`. Denial is deliberately asymmetric: **`/app/doc/list` returns
an empty success page** (no existence leak), while the rest return
`access_denied`. Doc create/update/delete additionally require the
resource's `editors` / `deletable`.

> **`/app/doc/acl-set` is the exception: it does not consult the
> resource ACL at all.** Its gate is app-level Editor plus the doc's own
> ACL (app owner/Manager; the doc's author too until 2026-12-16) — the resource layer is not in
> the path.
>
> So a caller excluded by a resource's `noaccess`, or simply absent from
> a restrictive `editors`, is refused `update` and `del` on a document
> and can still rewrite that document's per-doc ACL — including adding
> themselves to its `editors`. Reaching it requires app-level Editor and
> either app owner/manager standing or authorship of the doc, so this is
> not an anonymous hole; but it does mean **the resource ACL is not a
> complete containment boundary for a doc's permissions.** If you are
> using resource-level `noaccess` to fence a group away from a class of
> records, that fence does not cover per-doc ACL edits.

`managers / designers / authors` are read back by
`/app/resource/get` (owner/manager only) but have **no API write path at
all** — neither create nor update accepts them.
See [acl-model.md](acl-model.md) for the layered model.

### POST /app/resource/del

**Auth:** Manager on `app_tid`. Body: `{app_tid, tid}`.

Soft-deletes the resource, then reclaims its stored docs. Refused with
`resource_referenced_by_link` while another live resource has a
`link`/`multilink` field pointing at this one. If the storage reclaim
fails the request still succeeds and the resource shows up under
`orphans` in `/app/resource/constraints`.

### POST /app/resource/constraints

**Auth:** Editor on `app_tid` (the response exposes roster sizes). Rate-limited per tenant — a burst answers **429**
`rate_limit_exceeded` with `Retry-After`.

**Body:** `{app_tid}`.

**Response `data`:**
- `resources[]` — per resource (max 500): `tid, ma, name, description,
  doc_count, share_count, hook_count, field_count, acl_user_count,
  acl_breakdown:{managers,designers,authors,editors,readers,deletable,noaccess},
  updated_at, sharing, status, flags[]`. `flags` ∈
  `empty` (no docs), `stale` (has docs, untouched for 30 days),
  `no_acl` (nobody rostered).
- `orphans[]` — soft-deleted resources whose rows were never reclaimed:
  `{tid, name, doc_count}`.

### POST /app/resource/orphan-drop

**Auth:** Manager on `app_tid`. **Body:** `{app_tid, tid}`.

Finishes the interrupted reclaim for **one already-soft-deleted**
resource. Idempotent. Refuses outright on a live resource
(`resource_not_deleted`). Returns `{data:{dropped_rows}}`.

---

## Docs (data rows)

### POST /app/doc/list

**Auth:** Reader on `app_tid`. Rows pass the resource ACL, each doc's own ACL (since the 2026-11-17
server — [acl-model §5](acl-model.md#5-per-row-acl--docs--files)) and scope, all inside the query, so
`total` and paging count only rows the caller may read.

**Body:**
```json
{
  "app_tid":         "a-xxx",   required
  "resource_tid":    "r-xxx",   one of resource_tid|resource_ma required
  "resource_ma":     "student",
  "include_deleted": false,     optional
  "author":          "u-xxx",   optional filter
  "where":           { "grade": "7A" },   optional, see Filter DSL below
  "limit":           100,       optional, clamp 1..=500, default 100
  "offset":          0,         optional, max 100000 — see paging
  "cursor":          "1735689600000|d-xxx"   optional keyset cursor
}
```
Also optional:
- `sort`: `[{key, dir: "asc"|"desc"}]`, at most 3, each key a level-0 field. Refused together with `cursor`; a sorted page has no `next_cursor`.
- `with_total: true`: the answer carries `total`, the rows matching the same predicates. Refused together with `cursor`.
- `search: {q, fields}`: rows where any of 1–5 level-0 `fields` contains `q`, case-insensitive.

**Unknown keys are refused (since 2026-12-18):** any other top-level key ⇒ 400 `unknown_field`, `field` names it,
no rows returned. Before, it was ignored: a misspelt `wher` or `deleted` answered with the UNFILTERED rows.

**Paging.** Two modes:

- **Offset** — simple, but bounded. An `offset` beyond 100 000 is
  **rejected** (`offset_too_deep`) rather than silently clamped, so you
  never receive the wrong page believing it is the one you asked for.
- **Keyset (preferred for deep paging)** — a successful page whose rows
  may be followed by more carries `next_cursor` at the top level. Pass it
  back as `cursor` for the next page. When `cursor` is set, `offset` is
  ignored. A malformed cursor is `cursor_invalid`, never a silent reset
  to page 1.

**Filter DSL:** `where` is a flat map of `key: value` AND'd
together. Allowed:

- **Key constraints:** must match `[a-z_][a-z0-9_]*`. Cap 10 keys per
  call. A key **not declared** in the schema is accepted and treated as
  level 0 — a typo returns zero rows rather than an error. Only keys
  explicitly declared at `level >= 1` are rejected.
- **Value types:** string / number / boolean → equality. Array →
  IN semantics.
- **Rejected with codes:** `cannot_filter_encrypted_field` (key declared
  level ≥ 1), `cannot_filter_nested` (object value), `where_invalid_key`
  (identifier-regex mismatch), `where_too_many_keys` (>10),
  `where_empty_array` (`[]`), `where_invalid_array_value` (non-scalar
  array element), `where_null_value` (`null`).
- **PII fields under [row-level scope](#row-level-scope):** a key the
  resource declares in `pii_fields` only matches rows the caller reads at
  **Full**. Rows the caller sees masked, or only counts, are left out of
  `data`, of `meta.pii_aggregate_dropped` and of `next_cursor` — a match
  on them looks exactly like no match. A caller with no Full binding at
  all is refused with `cannot_filter_pii_field`.
- Omitting `where` returns everything the caller may see.
- **Reserved for a later version** (not implemented): operator-aware
  values `{ "op": "gt", "value": 5 }` and logical groups
  `{ "$and": [...], "$or": [...] }`.

**Response:** `data` is an array of doc rows; encrypted (level ≥ 1)
fields are decrypted back into the unified `data` object of each row when
the caller may access the app key. `next_cursor` accompanies a page that
may have a successor. A `meta` block appears when [row-level
scope](#row-level-scope) is active. Resource-not-found
returns `{"result":false,"code":"resource_not_found"}`.

#### One unopenable cell fails the whole read

Decryption of a `level: 1|2` field has **no per-row and no per-field
fallback**. Any failure — a ciphertext the platform cannot open, a
malformed envelope, a value that no longer deserialises — becomes a
server fault for the whole request. So a single
bad cell aborts the **entire** response with HTTP **500**
`{"code":"internal"}`, taking with it every unrelated row on the same
page. On a 100-row page, ninety-nine readable rows are lost to the
hundredth.

This applies to `/app/doc/list` and `/app/doc/get` alike, and it is the
shape you should expect if the platform has a temporary key problem.

**Do not assume symmetry with account PII.** The `/user/profile` PII
path degrades *gracefully* — an unreadable field comes back `null` and
is named in [`unreadable[]`](#post-userprofile), and the rest of the
response is served. Doc-field encryption does the opposite: it fails
closed on the whole request. Two different subsystems, two different
answers to the same underlying condition.

Practical consequences:

- Treat `level >= 1` as a per-resource decision with a blast radius of
  the whole listing, not a per-field one.
- A 500 from `/app/doc/list` on a resource that has encrypted fields is
  more likely a key problem than a query problem; narrow it by paging
  with a smaller `limit` (or `cursor`) until you isolate the row.
- There is no request flag to skip, null out, or tolerate an unopenable
  cell.

### POST /app/doc/aggregate

**Auth:** Reader on `app_tid`.

Counts and sums over one resource — for stat cards and grouped charts.
They are computed over exactly the rows the caller's own `/app/doc/list`
admits (resource ACL at Reader, each doc's own ACL since the 2026-11-17 server, then
[row-level scope](#row-level-scope)),
plus the rows the caller's scope rates aggregate-only (`pii_level: "A"`),
which a list never shows: counting those is what that level is for.

**Body:**
```jsonc
{
  "app_tid":     "a-xxx",                       // required
  "resource_ma": "attendance",                  // or resource_tid
  "filter":      { "status": "present" },       // optional; list `where` syntax (alias `where`)
  "group_by":    "class_code",                  // optional; a level-0 field
  "metrics":     [ { "agg": "count" },          // 1..=5; count | sum | avg | min | max
                   { "agg": "sum", "field": "amount" } ],
  "limit":       50                             // optional max groups (default 50, cap 200)
}
```

**Response:** `{result: true, data: [{key, values}], groups, timestamp}`.
`values` follow `metrics` in order; `count` and `sum` are never null,
`avg`/`min`/`max` are null when no row holds a number. Without `group_by`
there is one entry, `key: null`. A value that is not a plain decimal is
skipped, not an error.

- A resource whose ACL excludes the caller answers exactly like an empty
  one — no error that says the rows exist.
- **Small groups are the app's call.** When the app declares
  `field_map.<resource>.min_group: N` (a whole number ≥ 2), a group that
  holds at least one aggregate-only row and fewer than N rows comes back
  as `{key, suppressed: true, min: N}` — no `values`, not even the sum —
  and the response carries no grand total. Undeclared ⇒ nothing is
  withheld. A caller who reads every row of the group (Full or Masked)
  sees the real numbers; a shell draws a withheld group as «< N».
- **With `min_group`, aggregate-only callers ask only declared
  questions.** One answer can hide a small group; two cannot — «count
  all» minus the groups of «count by status» gives the withheld number
  back. So once the app declares `min_group` on a resource, a caller who
  holds an aggregate-only binding there is answered only the questions the
  app lists in `field_map.<resource>.aggregates`, compared exactly:
  ```json
  "aggregates": [
    { "group_by": "status", "metrics": [ { "agg": "count" } ] },
    { "filter": { "status": "present" }, "metrics": [ { "agg": "count" } ] }
  ]
  ```
  Same `group_by`, same `filter` (values included), same metrics in the
  same order — anything else is `aggregate_not_declared`; `limit` is not
  part of the question. Nothing declared ⇒ such a caller is answered
  nothing. Which overlapping questions to publish is the app's choice: a
  list holding both a total and its groups has chosen to show that
  difference. Callers with no aggregate-only binding, and every caller on
  a resource without `min_group`, ask freely. The decision is made before
  any row is read, so a refusal says nothing about the data.

**Errors:** `aggregate_bad_metric` (no metric or more than 5, unknown
`agg`, `sum`/`avg`/`min`/`max` without `field`) ·
`aggregate_too_many_groups` (more groups than `limit` — refused, never
cut) · `where_invalid_key` · `cannot_filter_encrypted_field` (a level ≥ 1
field in `group_by`, a metric or the filter) · `cannot_filter_pii_field`
(a declared PII field there, and the caller has no Full binding) ·
`aggregate_not_declared` (an aggregate-only caller's question is not in
the app's `aggregates` list, see above) · `resource_not_found`
(`result: false`).

### POST /app/doc/create-batch

**Auth:** Editor on `app_tid`.

**Unknown keys are refused (since 2026-12-18):** any other top-level key ⇒ 400 `unknown_field`, `field` names it,
nothing written (before: ignored — `noacess` saved an unfenced row with `result:true`). Each `items[i]` takes only
`data` + the four ACL arrays; another key there is refused the same way.

**Body:**
```json
{
  "app_tid":      "a-xxx",                        required
  "resource_tid": "r-xxx",                        one of *_tid|*_ma required
  "resource_ma":  "attendance",
  "items": [                                       required, 1..=200
    {
      "data":      { ... },                       optional, defaults {}
      "editors":   ["..."], "readers": ["..."],
      "deletable": ["..."], "noaccess": ["..."]
    },
    ...
  ],
  "atomic": true                                   optional, default true
}
```

**Cap:** `items.length` must be 1..=200. `>200` → `batch_too_large`; an
empty array → `batch_empty`. Both are HTTP 400.

**Atomic mode (`atomic: true`, default):**
- All `before_create` hooks run per-item BEFORE the TX opens. If any
  item fails its hook, the entire batch aborts; nothing is inserted.
- A single transaction inserts all items.
- `after_create` hooks fire per-item POST-commit (best-effort).
- Response: `{result: true, data: {tids: [...], count: N}}`.

**Best-effort mode (`atomic: false`):**
- Each item runs its own micro-flow. Successes are kept; failures
  are collected.
- Response: `{result: true, data: {tids: [<successes>], count: <success_count>, failures: [{ "index": 2, "code": "...", "msg": "..." }, ...]}}`.
  The `failures` key is **omitted entirely** when nothing failed.

**Side effects:**
- One audit event per batch (NOT per-doc) with count + failure summary.
- Each row's `after_create` hooks run as usual.
- Field-level encryption applied per item (level 1/2).

### POST /app/doc/create-many

**Auth:** Editor on `app_tid`; per item the same gates as the single-row
call it stands for (resource ACL; for `update` also the row's ACL).

One submit writes rows of **several** resources — creates and patches —
**all or nothing** (one transaction; any refusal writes nothing and its
message starts with `items[i]: `).

**Body:**
```json
{
  "app_tid": "a-xxx",                                    required
  "items": [                                              required, 1..=50
    {"create": {"resource_ma": "anh",                     one of *_ma|*_tid
                "data": { ... },                          required (object)
                "scope_from": {"resource", "tid", "copy"?}}},   optional, as /app/doc/create
    {"update": {"resource_ma": "ky",                      one of *_ma|*_tid
                "tid": "d-xxx",                           required
                "data": {"buoc": "3"}}}                   required, ≥ 1 key
  ],
  "tz_offset_min": 420                                    needed by {"$now": "date"}
}
```

- **`update` is a PATCH**: the keys sent replace those keys, keys not sent
  are kept (unlike `/app/doc/update`, which replaces `data`). The row is
  locked while merging. A patch may not touch a sensitive (level 1/2)
  field (`patch_sensitive_field`) nor a scope column of the app's
  `field_map` (`patch_scope_column`). `tid` must be a row of the
  resource named (`many_update_wrong_resource`).
- **Server-filled values** — a top-level value of `data` that is exactly
  `{"$me": true}` (caller's user tid), `{"$me": {"resource", "field"}}`
  (the tid of the ONE row of that resource whose `field` is the caller,
  read with the caller's rights — 0 or ≥ 2 rows ⇒ `me_not_one`) or
  `{"$now": "date" | "datetime"}` (server clock; `date` = the day in
  Vietnam, UTC+07:00, whatever zone the sender is in — `tz_offset_min` is
  optional and only range-checked, −720..840 — `tz_offset_invalid`). Any other one-key `{"$…": …}` value is refused
  (`many_op_unknown`). This takes the fill away from the client; it is
  not a guarantee — enforce one with a `before_create` hook.
- Item keys are closed (`many_item_invalid`); no per-row ACL arrays.
- **Response:** `{result: true, data: {items: [{op, tid, resource_tid}, …]}}`
  in item order.
- **Side effects:** one `doc.create_many` audit event per call (success or
  failure); per-row write audit and `after_create` / `after_update`
  hooks after commit, best-effort, as the single-row calls.

### POST /app/doc/upsert

**Auth:** Editor on `app_tid`. On the update branch the matched row's own
ACL is consulted too, exactly as `/app/doc/update` does — see "per-row ACL"
below.

**Unknown keys are refused (since 2026-12-18):** any other top-level key ⇒ 400 `unknown_field`, `field` names it,
nothing written (before: ignored — `noacess` saved an unfenced row with `result:true`).

**Body:**
```json
{
  "app_tid":      "a-xxx",                              required
  "resource_tid": "r-xxx",                              one of *_tid|*_ma required
  "resource_ma":  "attendance",
  "match_on":     { "student_id": "s-001",
                    "date_iso":   "2026-06-01" },       required, 1..=5 keys
  "data":         { "status": "present", ... },         optional, see auto-merge
  "editors":      ["..."], "readers": ["..."],
  "deletable":    ["..."], "noaccess": ["..."]          create-branch only
}
```

**Semantics — INSERT-or-UPDATE in one transaction:**

The server looks up rows whose indexed (queryable) fields contain all the
`match_on` pairs (at most two are fetched) inside one transaction, then
branches:
- **0 matches → CREATE.** Generates `d-<uuid>`, applies caller-supplied
  ACL arrays, fires `before_create` + (post-commit) `after_create` hooks,
  audit event `doc.upsert.create`.
- **1 match → UPDATE.** Replaces the row's data **whole** with `data`
  (plus the merged `match_on` keys) — fields you leave out of `data` are
  not kept — and bumps `updated_at`. **ACL arrays are preserved** (caller's `editors`/
  `readers`/`deletable`/`noaccess` ignored on this branch — patch ACL
  separately via `/app/doc/acl-set`). Fires `before_update` +
  (post-commit) `after_update` hooks, audit event `doc.upsert.update`.
- **≥2 matches → abort with `match_on_ambiguous`.** Upsert requires a
  unique key; for non-unique flows use `/app/doc/list` + `/app/doc/update`.

**`match_on` constraints:**

- 1..=5 keys; same identifier regex as `/app/doc/list` (`[a-z_][a-z0-9_]*`).
- Values must be string / number / boolean (no arrays, no objects, no
  null). Encrypted fields (`level: 1` or `2`) rejected with
  `cannot_filter_encrypted_field`. Unknown keys default to `level: 0`.
- Keys are **auto-merged into `data`**. If `data` already has the key
  with a different value → `match_on_data_mismatch`.

**Per-row ACL:** the create branch has no row yet, so app-level Editor is
its gate. On the update branch the matched row's ACL applies: a caller in
its `noaccess`, or missing from an explicit `editors` list, gets
`access_denied` and the row is left untouched — the same answer
`/app/doc/update` gives. The app owner/Manager always pass; the row's author
does not (since 2026-12-16 — the author only records who created the row).

**Response:**
```json
{
  "result": true,
  "data": { "tid": "d-xxx", "created": true|false, "resource_tid": "r-xxx" },
  "timestamp": 1735689600000
}
```

**Error codes:** `match_on_required`, `match_on_too_many_keys`,
`match_on_invalid_key`, `match_on_invalid_value`,
`cannot_filter_encrypted_field`, `match_on_data_mismatch`,
`match_on_ambiguous`, `resource_not_found`.

### POST /app/doc/get

**Auth:** Reader on `app_tid` + the resource ACL + the doc's own ACL (since the 2026-11-17 server — see
[acl-model §5](acl-model.md#5-per-row-acl--docs--files)) + scope. Body: `{app_tid, tid}`. Returns
`{tid, resource_tid, data, author, editors, readers, deletable,
noaccess, deleted_at, created_at, updated_at}`. Missing → `not_found`; refused by the doc's ACL →
`access_denied`.

Encrypted (`level >= 1`) fields are decrypted into `data` on the way
out, on the same all-or-nothing footing as `/app/doc/list` — see
[One unopenable cell fails the whole read](#one-unopenable-cell-fails-the-whole-read).

**Break-glass header.** When the caller's [scope](#row-level-scope)
binding is aggregate-level, reading an individual row is refused with
`pii_aggregate_only` unless the request carries an `X-Audit-Reason`
header stating why — the reason is recorded.

### POST /app/doc/create

**Auth:** Editor on `app_tid` (app-level Editor; the new doc inherits
app-level ACL since it has no per-doc ACL yet — author becomes the
caller).

**Unknown keys are refused (since 2026-12-18):** any other top-level key ⇒ 400 `unknown_field`, `field` names it,
nothing written (before: ignored — `noacess` saved an unfenced row with `result:true`).

**Body:**
```json
{
  "app_tid":      "a-xxx",                   required
  "resource_tid": "r-xxx",                   one of *_tid|*_ma required
  "resource_ma":  "student",
  "data":         { ... },                   defaults {}
  "editors":      ["..."],                   optional, defaults []
  "readers":      ["..."],                   optional
  "deletable":    ["..."],                   optional
  "noaccess":     ["..."]                    optional
}
```

**Response (success):**
```json
{ "result": true,
  "data": { "tid": "d-...", "resource_tid": "r-..." },
  "timestamp": ... }
```

**Side effects:**
- `before_create` + `after_create` hooks fire (see hooks logic).
  `require_fields` hook failure → `hook_validation_failed`.
- Field-level encryption: keys declared `level >= 1` in the resource
  schema are stored encrypted, bound to the doc tid
  and the field name so a ciphertext cannot be replayed into another
  row or another field.
- Declared webhooks are queued for delivery.
- Derived fields (see «Derived fields») are computed before the hooks run.

### POST /app/doc/derive

Preview of the [derived fields](#field-validators) `/app/doc/create` would store for
this body — the same computation, nothing written, no hook run. A screen
calls it as the user types, so the figure shown is the figure stored.

**Auth:** as `/app/doc/create` — app Editor, the resource ACL at Editor, and
the caller's scope must allow writing the filled row. A
preview never shows a value the caller could not get by creating the row.

**Body:** `{app_tid, resource_tid | resource_ma, data, scope_from?}` (as create).

**Response:** `{"result": true, "data": {"prev_reading": "10", "total": "9304"}}` —
the derived fields only. A body the create would refuse is refused with the
same code (`derive_refused`, …); a resource that derives nothing ⇒
`derive_none`. `derive_input_required` + `field` = a `when_empty: "input"`
lookup found no row and the body carries no number for it — the cue for a
form to show that field as an input and preview again with it.

### POST /app/doc/update

**Auth:** Editor on app; the doc's own ACL also gates. Body shape: `{app_tid, tid, data?, editors?, readers?,
deletable?, noaccess?}`. The four ACL arrays are accepted only from the app
owner/Manager (the `/app/doc/acl-set` rule; the doc's author too, until 2026-12-16); any other
caller sending one gets `access_denied` and nothing — data included — is
written. Omitted `data` preserves the stored data. Fires
`before_update` + `after_update` hooks. Not-found → `{"msg":"Doc not
found or already deleted","code":"not_found"}`. Any other top-level key ⇒ 400 `unknown_field`
naming it, nothing written (since 2026-12-18; `expect_updated_at` is accepted, and `resource_ma` is tolerated —
scripts send it, the row already names its table).

### POST /app/doc/del

**Auth:** Editor on app + permission to delete the row (app
owner/manager, doc author, or a member of the row's `deletable` list).

**Body:** `{app_tid, tid}`. Soft delete; fires `before_del` +
`after_del` hooks. The resource's `before_del_code` (JS, since 2026-12-15)
runs at `before_del` and may refuse (`code: "hook_reject"`); the row stays.

### POST /app/doc/acl-set

**Auth:** the app's owner or a Manager — **not** the doc's author (2026-12-15), and no row access is asked, so an
owner/Manager locked out of a row can name themselves back in (2026-12-17).

**Body:** `{app_tid, tid, editors?, readers?, deletable?, noaccess?}`.
Omitted = preserve. Any other key ⇒ 400 `acl_set_unknown_field` naming it, nothing written (since 2026-12-17).

**Response `data`:** `{tid, acl_updated: true}` — and nothing else.
Unlike [`/app/file/acl-set`](#post-appfileacl-set), this endpoint does
**not** echo the resulting arrays, even though it applies the same
bracket normalisation on the way in. So a caller cannot see what was
actually stored from the reply.

If you need the post-write state — and you do, if you are rendering it —
follow with [`/app/doc/get`](#post-appdocget), which returns the doc's
`editors`/`readers`/`deletable`/`noaccess`. Do not assume the stored
arrays equal the ones you submitted: a bare `r-…` is stored as `[r-…]`.

### POST /app/doc/import-preview  *(multipart)*

**Auth:** Editor on `app_tid`. Read-only — nothing is written, no hooks
run.

**Multipart fields:** `app_tid` (text), `file` (binary — `.csv` or
`.xlsx`; the format is detected from the filename, falling back to
content sniffing). Max 20 MB.

Reads the first sheet, treats row 1 as headers, samples up to 200 rows,
and proposes a schema.

**Response `data`:**
- `fields[]` — `{field, name, validator}` in exactly the shape
  `/app/resource/create` accepts.
- `mapping` — `{"<header>": "<field key>"}`, to feed straight back into
  `/app/doc/import`.
- `sampled`, `total` — rows inspected vs rows in the file.

Inference is deliberately conservative: a validator (`number`, `date`,
`datetime`, `email`, or `choice:a|b|…` when a column has ≤ 8 distinct
values) is only proposed when **every** sampled non-empty value fits;
otherwise the column is free text.

### POST /app/doc/import  *(multipart)*

**Auth:** Editor on `app_tid` **and** Editor on the target resource's own
ACL.

**Multipart fields:** `app_tid` (text), one of `resource_tid` /
`resource_ma` (text), `file` (binary — `.csv` or `.xlsx`), `mapping`
(text, JSON object `{"<header>":"<field>"}`), `atomic` (text `"true"`;
anything else = best-effort, the default).

**Caps:** 20 MB per upload (`file_too_large`), 5 000 rows
(`import_too_large`).

**Semantics.** Rows are pushed through the same pipeline as
`/app/doc/create-batch` in chunks of 200 — same validation, hooks, link
integrity, scope and field encryption as a hand-written create. This
means `atomic: true` is **per chunk of 200**, not across the whole file:
a 5 000-row atomic import is 25 all-or-nothing transactions.

**Response `data`:** `{tids[], count, requested}`, plus `failures[]` when
any row was rejected. Each failure carries a 1-based `row` number that
counts the header row, so it lines up with what the user sees in their
spreadsheet.

**Codes:** `csv_invalid`, `xlsx_invalid`, `xlsx_empty`,
`mapping_invalid`, `file_too_large`, `import_too_large`,
`resource_not_found`, plus any per-row code the create pipeline raises.

### Row-level scope

On top of the per-doc/per-resource ACL arrays, `/app/doc/*` supports a
tenant-configured **row-level scope filter**: "the caller only sees
rows whose column X ∈ their allowed set". It is domain-neutral (a code
`S` can mean "company", "school", or anything) and configured purely
with data — no new schema, no new code. The app's scope config has two keys:

- **`field_map`** — per `resource_ma`, maps scope codes (`G/W/S/C/M/O/N`)
  to the doc column they filter on (plus `own_param` for own-records,
  `pii_fields` for masking, `min_group` for the small-group threshold
  of [`/app/doc/aggregate`](#post-appdocaggregate) and rollups, and
  `aggregates` for the questions aggregate-only callers may then ask).
- **`bindings`** — per `user_tid`, a list of
  `{ scope, params, role_code, pii_level? }` grants. Multi-role users
  get their bindings UNION'd (OR).

**Enforcement is gated by three layers, all must be true (default OFF):**

1. Scope enforcement must be active on your deployment; where it is not,
   scope is bypassed entirely.
2. Per-app opt-in — the app's `field_map` is non-empty.
3. Requested resource has an entry in `field_map` — otherwise
   default-deny (`scope_not_configured`, 400).

When active on `/app/doc/list`, the scope predicate is applied together with any client `where` filter
inside the query; a user with no matching
bindings gets zero rows. The response carries a
`meta.scope_filter_applied` object (and `meta.pii_aggregate_dropped`
when PII-masking drops rows). See [acl-model.md](acl-model.md) for how scope layers with the
ACL arrays.

A binding value matches a row's column **by text**: the string itself, or the text form of a number or boolean — a row
storing `class_code: 10` is in a binding on `"10"`, at that binding's
`pii_level`, on every door (list, get, writes). Null, arrays and objects
match nothing. A row the scope admits but no binding rates is left
out of `/app/doc/list`, never served at Full.

### POST /app/scope/get

**Auth:** Designer on `app_tid` (scope config is a Designer-level setting).

**Body:** `{app_tid}`.

**Response:**
```json
{
  "result": true,
  "app_tid": "a-xxx",
  "field_map":   { ... },   // the app's field_map verbatim
  "my_bindings": [ ... ],   // ONLY the caller's own bindings
  "timestamp": 0
}
```
Designer callers see the full `field_map` (configuration, no PII) but
only their OWN `bindings` entry, mirroring `/user.scope_bindings`.
Unset scope returns `{field_map: {}, my_bindings: []}`.

### POST /app/scope/set

**Auth:** Manager on `app_tid` — since the 2026-12-17 server build (R2), for both `field_map` and the
bindings. `field_map` decides which column fences a person's rows, so rewriting it re-draws every block; before
that build a Designer could set bindings.

**Body:** three optional patch modes, applied in order (`field_map`,
then `bindings` replace, then `bindings_patch`):
```json
{
  "app_tid":         "a-xxx",                 required
  "field_map?":      { "<resource_ma>": { ... } },  // object=replace, null=clear
  "bindings?":       { "<user_tid>": [ {scope,params,role_code,pii_level?} ] },
                                                     // object=replace ALL, null=clear
  "bindings_patch?": { "<user_tid>": [ ... ] }       // per-user: array=set, null=delete
}
```

**Unknown keys are refused (since 2026-12-17):** any other top-level key ⇒ 400 `unknown_field`, `field` names it,
nothing written (`binding` for `bindings` used to answer `result:true` and fence nobody).

**Validation:** `field_map` must be object or null
(`scope_field_map_invalid`); `bindings` must be object or null
(`scope_bindings_invalid`); `bindings_patch` must be an object whose
values are each an array or null
(`scope_bindings_patch_invalid` / `…_value`). `bindings_patch` lets an
idempotent sync update one user at a time without shipping the whole
map.

**Response:** `{result: true, data: {app_tid, bindings_count,
field_map_size}, timestamp}` — the post-write counts, so an idempotent
sync can sanity-check without a `/app/scope/get` round-trip.

**Propagation:** a scope change applies from the next request — there is
no delay to wait out after `/app/scope/set`.

---

## Publishing a frontend

Three mechanisms can put bytes behind your app's domain. They are not
alternatives you must choose between blindly — at serve time the platform
resolves a request in a **fixed precedence order**:

1. **Site snapshot** — if the app has a published snapshot
   (`/app/site/publish`), the request resolves through it.
2. **Bundle** — else, if a bundle version is activated
   (`/app/bundle/activate`), the request resolves inside that version.
3. **File tree** — else, the app's `release`-stage files
   (`/app/file/*` + `/app/release`).

An app that never touches the newer layers keeps serving from the file
tree exactly as before, so all three remain supported.

Which to use:

| You are… | Use |
|---|---|
| shipping a pre-built SPA / static site from CI | **Bundles** — one versioned zip, atomic activate, instant rollback |
| authoring pages in-product (Studio's code editor, JSON `page` documents) | **Site engine** — draft → preview → publish, per-file history |
| managing individual assets with per-file ACL, signed URLs, trash | **Files** |

Quota accounting and the trash belong to Files alone. **Per-file ACL is
not so simple**, and getting it wrong is a disclosure bug:

- **Bundles are public by contract.** Bundle entries carry no per-file
  ACL and none is consulted. A bundle *is* the front-end a tenant ships
  to its users, so a non-default ACL belongs on user-uploaded data, not
  on app code. Do not put anything private in a bundle.
- **Snapshots are not public.** A published snapshot enforces the file's
  ACL for the path being served, exactly as serving individual files
  does. It has to: a published snapshot takes priority over every other
  way of serving the app, so an ACL it skipped would be an ACL that
  publishing silently removed.
- **Files** enforce it as always.

**The snapshot check reads the ACL live, not a copy frozen at publish
time.** Two consequences worth relying on: revoking someone's access
takes effect with no republish (allow a short delay for the change to
propagate); and rolling back to an
older snapshot still honours **today's** ACL rather than the one that
was in force when that snapshot was made. A denial is served as a 404,
not a 403 — the same non-disclosure the rest of the platform uses.

One gap to know about: an entry still present in a snapshot whose
underlying file has since been deleted is treated as "no ACL, allow"
and is served. Deleting the file does not un-publish it: if the content
is sensitive, republish the snapshot without the entry, or give the
file a restrictive ACL instead of deleting it.

### Site engine (draft → publish)

Content-addressed. Writes land in a mutable **draft**; `publish` freezes
the draft into an immutable **snapshot** and flips the app's live
pointer in one atomic step. Every endpoint is **Manager** on `app_tid`.

| Endpoint | Body | Notes |
|---|---|---|
| `POST /app/site/put` | `{app_tid, path, kind?, content_text?, content_base64?, mime?}` | writes into the draft. `kind` is `file` (default use) or `page` (a JSON component tree). Exactly one of `content_text` / `content_base64`. Per-file cap **50 MiB (52,428,800 B) on the decoded bytes** — both input shapes go through the one gate; over it, `file_too_large` whose `msg` names the path *and* both sizes. Body layer above it: 74,099,372 B (base64 of a maximal file plus 4 MiB of envelope). Returns `{snapshot_id, blob_sha, size, deduped}` |
| `POST /app/site/delete` | `{app_tid, path}` | `{removed}` |
| `POST /app/site/list` | `{app_tid}` | `{entries}` — the draft |
| `POST /app/site/get` | `{app_tid, path}` | `{found, content_base64}` |
| `GET /app/site/preview` | query `?app_tid=…&path=…` (`path` defaults to `index.html`) | renders/serves the **draft**; `page` entries are rendered to HTML, files streamed with their stored type and `Cache-Control: no-store`. Not a JSON envelope |
| `POST /app/site/publish` | `{app_tid, note?}` | `{live_snapshot}`. An empty draft is refused ("nothing to publish") |
| `POST /app/site/rollback` | `{app_tid, snapshot_id}` | re-points live at an earlier snapshot — see below |
| `POST /app/site/history` | `{app_tid}` | `{snapshots}` |
| `POST /app/site/file-history` | `{app_tid, path}` | `{versions}` — every version of one path |
| `POST /app/site/blob` | `{app_tid, sha}` | `{found, content_base64}` — fetch by content hash |
| `POST /app/site/backfill` | `{app_tid}` | one-shot import of an existing file tree into a first snapshot — see below |

Blobs are content-addressed and reference-counted, so re-publishing an
unchanged file costs nothing (`deduped: true`).

**`rollback` cannot target the app's own draft.** The draft is the
working tree, not a published version; making it live would put
unreviewed content in front of visitors, and worse, every subsequent
save into the draft would change the live site the moment it was saved,
because the pointer and the working tree would be the same snapshot.
The attempt is refused **400** — a generic `bad_request`, with no
dedicated code, so match on the status and read `msg`, which names
`/app/site/publish` (turn the draft into a version) and
`/app/site/history` (pick an existing one) as the two ways forward. The
same invariant is enforced by the platform, so it cannot be reached by any
other route either.

**Rollback never clears the live pointer.** No route in the platform
sets `live_snapshot` back to null — publish, rollback and backfill all
re-point it at some snapshot. So rolling back cannot "switch the site
engine off" and fall through to the bundle or file tiers; once an app
has published a snapshot, the snapshot tier keeps winning. The
lower tiers cannot be brought back through this API.

**`backfill` is all-or-nothing, and it will tell you when it did
nothing.** Response:
`{result, imported, snapshot_id, reason, file_count, truncated, skipped}`
— `imported` is a boolean, and `reason` is one of:

| `reason` | Meaning |
|---|---|
| `already_on_engine` | the app already has a snapshot; nothing to import |
| `no_files` | the source tree was empty |
| `too_many_files` | the tree is larger than one import may copy |

The cap is 5000 files. **Over the
cap, nothing at all is written** — no blobs, no snapshot row, no pointer
flip — and `truncated` comes back true. A partial copy is deliberately
not offered, because a partial copy would have gone live as the whole
site.

`skipped[]` names paths whose bytes could not be read. They are **not in
the snapshot and will not be served**, so a backfill that reports
`imported: true` with a non-empty `skipped` is a site with holes in it —
check the array before you consider the migration done.

### Bundles (versioned static releases)

A bundle is one immutable version of your whole static asset tree.
Bundle bytes do **not** count against the tenant's storage quota, and
bundle entries carry no per-file ACL — they are public.

### POST /app/bundle/upload  *(multipart)*

**Auth:** Manager on `app_tid`.

**Multipart fields:** `app_tid`, `version` (required, unique per app,
alphanumeric plus `. _ -`, ≤ 64 chars), `notes` (optional), `file` (one
`.zip`).

**Caps:** zip ≤ 50 MiB (52,428,800 B); ≤ 500 entries; ≤ 100 MiB
(104,857,600 B) uncompressed; each individual entry also ≤ 50 MiB
(52,428,800 B); every entry must pass the extension allowlist. An
oversize zip is refused by the handler with `file_too_large`, and the
message names both numbers — the size you sent and the cap.

Above that handler sits a **body layer of 52 MiB (54,525,952 B)** — the
50 MiB file cap plus 2 MiB of multipart envelope. A request larger than
*that* never reaches the zip check at all: it answers
`upload_request_too_large`, a size refusal naming the body cap, **not** a
parse error. So `bundle_too_large` / `file_too_large` mean "the zip is
too big", while `upload_request_too_large` means "the HTTP request is
too big" — two different limits, two different codes.

**Response `data`:** `{tid, app_tid, version, sha256, file_count,
total_bytes, uploaded_at, original_filename}`.

**Codes:** `bundle_version_invalid`, `bundle_version_exists`,
`bundle_invalid_zip`, `bundle_too_many_entries`, `bundle_too_large`,
`bundle_decompress_failed`, `file_too_large`,
`upload_request_too_large`, `file_extension_not_allowed`.

Uploading does **not** publish — the version is stored inert.

### POST /app/bundle/activate

**Auth:** Manager. **Body:** `{app_tid, version}`. Atomically flips the
app to that version and remembers the previous one. Returns
`{app_tid, current_bundle_version, previous_bundle_version}`.
`bundle_version_not_found` if the version was never uploaded.

### POST /app/bundle/rollback

**Auth:** Manager. **Body:** `{app_tid}`. Swaps current ↔ previous in one
step. `bundle_no_previous` when there is nothing to go back to.

### POST /app/bundle/unpublish

**Auth:** Manager. **Body:** `{app_tid}`. Clears the active version —
takes the site offline. Idempotent. `app_not_found` if the app is gone.

### POST /app/bundle/delete

**Auth:** Manager. **Body:** `{app_tid, version}`. Permanently removes
one stored version and its bytes.

**Response `data`:** `{app_tid, version, files_removed, bytes_freed}`.
`bytes_freed` is the size recorded on the version row, not a fresh
measurement of what was deleted. Writes a `bundle.delete` audit row.

**Refusals** (all **400**):

| Code | When |
|---|---|
| `bundle_is_live` | the version is the app's current one — unpublish or activate another first |
| `bundle_is_rollback_target` | the version is the app's `previous_bundle_version`, i.e. what `/rollback` would go back to |
| `bundle_not_found` | no such version for this app |
| `app_not_found` | the app row is gone |

The two guards exist so a delete cannot take the site offline and cannot
quietly disarm rollback. Nothing is refused for being merely old.

**Storage is deleted first, the row second.** An interruption between
the two therefore leaves a row pointing at bytes that are gone rather
than orphaned bytes nothing references — retry the same call to finish.
Do not treat a repeated `bundle_not_found` after a failed delete as a
lost version.

### POST /app/bundle/list

**Auth:** **Reader** on `app_tid` (the only bundle endpoint below
Manager). **Body:** `{app_tid, limit?}` (default 20, clamp 1..=200).
Returns each version with `{tid, version, sha256, file_count,
total_bytes, uploaded_by, uploaded_at, notes, is_current, is_previous}`
plus the app's `current_bundle_version` / `previous_bundle_version`.

---

## Files (binary + static)

Files live in two stages — `release` (live) and `test` (staging).

### POST /app/file/upload  *(multipart)*

**Auth:** Editor on `app_tid`. **Overwriting** a path that already has a
file row also needs that row's own ACL to admit you at Editor level — the
[per-row decision order](acl-model.md#5-per-row-acl--docs--files): the row's
`noaccess` vetoes; the app owner and an app manager pass (the row's author
no longer does, since 2026-12-16);
a row with any explicit ACL lets only its `managers` and `editors` replace
it; a row with none inherits your app-level Editor. A refusal is
`access_denied`. In a batch, every path is checked before anything is
written, so one refused path refuses the whole request.

**Multipart fields:**
- `app_tid` — text, required.
- `stage` — text, optional (defaults to the **test** stage for writes).
- `path` — text, optional; defaults to the uploaded file's name. Sent
  BEFORE the corresponding `file` part.
- `file` — binary, repeatable for batched upload.
- `bundle` — text `"1"|"true"|"yes"`, optional: treat the single
  uploaded `.zip` as a tree to unpack server-side. Requires exactly one
  `file` part (`bundle_requires_single_zip`) and applies the same
  500-entry / 100 MiB-uncompressed (104,857,600 B) / 50 MiB-per-entry
  (52,428,800 B) caps as `/app/bundle/upload`. The entry cap and the
  running uncompressed total are separate checks: one 60 MiB entry is
  refused `file_too_large`, while many small entries summing past
  104,857,600 B are refused `bundle_too_large`.
- `bundle_prefix`, `scope_attrs` — optional.

**Limits:** 50 MiB (52,428,800 B) per file, request body up to 100 MiB
(104,857,600 B). Extension allowlist: HTML/CSS/JS/JSON, common images,
fonts, plain text, audio (`m4a mp3 aac wav ogg oga opus` — what a
`capture: "microphone"` screen field records; video containers such as
`mp4`/`webm`/`3gp` stay refused). Banned ext → `file_extension_not_allowed`. A single
oversize file → `file_too_large`.

The two numbers together decide what a *batch* may contain: **one 50 MiB
file per request fits**,
with room left for the multipart envelope; **two do not**; hundreds of
ordinary assets are unaffected. An over-cap batch is refused **by size**,
with `upload_request_too_large` naming the body cap — not as a parse
failure, and not as `file_too_large`, because no individual file broke
its own limit. Because each field is buffered whole, that refusal fires
while reading the part, before the per-file check runs.

> **Stage defaults are asymmetric, and the split is narrower than it
> looks.** Only the two byte-writing calls — `/app/file/upload` and
> `/app/file/save` — default to **`test`**, so one forgotten field can't
> overwrite the live site.
>
> **Every other call defaults to `release`, including the destructive
> ones.** `del`, `rename`, `acl-set` and `folder/create` mutate, but they
> take the read-side default: omit `stage` on a delete and you delete
> from the **live** site. Always pass `stage` explicitly on anything that
> changes state.
>
> Some deployments may default those four ops to `test` as well. Do not
> rely on either behaviour — pass `stage` yourself and your client behaves
> the same everywhere.

#### `warnings[]` — your write may not be what visitors see

Four routes — `/app/file/upload`, `/app/file/save`, `/app/file/del` and
`/app/file/rename` — can return an **additive top-level `warnings`
array** beside the usual payload:

```json
{ "result": true, "data": [ … ],
  "warnings": [ { "code": "file_write_shadowed_by_snapshot",
                  "msg": "…", "live_snapshot": "<snapshot id>" } ],
  "timestamp": 1700000000000 }
```

It appears when the write targeted `stage=release` **and** the app is
serving a published [site snapshot](#site-engine-draft--publish). The
write succeeded and the bytes are stored — but the snapshot tier
out-ranks the file tree in the [serve
order](#publishing-a-frontend), so **visitors will not see the change**
until the app publishes again or the snapshot is cleared. Silence here
is the dangerous case: without the warning, a successful-looking write
that changes nothing on the live site is indistinguishable from one that
works.

The key is **omitted entirely** when there is nothing to report — treat
its absence as "no warnings", not as an older server.

Some deployments turn the same condition into a hard failure, in which
case the write is refused **409** with that same `file_write_shadowed_by_snapshot` code
and `data: {live_snapshot}` instead of succeeding with a warning. So one
code covers both a warning and a refusal — branch on the status, not on
the code alone.

`/app/file/acl-set` and `/app/folder/create` do **not** carry
`warnings`.

**Quota:** release-stage uploads are charged against both the app's
storage cap and the owner's total-storage cap. Overshoot →
`quota_app_max_storage`. The test stage has its own per-app cap.

**Response data:** array of `{tid, path, stage, size, mime,
parent_tid, original}` per uploaded file.

**Side effects:** the first write to a fresh test stage clones the
release stage in first.

### POST /app/file/save

**Auth:** Editor on `app_tid` (JSON-body alternative to multipart).
Overwriting an existing path needs that file row's own ACL too — the same
check as [`/app/file/upload`](#post-appfileupload--multipart).

**Body:**
```json
{
  "app_tid":        "a-xxx",                 required
  "path":           "index.html",            required
  "content_base64": "...",                   required; standard or url-safe,
                                             padded or not, whitespace ok
  "mime":           "text/html",             optional override
  "stage":          "release" | "test",      optional, default "test"
  "scope_attrs":    { ... }                  optional
}
```

Same 50 MiB (52,428,800 B) per-file cap and extension gate as `/upload`,
checked on the **decoded** bytes. One file per call.

**Request body cap: 74,099,368 B (~70.7 MiB)** — not a round number
because it is derived rather than chosen: base64 costs 4/3, so a 50 MiB
file arrives as ~69.9 MB of text, plus 4 MiB of slack for the rest of the
JSON envelope. The old 20 MB figure was smaller than a maximal file's own
encoding, which meant the handler's 50 MiB check could never fire — every
large save died at the body layer instead, with the wrong code.

### POST /app/file/get

**Auth:** Reader on `app_tid` + per-row ACL. Request body up to 1 MB.

**Body:** `{app_tid, path, stage?}` (`stage` defaults to `release`).

**Response data:** `{tid, path, stage, size, mime, content_base64}`.

**The read cap is 10 MiB (10,485,760 B) — a different number from the
50 MiB you may write.** A file over it returns HTTP 200 with
`{"result":false, "code":"file_too_large",
"data":{path,size,mime,tid,max_bytes}}` — fetch those through
`/app/file/sign-url` or the public URL instead. So a perfectly legal
upload can be unreadable through this endpoint; `data.max_bytes` is the
authoritative read cap, and it is not the upload cap. A file the caller may
list but not read at full fidelity under PII scoping returns
`pii_aggregate_only`.

### POST /app/file/list

**Auth:** Reader on `app_tid`. Body: `{app_tid, stage?}`. Returns
files + folders for the given stage; per-row ACL filters out rows the
caller can't see (owner/manager bypass).

### POST /app/file/site-list

**Auth:** Reader on `app_tid`. Body: `{app_tid, stage?}` (default
`release`).

The files the app's **site** serves. An app published from Studio serves
its site from a snapshot, not from the stage store `/app/file/list`
reads — so on such an app that list can hold rows the site no longer
serves and miss the ones it does. This endpoint picks the snapshot the
site itself serves (`release` = live, `test` = draft, else live) and
lists its **file** entries (no-code pages are not files and are not
listed). Per-row ACL is the same as `/app/file/list`, read from the
file record at the same path (`release`, plus `test` on the test stage);
owner/manager bypass.

**Response `data`:**
- `{source: "snapshot", stage, files: [{path, size, mime}]}` — open a
  file with `/app/file/sign-url` (same `stage`) + `GET /_signed/<token>`.
- `{source: "none", stage}` — the app has no snapshot: its site is the
  stage store, use `/app/file/list`.

### POST /app/file/del

**Auth:** Editor on `app_tid` + per-row `deletable` (owner/manager
bypass) — or, since 2026-11-17, the file's own author (a row `noaccess` still refuses them).

**Body:** `{app_tid, path, recursive?: false, stage?}`. Folder delete
needs `recursive: true` when non-empty (else HTTP 200 +
`{"result":false,"code":"folder_not_empty","item_count":<n>}`). The
refusal now carries `item_count` as a top-level field **and** names the
same count in `msg`, so a confirmation dialog can say how much is about
to go without a second round-trip. The count excludes the folder's own
row — it is what `recursive: true` would delete. Soft-delete — the bytes
move to trash and still count against quota until purged.
Returns `{freed, is_dir, tid, trashed_at}`.

### POST /app/file/acl-set

**Auth:** Manager on `app_tid`.

**Body:**
```json
{ "app_tid", "path", "managers": [], "editors": [], "readers": [],
  "deletable": [], "noaccess": [], "stage": "release" }
```
Every array field defaults to `[]` (replace; omitted=clear). 404 if
no row. Any other key ⇒ 400 `acl_set_unknown_field` naming it, nothing written (since 2026-12-17) — before that a
typo (`noacess`) answered `result:true` and CLEARED `noaccess`, because the call replaces all five arrays.

**Response `data`:** `{path, managers, editors, readers, deletable,
noaccess}` — and those arrays are **what was stored, not what you
sent**. Normalisation happens on the way in: a bare `r-…` comes back
bracket-wrapped as `[r-…]`, and blank entries are gone. Echoing your
input back would assert it had been kept verbatim when it had not, so
the handler returns the stored truth instead. **Use the response to
refresh your local state**; re-rendering from the request will drift
from the server on the first role tid anyone types unbracketed.

Note the asymmetry with the per-doc equivalent below: this endpoint
echoes, `/app/doc/acl-set` does not.

### POST /app/file/rename

**Auth:** Editor + per-row `deletable` (rename treated as move).

**Body:** `{app_tid, path, new_path, stage?}`. File only (folders
rejected). Preserves `tid` + ACL. Destination extension must pass
allowlist. Conflict at destination → BadRequest.

### POST /app/file/trash-list

**Auth:** Editor on `app_tid`. Body: `{app_tid, stage?}`. Returns
trashed rows across both stages when
`stage` omitted.

### POST /app/file/restore

**Auth:** Editor on `app_tid` + same row-ACL guard as `/del`.

**Body:** `{app_tid, file_tid, new_path?}`. `new_path` only supported
for files. Conflict at target → BadRequest.

### POST /app/file/purge

**Auth:** Manager on `app_tid` (irreversible, regardless of who owned the
row). Body: `{app_tid, file_tid}`. Removes the row and the trashed bytes
— and is the **only** point at which the storage quota is credited back.
Returns `{tid, purged_size, is_dir}`.

### POST /app/file/orphans

The app's **data files no row points at** — what an administrator lists, sizes and clears with
`/app/file/del` (then trash-list / restore / purge).

**Auth:** Manager on `app_tid` (app owner included). **Body:** `{app_tid, older_than_ms?: 0, q?, limit?: 50 (1-500),
offset?: 0}` — `older_than_ms` keeps a form being filled right now off the list; `q` is a case-insensitive path
substring.

- **Which files:** not deleted, not a folder, under a **data prefix**: `tep-tfl5/` (where a screen's `file` input
  uploads) plus the app's own list in config key `file_data_prefixes` (set with `/app/config/patch`, e.g.
  `["photos/", "meter-readings/"]`). Each entry is a relative folder path ending in `/`; anything else refuses the call
  (`file_data_prefixes_invalid`), never silently skipped. Site files outside these folders are never listed.
- **Referenced** = the file's `tid` is a string value anywhere in the level-0 data of any row of any resource of the
  app, or a level-0 string **contains** its path (bare, after `/`, inside a URL) — soft-deleted rows included.
- **Returns** `{files: [{tid, path, stage, author, created_at, size, scope_attrs}], total, total_size, prefixes,
  certain, unmeasured_resources}`. A resource with a level-1+ field (encrypted, not scanned) is named
  in `unmeasured_resources` and `certain` is `false`: the list may include a file such a field still uses — say so
  before anyone deletes from it.
- **Not seen:** a file a row points at only by a naming CONVENTION (a path the app builds from the row's fields,
  e.g. `photos/<site_id>/<row tid>.jpg`, with neither the path nor the file `tid` stored in the row) is listed as an
  orphan. Store the file's `tid` (what the screen renderers do) or its path in the row before using this list to delete.

### POST /app/file/sign-url

**Auth:** Reader on `app_tid` + per-row ACL.

**Body:** `{app_tid, path, stage?, expires_in_sec?}` or
`{app_tid, tid, expires_in_sec?}` — exactly one of `path` /
`tid` (`sign_url_target` otherwise). `tid` = the file row's id, as a
screen `file` field stores it in a data row: the row gives path AND
stage (a `stage` beside `tid` is refused), and an unknown `tid` is
`not_found` (by `path`, a file on disk with no row is still signed).
TTL clamped server-side.

**Response data:** `{signed_url:"/_signed/<token>", expires_at,
cache_seconds, size?}` — `size` = the file row's byte count (absent only
for a path with no row), so a client can tell an EMPTY file from one that
fails to load without fetching it. The token is bound to the
app, path, stage, expiry and user.

### GET /_signed/:token

**Auth:** None — the URL **is** the grant. Serves the bytes with
`Cache-Control: public, max-age=<cache_seconds>`. Looks in the snapshot
the site serves for the token's stage first (a file published from
Studio), then in the stage store (uploads, `/app/file/save`) — the same
bytes the app's own site answers for that path. Errors: `410 gone`
(expired, `signed_url_expired`), `403` (`signed_url_invalid`), `404`
(`not_found`).

### POST /app/folder/create

**Auth:** Editor on `app_tid`. Body: `{app_tid, path, stage?}`.
Idempotent.

---

## Stages (test vs release)

### POST /app/test/status

**Auth:** Reader on `app_tid`. Body: `{app_tid}`.

**Response data:** `{used_storage, cap, last_activity_at, idle_for_ms,
auto_delete_at, swept_at, ttl_ms}` for the test stage.

### POST /app/test/wipe

**Auth:** Manager on `app_tid`. Body: `{app_tid}`. Destructive
immediate cleanup of every test-stage file and its stored bytes.

### POST /app/release

**Auth:** Manager on `app_tid`.

**Body:** `{app_tid, dry_run?: false}`.

**Behaviour — asynchronous.** Promoting test → release is queued as a
background job rather than run inside the request (the promotion can take several
seconds). A successful call returns
`{result:true, queued:true, job_id, status:"queued"}` — poll
`/app/release/status`. If a release job for the app is already pending or
running, you get that job's `job_id` back instead of a duplicate.

`dry_run: true` answers **synchronously** with
`{dry_run:true, data:{test_rows, release_rows_to_replace}}` and queues
nothing.

**Soft rejections (nothing queued):** an empty test stage, and a
divergence guard (`code: "draft_disk_missing"`) that refuses to promote
when the draft's bytes are not actually present — publishing would
otherwise wipe the live site.

### POST /app/release/status

**Auth:** Manager — checked against the **job's own** app, so one tenant
cannot observe another's publish progress.

**Body:** `{job_id}`. Returns `{job_id, status, progress, error,
attempts}`. Unknown ids and non-release jobs answer
`{result:false, msg}`.

### POST /app/release/list

**Auth:** Manager on `app_tid`. Body: `{app_tid}`. Lists backup
snapshots (`{ts, has_manifest}`) sorted newest first.

### POST /app/release/rollback

**Auth:** Manager on `app_tid`. **Body:** `{app_tid, backup_ts?}`.

**Two different operations behind one route**, and they answer with
different shapes. Which one you get is decided by two conditions
together, not by `backup_ts` alone:

- **Pointer swap** — taken when `backup_ts` is omitted or `0` **and** the
  app is actually serving through a release pointer. O(1), no file
  copying: current ↔ previous are swapped atomically. Returns
  `data: {current_release_version, previous_release_version}`. Nothing to
  go back to → HTTP 200 `{result:false, code:"no_previous_release"}`.
- **Snapshot restore** — taken when `backup_ts` names a snapshot, **or**
  when the app has no release pointer at all. Restores that snapshot's
  manifest after taking a safety backup of the current release. Returns
  `data: {restored_from_ts, restored_rows, safety_backup_at}`.

So an app that has never published through the versioned pipeline gets
the restore path even from a bare `{app_tid}` call — it will look for
snapshot `0` and fail there rather than reporting
`no_previous_release`. No endpoint tells you in advance which branch a
call will take (`/app/release/list` returns only the backup snapshots),
so branch your client on the keys you got back rather than on the
request you sent.

Both are serialised per app with `/app/release`, and both
record an `app.release.rollback` audit event (the pointer swap tags itself
`mode: "pointer_swap"`).

---

## Roles

**All four role endpoints are Manager-gated, and none of them is a
Designer-level convenience.** A role tid can itself sit in
the app's `managers` list, so editing a role's membership is Manager appointment by
proxy: at Designer, a user could grant themselves a Manager-conferring
role and walk up the ladder. Roles never confer Owner — that stays
with the app's author — so Manager is the correct bar for all of them.

### POST /app/roles/list

**Auth:** Manager on `app_tid` (role membership IS access).

**Body:** `{app_tid}`. Returns `[{tid, name, description, members,
author, created_at, updated_at}, ...]`.

### POST /app/role/create

**Auth:** Manager on `app_tid`.

**Body:** `{app_tid, name, description?, members?: []}`.
`(app_tid, name)` unique — duplicate → BadRequest. Any other key ⇒ 400 `unknown_field` naming it, no role created
(since 2026-12-17; `member` for `members` used to create a role with nobody in it).

### POST /app/role/edit

**Auth:** Manager. Body: `{app_tid, tid, name?, description?,
members?}` — omitted = preserve. Any other key ⇒ 400 `unknown_field` naming it, nothing written (since 2026-12-17).

### POST /app/role/del

**Auth:** Manager. Body: `{app_tid, tid}`. Atomically removes the
role + strips its `[r-xxx]` token from every ACL array of the app and of
its files.

---

## Audit (per-app feed)

### POST /app/audit/list

**Auth:** Manager on `app_tid`. Lets a tenant build an in-app audit
dashboard.

**Body:**
```json
{
  "app_tid":         "a-xxx",            required
  "actor":           "u-xxx",            optional, filter by acting user
  "action":          "doc.upsert.update", optional, exact action match
  "action_prefix":   "doc.",             optional, prefix match
  "target_kind":     "app",              optional — see scope below for the full set
  "target_tid":      "a-xxx",            optional
  "since_ms":        1735603200000,      optional, default = now - 7 days
  "until_ms":        1735689600000,      optional, default = now
  "limit":           100,                optional, 1..=500, default 100
  "offset":          0,                  optional, cap 100000
  "include_payload": false               optional, default false — see PII note
}
```

**Window cap:** `until_ms - since_ms` must be ≤ 90 days, else
`{"code":"audit_window_too_wide"}`. `since_ms > until_ms` →
plain bad-request.

**Scope: the feed covers the app and its children.** Events on the app
row surface directly (ACL changes, app rename, owner transfer,
license-tier flips, version applies), and events on child objects are
attributed to the app they belong to. So `target_kind` is **not** always
`"app"`; the complete set it can return is:

| `target_kind` | Meaning |
|---|---|
| `app` | the app itself |
| `doc` · `resource` | a document / a resource of the app |
| `file` · `folder` | a file / folder of the app |
| `app_source` | a signed source of the app |

Nothing else can appear — an event on any other kind of object is not in
the feed at all, whatever it names.

> **On a `doc` row, `target_tid` is the RESOURCE's tid, not the
> document's.** Doc writes are filed under the resource they belong to,
> and the document's own tid lives at **`payload_json.doc_tid`** — which means
> it is only visible when you pass `include_payload: true`.
>
> A client that joins `target_tid` against its documents will match the
> wrong key on every row, and silently: resource tids and doc tids are
> both `r-`/`d-`-prefixed opaque strings, so the join does not error, it
> just finds nothing (or, worse, groups every edit in a resource under
> one heading). To attribute an edit to a document you must request the
> payload.

**What the feed does not cover.** Two whole classes of change are
absent, and neither is a filter you can widen:

- **Membership changes are structurally invisible.**
  `/app/member/set-roles`, `/app/member/set-direct-grants` and
  `/app/member/remove` all do write audit events — but they are filed
  against the user, which is not one of the kinds this feed covers. So
  they cannot appear here however you filter. (They are
  not lost; they are simply not reachable through the per-app feed.)
- **Role changes write no audit row at all.** `/app/role/create`,
  `/app/role/edit` and `/app/role/del` record nothing anywhere.

That matters more than it looks, because a role tid can sit in
an app's `managers` list: the two operations that most change who holds power in
an app — editing a role's membership, and granting someone a direct ACL
bucket — are the two this dashboard cannot show. `app.acl_set` from
[`/app/acl-set`](#post-appacl-set) *is* captured with its full
after-state, so an ACL screen built on that endpoint is auditable while
the equivalent built on the member endpoints is not. If you are relying
on this feed for access review, bound the claim accordingly.

Two more consequences worth planning for:

- **Deleted children are not filtered out.** The history of a document
  survives the document. That is the point of an audit log, but it does
  mean `target_tid` may not resolve to anything you can fetch.
- **Do not build on `detail` for tenancy.** `detail` is not always
  server-authored — some events carry a caller's raw body.

**Refusals are events too.** A permission check that turns an identified
caller away writes a row of its own:

- `action` is exactly **`app.access.denied`** — one constant, so a
  dashboard and an alerting rule cannot disagree about
  the string. Reach it with `action_prefix: "app.access."` or an exact
  `action` match.
- `result` is `"failure"`, and `detail` carries
  `{required_level, doc_tid}` — `required_level` naming the level the
  caller lacked (`owner` / `manager` / `designer` / `editor` / `reader`)
  and `doc_tid` being `null` for an app-level refusal and set for a
  per-doc one. A doc refusal is still filed under the **app**, so it
  shows up in this feed.
- **Only identified callers are recorded.** Anonymous, expired and
  banned callers fail earlier, so a burst of unauthenticated probing
  leaves nothing here — this feed answers "who that I know tried to do
  what they may not", not "who knocked".
- **No sampling and no dedupe.** The same person hitting the same wall
  fifty times writes fifty rows, because the repeat pattern *is* the
  signal.
- **No client address is recorded** on these events (`source_ip` is
  `null`): an unvalidated, spoofable address would be worse than none.

**PII / payload:** `payload_json` is `null` unless caller passes
`include_payload: true`. Even then, rows the platform flagged
as sensitive come back as
`{"payload_json": {"redacted": true}}`.

**Response:**
```json
{
  "result": true,
  "data": {
    "rows": [
      {
        "tid":             "au-xxx",
        "ts":              1735689600000,
        "actor_user_tid":  "u-xxx",
        "actor_username":  "alice",
        "action":          "app.acl_set",
        "target_kind":     "app",
        "target_tid":      "a-xxx",
        "target_path":     null,
        "source_ip":       "203.0.113.1",
        "request_id":      null,
        "correlation_tid": null,
        "result":          "success",
        "payload_json":    null
      }
    ],
    "next_offset": 100
  },
  "timestamp": 1735689600000
}
```

`next_offset` is `null` when the response is the last page (fewer rows
than `limit` returned, or `offset + limit` would exceed the 100k cap).

**Three row keys are permanently null**, and no request can populate
them: `target_path`, `request_id` and `correlation_tid`. They are not populated and are emitted as literal nulls
purely to keep the response shape stable for existing clients. Do not
build a correlation or tracing feature on them, and do not read a null
there as "this event had none" — nothing has ever written them.

`source_ip` **is** real (it carries the recorded client address), but
see the refusal note above for one whole class of row where it is null
by design.

---

## Sharing (per-doc grants)

### POST /app/share/create

**Auth:** Editor **on the doc** — the per-doc ACL is evaluated, so an
app-level Editor who is vetoed by the doc's `noaccess[]` is denied. Email
verification is *not* required here. The doc's resource must also have
sharing enabled (`sharing: true`). A share re-publishes the doc — an anonymous claim needs no
account and runs no scope — so it also needs what reading the doc in full
needs: Editor on the resource ACL, and, under
[row-level scope](#row-level-scope), the row inside your scope at level
**Full**. At `Masked` you may still share with a `fields` list that leaves
out every field in the resource's `pii_fields`; otherwise, and at
`Aggregate`, the answer is 400 `share_needs_full_access`. Outside your
scope or the resource ACL: `access_denied`.

**Body:**
```json
{
  "app_tid":    "a-xxx",     required
  "doc_tid":    "d-xxx",     required
  "target":     "u-xxx"      // OR "G_<grp>" | "[r-<role>]" |
                             //    "G_author" | "anonymous"
  "fields":     ["..."],     optional; JSON array of dot-paths;
                             // [] = metadata only; null = full
  "expires_at": 1700000000000, optional
  "resharable": false,        optional, default false
  "note":       "string"      optional
}
```

**Response:** `{tid, target, token}`. `token` is non-empty
(32-char hex) **only when `target == "anonymous"`** — the share link.

### POST /app/share/list

**Auth:** Editor on `app_tid`. Body: `{app_tid, doc_tid?}`. Returns up
to 200 shares sorted by `granted_at DESC`. An anonymous share's `token`
is the link itself, so it is returned only to the user who created the
share and to the app's owner and managers; everyone else gets the row
with `token: ""`.

### POST /app/share/revoke

**Auth:** Editor. Body: `{app_tid, tid}`. Marks the share revoked.
Not-found / already-revoked → `share_not_found`.

### POST /app/share/claim

**Auth:** Anonymous. Body: `{app_tid, token}`. Resolves an anonymous
share token to the projected doc payload (`fields` applied). Validates
revocation / expiry / doc deletion. No cookie issued.

---

## Domains

**Gates at a glance.** Binding a domain to your own app moved to
**Manager** on 2026-08-17; only removal stayed Owner. Everything that
acts on a *parent* domain — approving delegations, whitelists, modes —
is Owner **and** additionally requires that the parent row belongs to
the app you named.

| Endpoint | Level |
|---|---|
| `/app/domain/preview` · `/add` · `/verify` · `/request` | **Manager** |
| `/app/domain/list` | **Designer** |
| `/app/domain/del` | **Owner** |
| `/app/domain/mode` · `/label-rules` · `/get-config` · `/whitelist/*` · `/subs-of-parent` · `/delegation/test-pattern` · `/requests/received` · `/request/approve` · `/request/deny` | **Owner** of the parent, and the parent must belong to the named app |
| `/app/domain/reclaim-sub` | **Owner** on one of your own apps, named in `admin_app_tid` — and you must own the app holding the sub's parent domain (that second check is what authorises the call) |
| `/app/domain/delegations/received` · `/requests/mine` · `/request/cancel` | no app-level permission — signed-in caller only |

### POST /app/domain/preview

**Auth:** Manager on `app_tid`. Body: `{app_tid, domain}`.

**Response** — one of several branches:
- `already_owned: true` — this app already holds the domain.
- `auto_active: true` with `shortcut: {parent_app_tid, parent_domain}` —
  you own a parent domain, so no DNS step is needed.
- `delegation: {...}` — a parent owner has granted you sub-binding.
- `auto_active: true` with `proof_already_in_dns: "a-record" | "txt"` —
  the domain's live DNS already carries a proof, so there is nothing to
  publish; call `/app/domain/add` straight away.
- otherwise DNS instructions, with the verification material nested at
  `data.verify` (`{verify_token, records, a_record_configured, note}`).

On a local-dev host the reply is `auto_active: true`.

### POST /app/domain/add

**Auth:** Manager on `app_tid`.

**Body:** `{app_tid, domain}`. There is **no** `verify_token` field —
the server derives the token itself and looks the DNS up live. A
`verify_token` sent by an older client is silently ignored. (Some
`/preview` responses still carry a legacy note telling you to send one;
disregard it.)

**Behaviour:** accepts **either** proof — an A record pointing at this
server, **or** the TXT record carrying the token (the same check as
`/app/domain/verify`) — then binds the domain and marks it
active. A TXT-only proof binds the domain without routing
traffic to it; `warnings` says so.
Idempotent on same-app re-add.

**Two different quota refusals live here, with two different statuses.**
Read them apart before you automate anything:

| Code | Status | Source |
|---|---|---|
| `domain_quota_reached` | **402** | the app's own domain cap, on `/preview` and `/add` |
| `quota_reached` | **200** `{result:false}` | the delegation gate — a parent owner's `max_subs` grant is spent — on `/preview` and `/add` |

`domain_quota_reached` is deliberately a hard status, and one of the few
places the platform breaks its own 200-`{result:false}` habit. Answering
200 here let an automated publish read "fine" and go on to make a DNS
change that could never work; a 402 stops the pipeline at the step that
actually failed.

The delegation refusal is the softer one because it is remediable by
asking a person — see
[bind requests](#bind-requests-asking-a-parent-owner-for-permission).
Note that on `/app/domain/request` the same delegation condition
degrades further, to a **400 `bad_request`** with the `quota_reached`
code dropped entirely, so do not match on that code there.

### POST /app/domain/list

**Auth:** Designer on `app_tid`. Returns rows + computed `badge` (`live | warming |
needs_recheck`) + DNS instructions for inactive rows.

### POST /app/domain/del

**Auth:** Owner on `app_tid`. Body: `{app_tid, tid}`. Removes the
domain binding. Audit-logged.

### POST /app/domain/verify

**Auth:** Manager on `app_tid`. Body: `{app_tid, tid}`. Recovery /
re-check for an existing row that's been flipped inactive (e.g. by
the periodic DNS recheck).

---

## Domain delegation

Lets a parent-domain owner allow other users to bind sub-domains under
their parent without doing DNS verification themselves.

### POST /app/domain/mode

**Auth:** Owner of the parent domain.

**Body:** `{app_tid, domain, mode: "private" | "public"}`. First-time
public auto-populates fail-safe default label rules.

### POST /app/domain/label-rules

**Auth:** Parent owner. Body: `{app_tid, domain, allow: [...],
deny: [...]}`. Patterns are regex; max 10 each, 200 chars per pattern.

### POST /app/domain/get-config

**Auth:** Parent owner. Body: `{app_tid, domain}`. Returns
`{domain, mode, label_rules:{allow,deny}, whitelist_count,
public_default_rules}`.

### POST /app/domain/whitelist/add

**Auth:** Parent owner.

**Body:**
```json
{ "app_tid", "domain", "grantee_user_tid",
  "expires_at": 1700000000000?,
  "max_subs":   3? }
```
Upsert. `max_subs >= 1` if set; absent = unlimited.

### POST /app/domain/whitelist/remove

**Auth:** Parent owner. Body: `{app_tid, domain, grantee_user_tid}`.
Pre-existing sub-domain bindings are NOT removed.

### POST /app/domain/whitelist/list

**Auth:** Parent owner. Body: `{app_tid, domain}`. Returns **all**
whitelist rows for the parent — expired grants included, newest first:
`{tid, grantee_user_tid, granted_by, conditions, max_subs, expires_at,
created_at}`. Filter on `expires_at` client-side if you only want live
grants.

### POST /app/domain/delegations/received

**Auth:** Authenticated (any user) + email verified.

**Body:** `{}`. Returns parents the caller can bind under, either via
whitelist or via `mode=public`.

### POST /app/domain/reclaim-sub

**Auth:** Owner on `admin_app_tid` (one of your own apps), **and** the
caller must own the app holding the LONGEST strict-suffix parent of
`sub_domain` — the second check is the one that authorises the call.

**Body:** `{admin_app_tid, sub_domain, reason?}`. Unbinds the sub from
whichever app currently holds it (the sub's app row is NOT deleted).

### POST /app/domain/subs-of-parent

**Auth:** Parent owner. Body: `{app_tid, domain}`. Returns every sub
bound under the parent — **active and inactive** — joined with app
metadata: `{tid, domain, app_tid, app_name, app_owner, active,
created_at}`, newest first.

### POST /app/domain/delegation/test-pattern

**Auth:** Parent owner. Dry-run helper for the label-rules editor.

**Body:** `{app_tid, domain, label, allow: [...], deny: [...]}`.

**Response data:** `{verdict: "allow"|"deny"|"no-allow-match",
matched_pattern, reason}`.

### Bind requests (asking a parent owner for permission)

When a would-be sub-binder hits a `private` parent with no whitelist
entry, the refusal carries `code: "private_needs_request"`. That is the
entry point to this workflow — the only refusal it can remedy (a
label-rule denial or an exhausted quota cannot be requested away).

| Endpoint | Auth | Body | Notes |
|---|---|---|---|
| `POST /app/domain/request` | **Manager** on the requesting app + verified email | `{app_tid, domain, note?}` | Idempotent — resubmitting reuses the pending row and reports `already_pending`. Returns `{tid, parent_domain, requested_host, status, already_pending}` |
| `POST /app/domain/requests/mine` | Authenticated | none | your own requests, ≤ 200, newest first |
| `POST /app/domain/request/cancel` | Authenticated — **the original requester only** | `{request_tid}` | pending requests only |
| `POST /app/domain/requests/received` | Parent owner | `{app_tid, domain}` | pending requests against that parent, oldest first |
| `POST /app/domain/request/approve` | Parent owner | `{app_tid, domain, request_tid, max_subs?, expires_at?}` | mints the whitelist grant; re-approving updates it. `max_subs` ≥ 1 if given, absent = unlimited. Returns `{request_tid, delegation_tid, grantee_user_tid}` |
| `POST /app/domain/request/deny` | Parent owner | `{app_tid, domain, request_tid}` | |

Approve/deny/received are pinned to the parent you name, so an owner
cannot act on a request filed against somebody else's parent
(`not_found`). Requesting a domain you can already bind, or one that is
not under a private parent, is a bad request.

---

## Operators (integrations catalog + invocation)

### POST /app/integrations/list

**Auth:** Reader on `app_tid`. Body: `{app_tid}`. Returns the operator
catalog (`id, display_name, description, min_license, actions[],
config_schema, enabled, configured, updated_at`).

### POST /app/integrations/enable

**Auth:** Manager on `app_tid` + tenant license tier satisfies
the operator's `min_license` (else `license_tier_required`).

**Body:** `{app_tid, op_id}`. Enables the operator for the app.

### POST /app/integrations/disable

**Auth:** Manager on `app_tid`. Body: `{app_tid, op_id}`. Disables
the operator for the app (config retained).

### POST /app/integrations/config-get

**Auth:** Manager on `app_tid`. Body: `{app_tid, op_id}`. Returns the
decrypted config JSON. Two non-config replies, distinguishable by
`result`: not yet configured →
`{"result":true,"data":null,"msg":"not configured yet"}`; operator not
enabled → `{"result":false,"msg":"operator not enabled for this app"}`.
Neither carries a `code`.

### POST /app/integrations/config-set

**Auth:** Manager on `app_tid`. Body: `{app_tid, op_id, config}`.
Validates against the operator's schema. Encrypted at rest. Saving a config also enables the
operator, so it is held to the same license gate as
[`enable`](#post-appintegrationsenable): below the operator's tier it is
refused with `code: "license_tier_required"` and nothing is stored.

### POST /op/:op_id/:action

**Generic operator dispatcher.**

**Auth:** Default-deny. Unless the operator explicitly lists `action`
as public, the caller must hold **Reader** on `app_tid`. Only explicitly
public actions (OAuth callbacks, customer-facing utilities) run
unauthenticated. A best-effort session lookup then populates the
operator context — it may legitimately be anonymous for a pre-login
operator such as the VNeID `auth` action.

**Body:** must include `app_tid`. Any extra fields are forwarded as the
operator payload.

**Response (success):** `{result: true, data: <operator output>,
timestamp}`. Errors:
- operator not enabled → `{"msg":"operator not enabled for this app"}`
- operator not configured → `{"msg":"operator not configured: <m>"}`
- invalid input → **400** `{"result":false,"msg":m,"code":"bad_request"}`
- upstream service failure → `{"msg":"<service> upstream error: <m>"}`
- internal fault → 500.

Every **invoked** call is recorded in the audit trail, success or
failure. Calls rejected before dispatch — unknown `op_id`, unknown
action, the Reader gate, a license-tier refusal — are not recorded there.

---

## WASM operators — tenant server-side code

The catalog above is platform-shipped (VietQR, VNeID, …). **WASM
operators** are the open lane for *your own* server-side logic: upload a
compiled `.wasm` module per app and it runs in a sandbox. The platform
owns the engine, ABI, and limits; the app owns the module. A module is
scoped to its `app_tid` and can never see another app's data.

### When to use it

| Need | Use |
|---|---|
| "field X is required / numeric / one of these / a link" | [field validator](#field-validators) |
| "field X must be present" | `require_fields` hook |
| "copy/derive a field on write" | `set_fields` hook |
| "reject based on several fields at once" | [JS code hook](#js-code-hooks) |
| "call an external HTTP service" | `webhook` hook, or a catalog operator |
| **custom server-side computation over your own data** | **WASM operator** |
| **stateful, crash-recoverable server-side workflow** | [durable operator](#durable-operators-off-by-default) |

There are now **two** sandboxed code lanes, and they solve different
problems. A [JS code hook](#js-code-hooks) is the cheap one: it lives on
the resource, runs under the platform's JS hook budgets (500 ms of CPU time and a 2 s wall backstop by
default, configurable by a platform operator), and is ideal for
cross-field validation or deriving a value on write. A WASM operator is
the heavy one: a compiled module you upload and version, with a much
larger compute budget and — uniquely — a bridge that can read and write
your app's data. Neither can reach the network.

### Two ways to invoke

1. **Doc-lifecycle hook** — add to the resource's `hooks`:
   `{ "id":"validate", "on":["before_create","before_update"], "type":"wasm", "params":{"op_id":"my-validator"} }`.
   `before_*` may mutate or reject the doc before commit (a reject blocks
   the write, code `wasm_rejected`); `after_*` is side-effect only
   (rejection logged, never propagated).
2. **HTTP endpoint** — `POST /op/<op_id>/<action>` with body `{app_tid, …}`.
   If `<op_id>` is not a catalog operator, dispatch falls through to your
   active WASM module. Non-public ops require **Reader**; `public` ops run
   unauthenticated (webhooks/callbacks) with **no** data bridge.

### Sandbox & limits (per invocation; defaults, your license tier may differ)

| Limit | Default |
|---|---|
| CPU (interpreter fuel) | 50,000,000 |
| Linear memory | 64 MiB (a *ceiling*, grown on demand — light ops cost little) |
| Wall-clock | 5 s |
| Host data calls | 1,000 |

CPU and memory limits may be raised or lowered by your license tier.

No filesystem / network / clock / randomness / syscalls. Time arrives as
`now_ms` in the request; data only via host calls. Exceeding a limit →
`wasm_limit_exceeded`. The engine is a deterministic interpreter.

### Data access & ACL (the key guarantee)

A module reaches its app's data via host calls (`host_query` /
`host_mutate`) that run **as the invoking end-user**:
- App-scoped — a module only touches its own `app_tid`'s data.
- App-level `Reader` is required before the host bridge is handed to the
  module at all, and `public` operators get **no** host bridge (pure
  compute / webhook only).
- `host_query` returns only the **searchable (level-0)** fields of a row.
  It never decrypts, so field-level encrypted values are not reachable
  through a module.
- `host_mutate` create needs app-Editor + the resource's own ACL +
  write-scope; update needs the resource's own ACL + per-doc Editor +
  bidirectional scope (current **and** new row). On a resource with
  `audit_writes`, both write the same doc-write audit event as
  `/app/doc/create` and `/app/doc/update`, committed together with the
  write.

> **`host_query` applies the same three gates as `/app/doc/list`.** A
> module is not a way around the read path.
>
> 1. **App permission** for the invoking user, re-resolved *inside* the
>    host rather than trusted from the module. A refusal is an error
>    envelope (`code: "host_query_failed"`) and writes an access-denied
>    audit row.
> 2. **The resource's own ACL** (`readers`/`editors`/`noaccess`). A
>    denied caller gets an **empty array, not an error** — the same
>    no-existence-leak answer the HTTP path gives, so a module cannot
>    probe for a resource it may not see.
> 3. **Row-level scope and PII level.** Rows outside the caller's cohort
>    are dropped, `Aggregate`-only rows are dropped entirely, and
>    `Masked` rows are masked before the guest ever sees them.
>
> Gate 3 is **environment-conditional in exactly the way
> `/app/doc/list`'s is** — it does nothing unless scope enforcement is
> active on your deployment *and* the app populated its scope
> `field_map`, and the
> fence is only as strong as that configuration. (The bridge applies
> scope after taking the page of `limit` rows, so a page can come back shorter than `limit` —
> see [wasm-operator-abi.md §7](./wasm-operator-abi.md).) An opted-in app querying a resource missing from
> `field_map` fails **closed**. The guest does not see the
> `scope_not_configured` code: every `host_query` failure (denied at
> app level, not found, unconfigured scope) reaches it as
> `{ok: false, code: "host_query_failed", error: "<message>"}`, told
> apart only by the `error` text.
>
> ⚠ Three things to design around:
> - **An empty result is also what a denial looks like.** Never read
>   empty as proof that no rows exist. (An *unknown* `resource_ma` does
>   return an error, so a guest can tell "no such resource name" from
>   "denied" — but never "denied" from "zero matching rows".)
> - **`host_query` returns no `meta`.** Where `/app/doc/list` reports
>   `meta.scope_filter_applied` and `meta.pii_aggregate_dropped`, the
>   bridge returns only `{"ok":true,"data":[…]}`. A module cannot detect
>   that filtering happened.
> - A binding rated `Masked` against a resource that declares no
>   `pii_fields` returns the row **unmodified** — masking needs a field
>   list to act on.
>
> Per-doc `readers`/`editors`/`deletable`/`noaccess` apply on both paths: `host_query` returns
> exactly the rows `/app/doc/list` returns to the same user.

### ABI (compiling a module)

The guest exports `memory`, `tfl5_alloc(i32) -> i32` and
`tfl5_invoke(i32, i32) -> i64`; the host provides `host_log` and
`host_call` under the module name `"tfl5"`. Request and response are
JSON passed over linear memory, and the ABI carries a version number.
Any language that targets WASM (Rust, TinyGo, AssemblyScript) works.
Additional per-invocation caps beyond the table above: 256 KiB per host
request payload, 4 KiB per log line, and a limit on table elements.

**The byte-level contract lives in
[wasm-operator-abi.md](./wasm-operator-abi.md)** — memory layout, the
full host-call surface, and an error-vs-silence table for the three
gates above. This section is the REST-facing summary; that document is
the reference to build a module against.

### Lifecycle endpoints (Manager on `app_tid`)

> These three endpoints answer with **flat** envelopes rather than the
> usual `data` wrapper — see each response shape below.

### POST /app/wasm/list

**Auth:** Manager. Body: `{app_tid}`. Returns
`{result:true, operators:[…]}` (no `data`, no `timestamp`); each row
carries `op_id, version, active, public, min_license, sha256,
total_bytes, uploaded_by, uploaded_at`.

### POST /app/wasm/upload  *(multipart)*

**Auth:** Manager. Fields: `app_tid, op_id, version, file` (the `.wasm`)
plus optional `public`, `min_license` (defaults to the lowest
tier), `notes`. The module must load and export the ABI surface
**before** it is stored, and it is stored **inactive**.

**Size: two ceilings.** The `file` part is capped at 10 MiB — over that you
get 400 `file_too_large`. The whole request (multipart envelope included) is
capped at 11 MiB; only a body above that is refused while it is read (400
`bad_request` with `Error parsing multipart/form-data request`, or, for a much
larger one, the connection is closed before a response arrives).

**Response:** `{result, tid, op_id, version, sha256, total_bytes, active,
public, timestamp}`.

**Codes:** `wasm_module_invalid`, `wasm_version_exists`,
`wasm_op_id_invalid`, `wasm_version_invalid`, `file_too_large` (module over
10 MiB), `bad_request` (request over 11 MiB).

### POST /app/wasm/activate

**Auth:** Manager. Body: `{app_tid, op_id, version}`. Atomically flips the
single active version per `(app_tid, op_id)`; concurrent activations are
serialised. Re-checks
the license tier (`license_tier_required`) — and re-checks it again on
**every dispatch**, so a later downgrade stops an already-activated
module. Unknown version → `wasm_version_not_found`.

**Response:** `{result, op_id, active_version, timestamp}`.

Every invocation (hook or HTTP) is recorded (latency, outcome, error
kind, fuel used) for audit/billing.

---

## Signed sources — external system → app, through the ACL gate

tfl5 is domain-blind: it does not know what the incoming data is or
where it comes from. A **signed source** makes any external push obey
the app's ACL/schema generically — without a privileged write path.
Use it for a hospital HIS, a payment webhook, an IoT bridge, or any
system that pushes structured rows into an app resource.

**Key guarantee (same invariant as WASM operators):** the write lands
through the normal ACL-gated doc-write pipeline. tfl5 never bypasses
the gate; it only resolves a principal. A principal that lacks Editor
access to the target resource is rejected even if the signature is
valid.

### POST /app/source/register

**Auth:** Manager on `app_tid`.

**Body:**
```json
{
  "app_tid":             "a-xxx",          // required
  "name":                "his-east-wing",  // required, unique per app, ≤ 120 chars
  "target_resource_ma":  "lab_result",     // required; fixed target resource
  "idempotency_pointer": "/external_ref",  // optional; JSON-pointer into payload → dedup key
  "replay_window_secs":  300               // optional; default 300
}
```

**Response (success):**
```json
{
  "result": true,
  "data": {
    "tid":                "src-<uuid>",
    "name":               "his-east-wing",
    "secret":             "<64-char hex>",       // shown ONCE — store it now
    "ingest_url":         "/ingest/src-<uuid>",
    "principal_user_tid": "u-svc-<uuid>",        // AUTO-CREATED service principal
    "target_resource_ma": "lab_result",
    "replay_window_secs": 300
  },
  "timestamp": 1700000000000
}
```

**Notes:**

You do NOT provision a user. Registering a source auto-creates a
login-less service principal (`u-svc-…`) and appends it to the **app's**
`editors[]` — i.e. app-level Editor, not a grant scoped to one resource.
What confines the source to `target_resource_ma` is the source
definition itself: that is the only resource it can write. Every push acts AS that
principal through the normal ACL gate. Revoking the source removes the
principal from `editors[]`. The caller never supplies an identity —
`principal_user_tid` is returned by the server, not sent by the client.

- The secret is stored **encrypted** at rest.
- `(app_tid, name)` unique — duplicate → `BadRequest`.

### POST /app/source/list

**Auth:** Manager on `app_tid`. Body: `{app_tid}`. Returns up to 500
active (non-revoked) sources with metadata. **The secret is never
returned by list** — it only leaves the server on register/rotate.

### POST /app/source/rotate

**Auth:** Manager on `app_tid`. Body: `{app_tid, tid}`. Generates a
fresh secret (old secret immediately invalidated). Returns
`{tid, secret}` (shown once).

### POST /app/source/revoke

**Auth:** Manager on `app_tid`. Body: `{app_tid, tid}`. Soft-deletes
the source, removes the auto-provisioned service principal from the
app's `editors[]`, and invalidates the secret. Subsequent pushes with
that `source_tid` get HTTP 200 + `{"result":false,"code":"not_found"}`.

### POST /ingest/:source_tid

**Auth:** HMAC-SHA256 signature (no cookie / bearer required).

**Headers:**
- `X-Tfl5-Timestamp` — current Unix time in **seconds** (integer).
- `X-Tfl5-Signature` — hex HMAC-SHA256 of `"<timestamp>.<raw body>"`
  (full body, so any tampering invalidates).

**Body:** a JSON object — the data row to write. Extra keys not in the
resource schema are stored verbatim; declared fields are
validated/encrypted per the resource definition.

**Signature construction (caller side):**
```
message  = timestamp_string + "." + raw_body_bytes
sig      = hmac_sha256(secret_hex, message)
header   = hex(sig)
```

**Replay protection:** the server rejects requests where
`|now - X-Tfl5-Timestamp| > replay_window_secs` (default 300 s).
Configure a tighter window via `replay_window_secs` on register.

**ACL gate:** after signature verification, the platform checks the
principal's access. If the principal lacks Editor
on the app, the push is denied (`access_denied`) even with a valid
signature.

**Idempotency:** if `idempotency_pointer` was set (e.g. `/external_ref`),
the server extracts that JSON-pointer value from the payload and uses
it as a dedup key. A duplicate key within the window → no second row,
response is still success.

**Response (success):**
```json
{
  "result": true,
  "data": {
    "tid":          "d-xxx",
    "resource_tid": "r-xxx",
    "ingested":     1,
    "deduped":      0
  },
  "timestamp": 1700000000000
}
```

`ingested: 0, deduped: 1` when the push was a recognised duplicate.

**Error cases:**
- `X-Tfl5-Timestamp` missing or non-numeric → **400** `bad_request`.
- Timestamp outside replay window → **400** `bad_request`.
- `X-Tfl5-Signature` missing or not hex → **400** `bad_request`.
- Body not JSON, or not a JSON object → **400** `bad_request`.
- Signature mismatch → 200 `access_denied`.
- Principal lacks Editor → 200 `access_denied`.
- Source not found / revoked → 200 `not_found`.

---

## Email (per-app inbox + send)

### POST /app/email/send

**Auth:** Manager on `app_tid`. Email sending must be available on your
deployment.

**Body:**
```json
{
  "app_tid":    "a-xxx",        required
  "from_local": "noreply",      required, no '@'
  "from_domain":"acme.com",     optional; validated — see below
  "to":         ["..."],        required, ≥ 1
  "subject":    "string",       required
  "html":       "string",       optional; html or text required
  "text":       "string",
  "reply_to":   "string"        optional
}
```

**The sender is verified against a DKIM key before anything is
queued.** Both shapes are checked, and both fail with the same code:

- **`from_domain` given** — it is lower-cased and looked up among *this
  app's* DKIM keys. No key for that specific domain → **400**
  `email_dkim_not_configured`. Naming a domain the app has not
  configured is not a way to borrow another app's signature.
- **`from_domain` omitted** (or blank) — falls back to the app's oldest
  DKIM key, as before. If the app has **no** key at all, that is the
  same **400** `email_dkim_not_configured`, distinguished only by `msg`.

Previously the explicit path was not checked at all, and the endpoint
answered `{result:true, queued:true}` for mail the platform could never
sign — a success envelope for a message that was going to be dropped
downstream. Match on the code and treat it as "fix your DKIM setup",
not as a transient failure.

**Recipients are shape-checked too.** Every entry of `to[]` must be a
plausible address — one `@`, non-empty local part, no whitespace, ≤ 254
characters, and a domain of at least two non-empty dot-separated
labels. The first bad one is refused **400** `email_invalid_recipient`,
and the offending value is echoed back in `msg` so a UI can point at the
right row. An empty `to[]` is a plain bad request with no code.

Checks run in this order, so the first failure you see is the outermost
one: email sending available → DKIM/`from_domain` → `from_local` → recipients
→ `html`/`text` present.

**Response:** async by default — `{queued:true, tid, from, to}`.
On some deployments the call instead waits for delivery and returns
`{tid, from, to, provider, provider_msg_id}`.

### POST /app/email/sends

**Auth:** Reader on `app_tid`. Body: `{app_tid, limit?}` (clamp
1..=500, default 100). Outbound audit list.

### POST /app/email/inbox

**Auth:** Reader on `app_tid`. Body: `{app_tid, limit?}`. Per-app
catch-all inbox.

### POST /app/email/mark-read

**Auth:** Editor on `app_tid`. Body: `{app_tid, email_tid?}`. Omit
`email_tid` to mark all unread as read.

### POST /app/email/dkim/create

**Auth:** Manager on `app_tid`. Body: `{app_tid, domain}`. Mints a
DKIM keypair and stores it. Upsert per
`(app_tid, domain, selector)`.

### POST /app/email/dkim/list

**Auth:** Reader on `app_tid`. Body: `{app_tid}`. Returns
`[{domain, selector, public_dns, created_at}, ...]`.

### POST /app/email/dns-records

**Auth:** Reader on `app_tid`. Body: `{app_tid, domain}`. Returns
SPF/DKIM/DMARC/MX assembly for the given (app, domain).

---

## F3 — secure attached files (per-doc)

Files attached to a doc, encrypted server-side with per-file keys. Gates differ per endpoint: `upload`,
`edit`, `download`, `list` and `delete` are checked against the **doc's**
ACL; `grant` / `revoke` need app-Editor; `access-log` and `grants/list`
need app-Manager.

### POST /app/f3/upload

**Auth:** Editor on the doc.

**Multipart fields:** `app_tid` (text), `doc_tid` (text), `level`
(text, `"1"|"2"|"3"`, default `1`), `name` (text), `file` (binary).

**Limits:** 100 MB per file (the whole request is capped at 110 MB, so
one maximal file plus its multipart envelope fits and two do not).
Levels: 1 = internal, 2 = confidential (per-access audit), 3 =
top-secret (per-grantee envelope).

**F3 uploads consume storage quota, so size is not the only way this
call fails.** The bytes are charged against both the app's storage cap
and the owner's total-storage cap, and the check runs **before** the
object is written, so a refusal leaves nothing behind. Overshoot →
**400** `quota_app_max_storage` — the same code the ordinary file
routes use, with only `msg` distinguishing the app cap from the owner
cap.

Two details that change the arithmetic:

- **You are charged in ciphertext bytes, not plaintext.** Encryption
  happens first and the encrypted length is what is billed, so budget
  slightly above the file size you uploaded.
- **A re-upload of content the app already holds skips the check.**
  The duplicate match is on the app and the content checksum — any doc in the app,
  not only the target doc. Likely duplicates are not charged, so an
  idempotent retry of a large attachment will not fail on quota even
  when a first upload would.

Before this was wired in, F3 bytes never touched the app's
`used_storage` at all and an F3 upload could not fail on quota — if you
are reading an older integration that only handles `file_too_large`,
that is why.

### POST /app/f3/edit

**Auth:** Editor on the app (checked while the upload streams) **and**
Editor on the owning doc (re-checked once `doc_tid` is resolved).

**Multipart fields:** `app_tid` (text), `f3_tid` (text, required),
`name` (text, optional — keeps the existing name when omitted), `file`
(binary). `doc_tid` and `level` are **not** accepted: a file's doc and
confidentiality level are immutable. A level-3 file keeps its original
key, so existing grants stay valid.

### POST /app/f3/download

**Auth:** Reader on the doc (level 3 also requires an unrevoked
grant for the caller).

**Body:** `{f3_tid}`. Returns the plaintext bytes as
`application/octet-stream` (or stored MIME) with
`Content-Disposition: attachment; filename="<name>"`. Level ≥ 2
writes an access-log entry per call.

### POST /app/f3/list

**Auth:** Reader on the doc. Body: `{app_tid, doc_tid}`. Metadata only.

### POST /app/f3/delete

**Auth:** Editor on the doc + permission to delete the doc's content.
Body: `{f3_tid}`. Soft delete.

### POST /app/f3/access-log

**Auth:** Manager on the app. Body: `{f3_tid}`. Returns up to 500
audit rows.

### POST /app/f3/grant

**Auth:** Editor on the app + caller must already hold an unrevoked
grant on the file. Only valid for level-3 files. Body:
`{f3_tid, grantee_user_tid}`. Gives the grantee access to the file.

### POST /app/f3/revoke

**Auth:** Editor on the app. Body: `{f3_tid, grantee_user_tid}`.
Soft-revoke. Level-3 files only; when no active grant matched, the reply
is `{"result":false,"msg":"no active grant for that grantee"}`.

### POST /app/f3/grants/list

**Auth:** **Manager** on the app — the key-holder roster is a
control-plane view, like `/access-log`. Body: `{f3_tid}`. Lists all grant
rows (`grantee_user_tid, granted_by, granted_at, revoked_at,
revoked_by`), newest first.

---

## Public forms (anonymous submissions)

Lets an app accept submissions from people who are not signed in — a
contact form, a registration, a survey. A form does not exist until a
Designer configures it; until then, submitting returns
`public_form_not_configured`.

### POST /app/public-form/submit

**Auth:** **Anonymous** — no cookie required.

**Body:** `{app_tid, form_id, fields: { ... }}`.

**Validation**, in order:
1. Hard cap of 32 fields per submission → `public_form_too_many_fields`.
2. Unknown fields are rejected (`public_form_unknown_field`) unless the
   schema sets `allow_unknown_fields: true`.
3. Per declared field: `required` → `public_form_field_required`;
   `max_len` (default 4096 chars) → `public_form_field_too_long`;
   `type: "email"` → `public_form_field_invalid_email`.

**Anti-abuse:** a per-IP sliding-hour cap (`rate_per_ip_per_hour`,
default 5) → `public_form_rate_limited`, and a lifetime cap per
`(app, form)` (`max_total_submissions`, default 10 000) →
`public_form_quota_full`. The platform's general per-IP rate limit
applies on top. There is **no** CAPTCHA / Turnstile check on this
endpoint — if you need one, put it in front of your own page.

**Stored:** the sanitised field map plus the client IP, user agent
(first 512 chars) and timestamp.

**Response:** `{result: true, submission_tid, timestamp}`.

### POST /admin/public-form/set-config

Despite the `/admin/` prefix this is an **app-scoped** endpoint. A caller whose account has
confirmed 2FA needs a fresh `/user/2fa/verify` step-up (403
`twofa_required`). The same applies to every `/admin/public-form/*`
and `/admin/chat/*` endpoint below.

**Auth:** **Designer** on `app_tid`.

**Body:** `{app_tid, form_id, schema}`. A `null` schema deletes the form.

**Schema keys:** `fields`, `allow_unknown_fields`,
`rate_per_ip_per_hour` (1..=10000), `max_total_submissions`
(1..=10000000), `scope_attrs`. Field names must match `[a-z0-9_]{1,32}`,
at most 32 of them; each field may set `type` (`string`, `email`,
`number` or `bool`), `required` (boolean) and `max_len` (1..=65535).
Anything else → `public_form_schema_invalid` (or
`public_form_scope_attrs_invalid`). At submit time only `email` is
checked; every value is stored as a trimmed string, whatever its `type`.

### POST /admin/public-form/get-config

App-scoped like its siblings, despite the `/admin/` prefix.

**Auth:** **Designer** on `app_tid` — matching the *write* gate above,
not `/list`'s Manager. Reading a form's shape is part of editing it.

**Body:** `{app_tid, form_id?}` (a blank `form_id` counts as absent).

**Response `data`, two shapes:**

- **with `form_id`** — `{form_id, configured, schema}`. `configured` is
  a boolean and `schema` is the object or `null`.
- **without `form_id`** — `{forms, form_ids}`, where `forms` is the
  map of every form's settings and `form_ids` is an array of its keys. Note
  the map is **nested under `forms`**, not returned bare.

**A missing app and an unconfigured form are different answers.** An
`app_tid` that does not exist, or that you cannot see, answers
`access_denied` (HTTP 200 `{result:false, code:"access_denied"}`),
because the permission check runs before the lookup. A form that simply
has no config is **not** an error: it is `configured: false` with
`schema: null`. An app with no forms at all returns `forms: {}`, never
null.

Under [row-level scope](#row-level-scope), a caller whose
binding is not global must name `form_id` → 400 `scope_form_required`,
and reading one form also runs that form's scope check — so a
non-global caller gets `access_denied` for a form with no
`scope_attrs`, including one that is not configured yet.

**Read before you write.** `set-config` replaces a form's schema
wholesale and a `null` schema deletes the form, so a UI that edits
without reading first is writing over state it cannot see.

### POST /admin/public-form/list

**Auth:** **Manager** on `app_tid` (again app-scoped, not platform).

**Body:** `{app_tid, form_id?, limit?, before_ts?}` — `limit` clamps to
1..=200 (default 50); page backwards with `next_before_ts`.

**Response:** `{submissions:[{tid, form_id, client_ip, user_agent,
fields, created_at}], next_before_ts, meta?}`.

When [row-level scope](#row-level-scope) is active, a
scoped Manager may only list a form their binding admits, and must name
`form_id` unless their binding is global (`scope_form_required`).
Each submission is served at the caller's PII level **for that
submission's form** (the form's `scope_attrs` matched against the
caller's bindings, least-strict wins) — including on a cross-form browse
by a global binding:

- `Full` → `fields` unchanged;
- `Masked` → the fields declared in `field_map._form.pii_fields` are
  masked;
- `Aggregate` → the submission is left out and counted in
  `meta.pii_aggregate_dropped` (present only when non-zero).

`next_before_ts` is the timestamp of the last submission **read**, not the
last one returned, so a page can come back empty with a non-null cursor
when every row on it was left out — keep paging until `next_before_ts` is
`null`.

---

## Public read by code

### GET /public/:app_tid/:resource_ma/:public_code

**Auth:** **Anonymous** — no cookie, no scope filter.

A generic "share by unguessable code" read. The resource's `sharing`
flag must be TRUE (the same kill-switch `/app/share/*` uses); otherwise
every request answers `not_found`. **`sharing` is TRUE by default on
every resource**, so this read is available for any resource whose rows
carry a `public_code` field until you set `sharing: false` with
`/app/resource/update`. Turn it off on every resource you do not mean to
publish. Lookup is an exact match on the doc's `public_code` field —
there is no listing or enumeration, so the codes must be unguessable.

**Returns** `data: {resource_ma, public_code, data, created_at, updated_at}`.
Only plaintext (level-0) fields are ever read — encrypted fields are
never touched. A field you declare as PII for the resource (`pii_fields`
in its scope `field_map`, [scope.md §8](scope.md#8-scope-carries-a-pii-level-too))
is never returned here, whether or not scope is switched on and even if
the whitelist below names it: an anonymous reader ranks below every PII
level. A resource may narrow the projection further with a
`public_fields` whitelist in its settings — an array of top-level field
names, or a single name. Without one, every other level-0 field is
returned; a `public_fields` value of any other shape returns no fields
(and the server logs it) rather than the whole row. Soft-deleted rows,
missing resources and unknown codes are all indistinguishable
`not_found`.

This route is matched before your app's own files, so a static file at a
path of exactly that shape (`/public/<a>/<b>/<c>`) is never served from
your site — the request is answered here instead.

---

## Realtime chat

Per-app chat rooms over a websocket, with a REST history endpoint.
Rooms are configured per app; an unconfigured room defaults to
**Reader** minimum.

### GET /ws/chat?app_tid=…&room=…

**Auth:** the **session cookie**, checked *before* the upgrade — a
failure is never a 101: no session is HTTP 401, and an insufficient
level or an out-of-scope room is HTTP 200
`{result:false, code:"access_denied"}`. The required level is the
room's `min_level` (default Reader), and the caller's row-level scope
must admit the room. `room` defaults to `general`. During maintenance the endpoint may
answer 503 + `service_draining` with `Retry-After`.

**Query:** `?app_tid=…&room=…`, plus the optional `&since_ts=<ms>`
resume cursor described below.

**Frames are JSON text** (binary frames are refused with
`binary_unsupported`). There are **five** server frames, not four:

| Client sends | Server sends |
|---|---|
| `{"type":"ping"}` | `{"type":"pong","ts"}` |
| `{"type":"msg","text":"…"}` | `{"type":"msg","tid","from","from_user_tid","room","text","ts"}` broadcast to the room |
| — | `{"type":"welcome","username","app_tid","room","resume_from","ts"}` on connect |
| — | `{"type":"deleted","tid","room","ts"}` when a moderator retracts a message |
| — | `{"type":"error","code","msg","ts"}` |

> **A client that ignores `deleted` leaves retracted messages on screen
> forever.** It is sent on every moderator delete
> (`/admin/chat/delete-message`), carries the `tid` of the message to
> remove and the tombstone timestamp in `ts`, and it is the only signal
> a live socket gets — `/app/chat/history` simply omits deleted rows, so
> a session that never refetches never learns.

Error codes on the socket: `invalid_json`, `unknown_type`, `empty_msg`,
`persist_failed`, `lagged` (recoverable — see below),
`binary_unsupported`.

A message is persisted **before** it is broadcast, and you see your own
message via the broadcast rather than a local echo.

#### Resuming after a drop (`since_ts`)

Connect with `?since_ts=<epoch_ms>` and the server replays the room's
messages **strictly newer** than that cursor before the live stream
starts: oldest-first, tombstoned rows excluded, each frame an ordinary
`msg` carrying an extra **`"resumed": true`** so a client can render
backfill differently from live traffic. The `welcome` frame echoes the
cursor back as `resume_from` (null on a first connect).

Delivery around a resume is **at-least-once**: the socket subscribes to
the live stream before the replay runs, so a message posted while the
replay is in flight can arrive twice — once as a `resumed` frame and
once as a live `msg`. De-duplicate on `tid`.

The replay is capped at **200 messages**. Past that — or if the replay
query fails — the server sends **`{"type":"error","code":"lagged"}`
instead of the replay, not after it**: you get zero backfill frames and
must reload through `/app/chat/history`. Treat `lagged` as "my cursor is
too old, refetch", never as "I have some of it".

`lagged` also arrives on a live socket that falls too far behind the
broadcast buffer. Same remedy either way.

### POST /app/chat/history

**Auth:** same gate as the socket — the room's `min_level` plus scope.

**Body:** `{app_tid, room?, limit?, before_ts?, after_ts?}` (`limit`
1..=200, default 50). Returns a flat `{result, app_tid, room,
messages:[{tid, from_user_tid, from, text, ts}], next_before_ts,
next_after_ts, timestamp}` (not wrapped in `data`); `room` echoes the
resolved room — `general` when omitted. Deleted messages are never
included.

**Paging goes both ways, and the sort order never changes.** `before_ts`
and `after_ts` bound opposite ends of one window, both **exclusive**,
and they compose — send both to fetch a bounded slice. Rows always come
back **newest-first**, whichever cursor you used; `after_ts` changes
*which* messages you get, not their order. (The websocket resume replay
is the opposite, oldest-first — do not share a rendering path between
the two without re-sorting.)

- `next_before_ts` is the timestamp of the **oldest** row on the page —
  page backwards into history with it.
- `next_after_ts` is the timestamp of the **newest** row — poll forwards
  for new messages with it, which is how a client catches up without a
  socket. **A full page is not the whole gap:** if a page fetched with
  `after_ts` comes back with `limit` rows, it holds only the *newest*
  rows since `after_ts`. Keep the same `after_ts`, page backwards with
  `next_before_ts` until a short page, and only then advance to
  `next_after_ts` — otherwise the messages in between are skipped.

Both are `null` on an empty page.

### Moderation (app-scoped, despite the `/admin/` prefix)

| Endpoint | Auth | Body |
|---|---|---|
| `POST /admin/chat/list-messages` | **Manager** on the app | `{app_tid, room?, limit?, before_ts?, include_deleted?}` |
| `POST /admin/chat/delete-message` | **Manager** on the app | `{app_tid, tid}` — soft delete, idempotent (`already_deleted` / `not_found`) |
| `POST /admin/chat/set-room-config` | **Designer** on the app | `{app_tid, room, min_level?, scope_attrs?}` — omitting both (or sending them as `null`) deletes the room config |
| `POST /admin/chat/get-room-config` | **Designer** on the app | `{app_tid, room}` → `data: {app_tid, room, configured, min_level, scope_attrs}` |

`min_level` ∈ `Reader | Editor | Designer | Manager`
(`chat_room_level_invalid`); `scope_attrs` must be a flat string map
(`chat_room_scope_attrs_invalid`); an empty room name is
`chat_room_required`. Setting a room's config is Designer-gated — a
**lower** bar than moderation, which needs Manager: a Designer who
cannot delete messages can still change who may enter a room.

> **Read the config before you write it — `set-room-config` is a
> partial set over a value you cannot otherwise see.**
>
> Send only `min_level` and the room keeps its `scope_attrs`. Send
> **neither** field and the whole room entry is deleted, scope binding
> included. Until `get-room-config` existed, nothing could show
> that a `scope_attrs` was there at all — so an editor screen
> was writing over state it had no way to display, and a "clear this
> field" gesture could silently drop a scope binding somebody depended
> on.
>
> `configured` is reported separately from the values on purpose: a room
> with no entry and a room explicitly configured to `Reader` resolve to
> the same effective level, and only the second one has anything for a
> "Remove config" button to destroy. `min_level` is the **raw stored
> value** — it is `null` on an unconfigured room rather than being
> resolved to the `Reader` default, so you can tell the two apart.
> `scope_attrs` is `{}` when absent.
>
> The delete branch answers `data: {app_tid, room, removed: true}`.

---

## Durable operators (off by default)

> **Optional.** This subsystem may be unavailable on your deployment.
> When it is, **every** endpoint below returns
> HTTP 200 `{"result":false,"code":"durable_disabled"}` before any auth
> work (on `/ws/durable/subscribe`, a malformed query — 400
> `bad_subscribe_req` — or a 503 during maintenance is reported first).
> Check availability before designing around it.

A durable operator is an addressable, stateful WASM instance identified
by `(app_tid, op_id, instance_key)`. Its state survives a server
restart exactly, and effects are **not re-fired** when it is restored.
Only one copy of an instance processes messages at a time.

`op_id` and `instance_key` are 1–64 chars of `[A-Za-z0-9_-]`.

### POST /durable/:op_id/:instance_key/msg

**Auth:** Editor on `app_tid`.

**Body:** `{app_tid, msg?, idem_key?}`. `idem_key` makes a retry safe —
a repeat returns the original message's `data` with `deduplicated: true`
instead of re-delivering, and always with `result: true`, even when the
first delivery answered `result: false`.

**Response:** `{result, data, instance_tid, timestamp}`.

**Codes:** `durable_disabled`, `instance_busy` (the instance is busy —
retryable), `wrong_cell` / `wrong_cell_needs_idem` /
`cell_forward_failed` (the request reached a server that does not host
the instance: with an `idem_key` the platform hands the message on for you;
without one you get `wrong_cell_needs_idem` — retry with an `idem_key`;
`wrong_cell` carries a `base_url` to retry against; `cell_forward_failed`
carries `retryable: true` — retry with the same `idem_key`),
`instance_quota`, `tick_deadline` (the guest blew its per-message
wall-clock budget). Also HTTP 400 `bad_request` for an invalid `op_id` /
`instance_key` or when the app has no active operator with that `op_id`,
HTTP 200 `access_denied` below Editor, and HTTP 500 `internal` for any
other delivery fault.

**Two of those now carry the numbers you need to back off with.** Both
are HTTP 200 `{result:false, code, msg, data, timestamp}` envelopes:

| Code | `data` | What to do with it |
|---|---|---|
| `instance_quota` | `{live_instances, max_concurrent_instances}` | you are at the ceiling, not near it — shed or wait for instances to retire rather than retrying immediately |
| `tick_deadline` | `{tick_deadline_ms}` | the budget your guest overran, so you can size the work per message instead of guessing |

Without those figures a caller can only retry blindly, which is the one
strategy guaranteed not to help with a concurrency ceiling. Neither
carries a `retryable` flag — read the code.

### POST /durable/:op_id/:instance_key/stats

**Auth:** Reader on `app_tid`. **Body:** `{app_tid}`. Pure read — never
activates the instance. Returns a flat envelope `{result,
fuel_used_total, busy_ms_total, msgs_total, seq, timestamp}` — the
counters are top-level, not under `data`; a never-run or dead instance
reports zeros with `seq: -1`.

### Cross-app mail grants

A durable instance may address an instance in **another** app. That is
default-deny; the *recipient* app's Manager must grant the sender.

| Endpoint | Auth | Body |
|---|---|---|
| `POST /app/durable/mail-grant` | Manager on the **recipient** `app_tid` | `{app_tid, sender_app_tid, op_id?}` — idempotent (`created:false` on re-grant) |
| `POST /app/durable/mail-grant/revoke` | Manager on the recipient app | same shape; `{revoked: <count>}` |
| `POST /app/durable/mail-grant/list` | Manager on the recipient app | `{app_tid}` → `{grants:[{sender_app_tid, op_id, created_by, created_at}]}` |

Omitting `op_id` grants/revokes app-wide; revoking the app-wide grant
does not touch op-scoped ones. Self-grants are rejected.

### GET /ws/durable/subscribe

**Auth:** Reader on `app_tid`, checked before the upgrade. Requires
durable operators **and** projections to be available on your deployment —
otherwise `durable_disabled` / `projections_disabled`.

**Query:** `?app_tid=A&rk=<resource>%1F<key>` repeated (the separator is
`U+001F`), or the single-resource form
`?app_tid=A&resource=R&key=k1&key=k2`. Mixing the two forms is a bad
request. Max 16 `(resource, key)` pairs per socket, each ≤ 512 chars;
a per-app live-key quota answers **402** `proj_keys_quota`.

**Read-only stream.** Frames: `welcome`, then a `snapshot` per
subscribed pair, then a `delta` per change
(`{type, resource, key, instance_tid, seq, doc, ts}`), plus a periodic
`heartbeat` (its interval depends on the deployment, and some deployments
send none) listing `{resource, key, instance_tid, seq}` for every visible row,
as a missed-delta backstop. Rows are re-read under the caller's scope
filter on every delta, so a row that becomes invisible simply stops
arriving. Error frames carry `read_failed` (one pair could not be read;
the others continue) or `lagged`; anything the client sends is refused
with `read_only_stream`.

---

## Billing (provider-gated)

> **Provider-gated.** Payment providers are available only where they
> are set up; check `payment_providers` in `GET /billing/catalog`. Without
> one, the endpoints below still work: they
> record orders and return a pending order without a hosted checkout
> link. Treat "checkout succeeded" as "order recorded", not "payment
> taken".

### GET /billing/catalog

**Auth:** Anonymous. Returns active services and catalog-visible plans:

```json
{ "services": [ { "id": "...", "name": "...", "description": "...",
    "subject_kinds": ["app"],
    "plans": [ { "plan": "pro", "display_name": "Pro",
                 "price_cents": 1000, "currency": "USD",
                 "vat_rate_bps": 1000, "vat_cents": 100,
                 "total_cents": 1100,
                 "billing_period": "month",
                 "features": ["Up to 50 apps"],
                 "limits": {}, "display_order": 1,
                 "self_service": true, "is_default": false } ] } ],
  "money": { "currency": "USD", "minor_units": 2,
             "vat_rate_bps": 1000, "prices_include_vat": false },
  "payment_providers": [ { "id": "binance", "settles": true,
                           "hosted_checkout": true } ] }
```

**`features` is an ARRAY of strings, not an object.** It defaults to `[]`,
and the server answers `[]` again when a stored value cannot be read as JSON
— indexing it by key gets you `undefined` on every plan.
The entries are human-readable strings (for example
`["Up to 50 apps"]` on the `account` service's `pro` plan), but they
are free text that can change — treat them as display copy
you may map or override, never as flags.

**Two traps in the money block, and both produce a wrong price on screen
if you miss them.**

- **`prices_include_vat` is `false`.** `price_cents` is the pre-tax
  figure; VAT is added on top by the same function that computes the
  invoice, and the result is already on the plan as `vat_cents` and
  `total_cents`. **Render `total_cents`** — quoting `price_cents` to a
  customer under-states what they will be billed. VAT defaults to
  1000 bps (10 %) and the arithmetic is round-half-up integer maths, so
  the platform's number and yours will only agree if you take theirs.
- **`minor_units` is not always 2.** It is **0** for zero-decimal
  currencies (VND, JPY, KRW, CLP, ISK, PYG, RWF, UGX, VUV, XAF, XOF,
  XPF, KMF, DJF, GNF, BIF) and **3** for BHD, IQD, JOD, KWD, LYD, OMR
  and TND; everything else is 2. Format every `*_cents` figure as
  `value / 10 ** minor_units`. Dividing by 100 is wrong for 23 of the
  currencies the platform can use — on a VND deployment it
  renders a bill 100× too small.

The currency is chosen by the platform (three ASCII letters, **USD** by
default); read it from `money.currency`.

**`payment_providers` always lists every provider**, configured or not —
so the array is not a "what can I pay with" list on its own. `settles`
is the field that answers that: it is true only when the platform can verify
that provider's signed webhook, i.e. only then can a payment through it
be recognised at all. `hosted_checkout` says whether the provider will
return a ready-made payment page; only `binance` can ever report it
true. A provider with `settles: false` still accepts a checkout call —
you get a recorded order and no way to pay it.

### POST /billing/account

**Auth:** Authenticated — always the caller's own account.

**Response `data`:** `{apps_used, user_max_apps, current_plans,
current_subscriptions, model, effective_cap, apps_created_total,
remaining, refundable_on_delete}`.

**`user_max_apps` is not the cap the server enforces**, and reading it
alone is the mistake this endpoint was extended to stop. The enforced
pair is **`effective_cap` + `model`**:

- `model: "rights"` — the account is on the consumable model. The create
  gate compares `apps_created_total` against the **greater** of the
  rights the account bought and any `user_max_apps` an `account` service
  grant confers. So a service grant can raise the ceiling without ever
  touching the rights balance, which is exactly why `user_max_apps` on
  its own tells you nothing. `effective_cap` is computed by the same
  function the gate calls, so it is the number a 402 `quota_exceeded`
  will carry in `data.rights`. The license-tier cap does not enter it.
- `model: "plan"` — the legacy tier branch, where `effective_cap` is the
  tier's concurrent cap.

**The two numbers do not even measure the same thing.**
`app_create_rights` is a **lifetime** counter — deleting an app refunds
nothing — while `user_max_apps` is a **concurrent** cap, where deleting
an app frees a slot straight away. `refundable_on_delete` is the field
that tells a UI which sentence to show, and it matches the `data` block
on the [402 refusal](#post-appupdate) so both surfaces agree.

`current_plans` is a map `service_id → plan` of active user-subject
entitlements. `current_subscriptions` is a map
`service_id → {plan, status, current_period_end}` built from
*user-subject* subscriptions excluding `canceled` ones
(`suspended` is included). It is what lets a client warn a user before
they re-buy an account plan they already hold — see
[change-plan](#post-billingsubscriptionchange-plan) for why that
warning matters.

### POST /billing/checkout

**Auth:** **Owner** on `app_tid` for `subject_type: "app"` (the
default); Authenticated + verified email for `subject_type: "user"`.

**Body:** `{subject_type?, app_tid?, service_id, plan, provider?,
idem_key?}`.

**Response:** `{order_ref, amount_cents, currency, provider,
status:"pending"}`, plus provider-specific fields (a checkout URL / QR
payload) **only when that provider is configured**. `idem_key` is scoped
per subject; a replay adds `idempotent: true`. If a configured
hosted-checkout provider fails to create its order, the pending order is
dropped and the call answers HTTP 500 `internal` — retry it.

`currency` is **not** part of that conditional group: it is returned on
every checkout, configured provider or not, and it is returned on both
branches. On a fresh order it is the unit the order was recorded in; on
an idempotent replay it is read back **from the stored order**, not from
today's price sheet, so re-hitting a key after a currency change still
quotes what the customer was actually charged. `/billing/app-rights/checkout`
behaves the same way on both branches.

### POST /billing/subscription/preview-change

**Auth:** Owner on `app_tid`. **Body:** `{app_tid, service_id, plan}` —
the same body [change-plan](#post-billingsubscriptionchange-plan) takes.

**Read-only.** It opens no transaction and writes nothing, and it
refuses the same cases the apply refuses, so you can price a switch
before offering it.

**Response `data`:** `{service_id, from_plan, to_plan, cadence_change,
refund_cents, due_cents, new_period_end, net_cents, settlement,
currency, credit_balance, sufficient_credit, as_of}`.

`cadence_change` is a boolean — true when the switch also changes the
billing period. `net_cents` is signed: positive means the customer owes,
negative means they are owed. `settlement` is `"debit"` / `"credit"` /
`"none"`, derived from the sign of `net_cents`.

**`sufficient_credit` is the field that turns a 402 into a decision.**
It is `net_cents <= 0 || credit_balance >= net_cents` — that is, whether
the apply would go through. Check it and you can offer a top-up before
the customer meets `insufficient_credits`, instead of after.

### POST /billing/subscription/change-plan

**Auth:** Owner on `app_tid`. **Body:** `{app_tid, service_id, plan}`.

Prorates the switch and settles the difference against the app's credit
balance in one transaction. Returns `{old_plan, plan, net_cents,
currency, settlement: "debit"|"credit"|"none", current_period_end}`.
Insufficient balance → **402** `insufficient_credits`. Concurrent
changes are serialised: the later one applies against the new plan, or —
if it asked for the plan that is now current — gets HTTP 400
`bad_request` ("already on this plan"). `conflict` (HTTP 400) means the
app's entitlement no longer matches its subscription row; nothing was
charged.

> **Proration is app-subject only, and the silence around that costs
> money.** Both this endpoint and `/preview-change` hard-code
> `subject_type = "app"` and sit behind an app-Owner gate. There is no
> user-subject equivalent — none is missing by oversight, there simply
> is no door.
>
> So buying an **account** plan the user already holds has to go through
> [`/billing/checkout`](#post-billingcheckout), and that endpoint never
> looks for an existing subscription: it reads the user, the price and
> the idempotency key, and nothing else. Activation then upserts the
> row, replacing the plan at **full price** and **resetting the
> period** — whatever was left of the plan being replaced is forfeited,
> silently and with no refund line anywhere.
>
> A client cannot make the server prorate this. What it can do is
> *warn*: read `current_subscriptions` from
> [`/billing/account`](#post-billingaccount), and if the service is
> already held, say so before the button is pressed.

### POST /billing/history

**Auth:** Owner on `app_tid`. **Body:** `{app_tid}`. Returns
`{subscriptions, credit_balance, paid_orders:{subscription, credit},
invoices}` — `paid_orders.subscription`, `paid_orders.credit` and
`invoices` each hold the latest 20; `subscriptions` lists every row.

**A grant is not a subscription, and `subscriptions[]` carries both.**
The list combines the entitlements the app actually has with the billing
records that paid for them — an entry appears when either exists — so
each row is:

`{service_id, plan, status, billing_plan, billing_status,
current_period_end, provider, provider_ref, granted_by, updated_at,
source}`

- **`plan` / `status` are what is ENFORCED.** These are what the app is
  being served — except on a row that has a billing record but no
  entitlement, where they fall back to the billing values, which nothing
  enforces.
- **`billing_plan` / `billing_status` are what was CHARGED**, and they
  are `null` when nothing was. The two pairs **can disagree** — an app
  whose billing row says `pro` while its entitlement says `demo` is
  being served demo — and both are reported rather than reconciled,
  because reconciling them would hide the discrepancy you need to see.
- **`source`** is `"subscription"` when a billing row exists and
  `"grant"` when it does not. It is computed by the server, not guessed
  from which fields are populated.
- `current_period_end` falls back to a grant's `expires_at` when there
  is no billing period, and `granted_by` names who issued a grant.

**A plan can arrive by grant as well as by card.** A client that ignores
`source` will therefore offer "Cancel subscription" for a plan nobody
is paying for, on most of the rows it renders.

### Invoices

All Owner-gated on `app_tid`.

| Endpoint | Body | Notes |
|---|---|---|
| `POST /billing/invoice/issue` | `{app_tid, order_ref, vat_rate_bps?}` | idempotent per `order_ref`; VAT defaults to 10 % (1000 bps) |
| `POST /billing/invoice/get` | `{app_tid, invoice_no?}` or `{app_tid, order_ref?}` | |
| `POST /billing/invoice/pdf` | same | returns `application/pdf` bytes on success; a missing invoice or a refused caller answers HTTP 200 with a JSON `{result:false, code}` envelope, so check `Content-Type` before saving the body |
| `POST /billing/invoice/email` | `{app_tid, invoice_no?, order_ref?, resend?}` | `{result, emailed, email, invoice_no}` — see below |

`issue` also reports `e_invoice` — at the top level of the response,
beside `data`, not inside it. No tax-authority e-invoice connector
ships with the platform, so on a stock deployment that field is always
`"not_configured"`.

**`/billing/invoice/email` has six outcomes and two of them are
failures.** `email` is one of `"sent"`, `"not_configured"` (email sending is
unavailable on your deployment), `"no_owner_email"`, `"already_emailed"` (idempotent
no-op), `"send_failed"` or `"owner_email_unreadable"`. Four of those ride
in a **success** envelope (`result: true`), because "there was no mailer",
"the owner has no address" and "it had already gone" are all normal
answers. **The other two are not.** `send_failed`: the mailer refused the
message. `owner_email_unreadable`: the owner has an address on file and
the platform could not decrypt it — a platform-side fault, not a missing
address, so asking the owner to add one would not help. Either way the
receipt was not sent, and the reply is `result: false` with `code` equal
to the outcome, alongside the same `email` field. A client that only
reads `email` still works; one that reads `result` learns something it
previously could not.

Unlike the rest of this area, that response is **flat** —
`{result, emailed, email, invoice_no, timestamp}` with no `data`
wrapper, plus `code` and `msg` on the failure branch.

### Credits

| Endpoint | Auth | Body |
|---|---|---|
| `POST /billing/credits/packs` | Authenticated | none → what is buyable right now |
| `POST /billing/credits/checkout` | Owner on `app_tid` | `{app_tid, pack_id, provider?, idem_key?}` |
| `POST /billing/credits/balance` | Owner on `app_tid` | `{app_tid}` → `{balance}` |
| `POST /billing/credits/ledger` | Owner on `app_tid` | `{app_tid, before_id?, limit?}` |

#### POST /billing/credits/packs

**Auth:** signed in. No body is read at all — the handler takes no
payload. Returns `{packs:[{id, credits, price_cents, valid_from,
valid_to}], currency}`; `valid_to` is null for an open-ended offer.

Its sale-window predicate is the same one checkout applies, so **the
list is exactly the set checkout will accept** — a screen built from it
cannot offer a pack the server then refuses.

**An empty `packs` array is a real answer, not an error.** It means no
pack is on sale: credits are unbuyable and every checkout
answers `pack_not_buyable`.

#### POST /billing/credits/checkout

**Auth:** Owner on `app_tid`. **Body:** `{app_tid, pack_id, provider?,
idem_key?}`.

**The buyer no longer prices their own purchase.** `credit_amount`,
`amount_cents` and `currency` in the body are **ignored** — both the
quantity and the price come from the pack named by
`pack_id`, and
both are snapshotted onto the order, so a later price edit cannot
retro-change an order already placed. An unknown, inactive or
out-of-window pack is **400** `pack_not_buyable`.

> **`pack_id` is required and has no default, and an old client fails
> loudly on purpose.** A request still carrying the retired
> `{credit_amount, amount_cents}` body is rejected while the body is
> parsed — *before* the request is processed — rather than falling
> through to a default pack or to the caller's own price.
>
> That rejection is **not a platform envelope**. It is an
> **HTTP 422** with a `text/plain` body naming the missing `pack_id`
> field: no `result`, no `code`, no `msg`, no
> `timestamp`. It looks like no other error in this document, and a
> client that parses every response as JSON will fail on the parse
> rather than on the field. Handle a non-JSON 422 as "my request body is
> the wrong shape".

**Response `data`:** `{order_ref, credit_amount, amount_cents, pack_id,
currency, provider, status:"pending"}`.

**Replaying an `idem_key`** returns the same fields plus
`idempotent: true`; its `currency` is read back from the stored order,
as on the other checkouts.

#### POST /billing/credits/ledger

**Auth:** Owner on `app_tid`. **Body:** `{app_tid, before_id?, limit?}`
— `limit` clamps to 1..=200, default 50. Page backwards with
`before_id`.

**Response `data`:** `{entries:[{id, delta, reason, ref, balance_after,
created_at}], has_more}`.

- `delta` is signed. `reason` is **never null** — the server substitutes
  `"unknown"` rather than emit a hole — while `ref` *is* nullable.
- **`balance_after` is returned as stored, never recomputed.** It is the
  balance the platform recorded at the time of the entry, so a ledger
  that does not sum to the current balance is evidence of a real
  discrepancy rather than a rendering artefact. Do not "fix" it by
  re-accumulating `delta` client-side; that would hide exactly the fault
  the field exists to expose.
- `has_more` is a heuristic on the id floor, not a lookahead — it can
  read `true` on a page that turns out to be the last one. Treat an
  empty next page as the end.

### App-creation rights

| Endpoint | Auth | Body |
|---|---|---|
| `POST /billing/app-rights/packs` | Authenticated | none → `{packs:[{id, quantity, unit_price_cents, pack_total, valid_from, valid_to}], money:{currency, minor_units}, balance:{app_create_rights, apps_created_total, remaining}}` — `app_create_rights` and `remaining` are `null` on legacy accounts |
| `POST /billing/app-rights/checkout` | Authenticated + verified email | `{pack_id, idem_key?}`; an out-of-window pack → `pack_not_buyable` |

This balance is what `/app/update` spends when creating an app.

## Service entitlements

A parallel, token-based way to grant a capability without an ACL edit.

| Endpoint | Auth | Body | Returns |
|---|---|---|---|
| `POST /service/list` | Authenticated | `{}` — a JSON body is required to parse, its contents are ignored | `data` is a **bare array** of `{id, name, subject_kinds[], plans[]}` for active services |
| `POST /service/redeem` | Authenticated **plus** ownership of the subject: a `user`-subject token must be your own account; an `app`-subject token needs **Owner** on that app | `{token}` | `data: {service_id, plan, subject_type, subject_id}` |

On `/service/list`, `plans[]` is a sorted array of plan names (strings),
not plan objects — for prices and features use
[`/billing/catalog`](#get-billingcatalog).

**Both answer a missing session unusually.** Instead of the 401
`isSignout` envelope, they return **HTTP 200**
`{"isSignout": true, "result": false}` — note `result` is **false**
here, where the other wire-compat handlers send `true`. Branch on
`isSignout`, not on the status and not on `result`.

Redemption never trusts the identity inside the token — authorization is
re-derived from the authenticated caller. Codes:
`entitlement_token_not_configured` (entitlement tokens are not available
on your deployment), `entitlement_token_invalid`,
`entitlement_token_subject_mismatch`, `entitlement_subject_unsupported`,
`entitlement_plan_unknown`, `entitlement_token_unusable` (unknown,
already redeemed, or revoked).

Entitlement tokens are issued to you by the platform.

---

## License & platform info

### POST /license

**Auth:** Authenticated. Body: `{}` or `{app_tid}`. Returns
`{user, app, used, remaining}`: the user's license tier, a per-app
license — always present, the user's tier when no `app_tid` is given —
and headroom. Passing `app_tid` requires Reader on that app.

### POST /licenses/catalog

**Auth:** Anonymous. Body: `{target?: "app"|"user"|"all"}` (target
reserved for future use). Returns the catalog of visible license
tiers.

### POST /licenses/usage

**Auth:** Authenticated. Body: `{}`. Returns per-user + per-app usage
+ caps.

### POST /licenses/preview-upgrade

**Auth:** Authenticated.

**Body:** `{target: "user"|"app", requested_tier: "...", app_tid?}`
(`app_tid` required for `target == "app"`).

**Response data:** `{current:{...}, after:{...}, delta:{...}}` —
dry-run, nothing is written.

### POST /license/redeem

**Auth:** Authenticated. **Body:** `{token}`.

Redeems a signed license token issued by the platform. The token is
bound to one account — `claims.sub` must be the caller
(`license_token_subject_mismatch`). Redemption stamps the token used and
flips the account's tier in one transaction, so every existing quota
check picks the new tier up immediately.

**Codes:** `license_token_not_configured` (license tokens are not available
on your deployment), `license_token_expired`,
`license_token_invalid`, `license_token_subject_mismatch`,
`license_token_unknown`, `license_token_revoked`,
`license_token_already_redeemed`, `license_token_plan_unknown`,
`license_token_race`.

### POST /license/my-tokens

**Auth:** Authenticated. Lists the caller's own license tokens (max 50).

> Two token systems coexist: these HS256 **license tokens** (they change
> a *tier*) and the newer signed **entitlement tokens** used by
> [`/service/redeem`](#service-entitlements) (they grant a *service*).
> They use different crypto and different endpoints — don't mix them up.

### GET /platform/info

**Auth:** Anonymous — the sign-in page needs it before any cookie exists.

**Query:** `?app_tid=a-…` (optional) returns that app's own OAuth client
ids where it configured them, instead of the platform-wide ones.

**Response:**
```json
{ "test_subdomain_base":     "...",
  "google_client_id":        "...",
  "google_allowed_origins":  ["https://app.example.com"],
  "microsoft_client_id":     "...",
  "telegram_bot_username":   "...",
  "sso_authority_host":      "...",
  "google_redirect_ready":   false,
  "turnstile_enabled":       false,
  "turnstile_site_key":      null }
```

Every field except `google_allowed_origins`, `google_redirect_ready` and
`turnstile_enabled` may be `null` when it is not available on your deployment.
`google_redirect_ready` is always a boolean: `true` only when
`GET /auth/google/start` on the SSO authority can work (see above).
`google_allowed_origins` is always an array (possibly empty);
`turnstile_enabled` is always a boolean. Note the two Turnstile fields
are independent: `turnstile_enabled` can be `true` while
`turnstile_site_key` is `null`, and you cannot render the widget in that
state.

> **`google_allowed_origins` exists so a sign-in page can refuse to
> offer a button that will fail.** Google enforces its own per-client
> origin allowlist. A host that is not on it renders the Google button
> perfectly, reports itself ready, and then answers **403 on click** —
> the failure arrives from Google, not from tfl5, so no platform error
> code and no platform status will tell you about it. There is nothing
> the server can reject on your behalf.
>
> Use the list the way the platform's own sign-in page does: if it is
> non-empty and the current origin is not in it, mark Google
> **unavailable** and point the user at an origin that works, rather
> than rendering a button that 403s.
>
> The case that hits this hardest is multi-tenant test hosts. Every app
> gets `<app_tid>.<test_subdomain_base>`, which is a distinct origin per
> app and therefore needs to be covered by the allowlist —
> one entry per app: Google accepts no wildcard for JavaScript origins,
> and the list is compared by exact (normalised) equality.
>
> The values are normalised on the way out: lower-cased, trailing
> slashes stripped, empties dropped. Compare against a
> similarly-normalised origin. And note the array is forced **empty**
> when you passed an `app_tid` whose app brought its own
> `google_client_id` — the platform list does not apply to somebody
> else's OAuth client, so an empty array there means "not applicable",
> not "no restriction".

---

## Platform-served browser assets

The platform serves the browser libraries a published page needs, from
its own origin. Nothing here needs auth.

### GET /_tfl5/vendor/:file

Third-party browser libraries, **served by the platform itself** —
compiled into the binary, not fetched from a CDN at runtime.

This is why it exists: a CDN is a third party on the critical path of
code running inside your origin. It can serve a different build than the
one your code expects, drop a pinned version, go dark, and see every one of your visitors'
IP addresses. Because the bytes ship inside the same artifact as the
code that references them, a deploy can never land new code against
stale assets, and a rollback takes both back together.

**Consequences you can rely on:**
- **A published tenant page that contains a chart loads Apache ECharts
  from `/_tfl5/vendor/echarts-<version>.min.js`. There is no CDN request
  and no external `script-src` needed.**
- The path is host-independent — the same absolute URL resolves on every
  bound domain, which is what a published page needs since it cannot
  know which origin it was published on.
- The version is in the filename, so responses carry a one-year
  immutable cache header; a version bump changes the URL.
- Lookup is an exact match against a fixed table — no filesystem is
  touched, and an unknown name is a bare 404 that never echoes input.

**What is served.** A fixed, versioned set — currently Apache ECharts
(charts), a QR-code renderer, MSAL (Microsoft sign-in) and CodeMirror 5
with a few language modes. Filenames carry the version
(`echarts-6.1.0.min.js`, `codemirror-5.65.16.css`, …), so read the exact
name from the page the platform generates rather than hard-coding one:
a version bump changes the URL by design. Requesting a name that is not
in the set is a 404 — this route can only ever serve what the build
shipped.

Three provider widgets are deliberately **not** self-hosted, because they
only work when loaded from the provider's own origin: Google Identity
Services, the Telegram login widget and Cloudflare Turnstile (the bot
check).

### GET /sdk.js · /sdk.mjs · /sdk-ui.js · /sdk-ui.mjs

The browser build of the JavaScript SDK, also baked into the binary, so
`/sdk.js` always matches the SDK version the running build was made
from. `/sdk.js` is a classic script that defines `window.TFL5`;
`/sdk.mjs` is the ESM build. The `-ui` pair is a small optional DOM
helper (`window.tfl5ui` / named ESM exports) kept separate so the core
stays DOM-free. Served as JavaScript with a short (5-minute) cache so a
deploy is picked up promptly.

### POST /security/csp-report

**Auth:** Anonymous — browsers post these without credentials. Always
answers **204 No Content**, so nothing appears in the user's console,
and records an audit event. The body is read as JSON whatever the content
type, so a classic `report-uri` report (`application/csp-report`) and the
Reporting API's `application/reports+json` are both recorded with their
content. A body that is not JSON is recorded with its size only, one over
16 KiB with the reason it was not read; reports past a per-IP cap are
dropped. The answer is 204 in every case.

---

## Error codes

Every error carries `result: false`, `msg` and `code`:
```json
{ "result": false, "msg": "...", "code": "..." }
```
`timestamp` is present only on handler-authored envelopes and on the
402 / 409 / 413 refusals. The exception is `unauthorized`, which is
`{ "isSignout": true, "result": true, "code": "unauthorized" }` — no
`msg`, and `result` is `true` (see [Conventions](#conventions)).

The `code` values below are grouped by the two mechanisms that produce
them, because the mechanism determines the HTTP status.

**A. Platform error variants** — a fixed status per variant:

| `code` | HTTP | Meaning |
|---|---|---|
| `not_found`      | 200 | the addressed row does not exist (or you may not see it) |
| `access_denied`  | 200 | signed in, not permitted |
| `unauthorized`   | 401\* | no/expired session; body carries `isSignout` |
| `bad_request`    | 400\*\* | generic rejection |
| `rate_limit_exceeded` | 429 | + `Retry-After` header |
| `internal`       | 500 | server fault; the real cause is never echoed |

\* 200 on some deployments.
\*\* 200 on some deployments —
this also applies to every specific code in group B below that is marked
**400**. Likewise, the **402 / 409 / 413** rows in group B (except
`insufficient_credits` and `proj_keys_quota`) may be answered 200 on
some deployments. Statuses a handler builds by hand (for
example the webhook `malformed`) are never flattened.

**B. Specific codes.** Most ride on the bad-request variant and are
therefore **HTTP 400**; the rest are handler-authored HTTP 200 envelopes
(`{result:false, msg, code}`) or a dedicated status.

| `code` | HTTP | Where it comes from |
|---------------------------------|------|---------------------|
| `auth_invalid_credentials`      | 200  | `/login` failure — the same message for a wrong username and a wrong password |
| `validation_invalid`            | 200 / 400 | 200 on `/reg` (missing fields / bot-check fail) and `/user/email/*`; 400 on the resource, license, billing and member validation paths |
| `validation_password_short`     | 400  | `/reg` password < 6 chars |
| `validation_username_taken`     | 200  | `/reg` duplicate username |
| `validation_email_taken`        | 200  | `/reg` or `/user/email/add` — address already known |
| `validation_email_primary`      | 200  | `/user/email/remove` on the primary address |
| `validation_email_unverified`   | 200  | `/user/email/promote-primary` on an unverified address |
| `email_not_verified`            | 400  | owner-only email gate on a write |
| `has_password` / `totp_required`| 200  | `/user/set-password` (`totp_required` also on `/user/data/erase`) |
| `password_required` / `owns_apps` / `no_pending_erasure` | 200 | `/user/data/erase*` |
| `twofa_not_enrolled` / `twofa_not_confirmed` / `twofa_invalid` | 200 | `/user/2fa/*` |
| `twofa_already_confirmed`       | 400  | `/user/2fa/enroll` while 2FA is already on |
| `twofa_locked`                  | 429  | `/user/2fa/verify` after 5 failures in 15 min |
| `quota_exceeded`                | **402** | `/app/update` create — the account's app allowance is spent. `data.cap` is `app_create_rights` (`{rights, created, remaining, refundable_on_delete:false}`) or `user_max_apps` (`{max, used, refundable_on_delete:true}`) |
| `app_update_no_acl_fields` / `app_update_no_nested_acls` | 400 | ACL fields sent to `/app/update` |
| `acl_array_too_large`           | 200  | ACL array over 5000 entries |
| `unknown_acl_bucket`            | 200  | `/app/acl/set` · `/revoke` bad bucket name. **Not raised by `/app/acl/bulk-import`** — there an unknown key is silently dropped and the call answers `result:true`; verify with `/app/acl/list` |
| `acl_token_unknown`             | 200  | an ACL entry that names nobody — no user, role or group resolves it. Carries `unknown[]` listing the offenders. Only entries the call **adds** are checked, so an array already holding historical junk still saves; `G_author` and empty strings are skipped |
| `user_not_found`                | 200  | `/app/member/set-direct-grants` **granting** to a tid/username that does not exist. Revokes deliberately skip the check, so a deleted account's access can still be stripped |
| `query_too_short`               | 200  | `/app/member/search` with fewer than 2 characters after trimming |
| `owner_protected`               | **409** | `/app/member/remove` on the app author — a state to change (transfer ownership), not a permission to be granted |
| `config_patch_empty` / `config_too_large` | 400 / 413 | `/app/config/patch` |
| `quota_app_max_storage`         | 400  | app or owner storage cap — `/app/file/upload` · `/save` **and `/app/f3/upload`**, which charges ciphertext bytes. One code for both caps; only `msg` says which |
| `file_write_shadowed_by_snapshot` | 409 / — | `/app/file/upload` · `/save` · `/del` · `/rename` writing to `release` while a site snapshot is live. Normally a `warnings[]` entry on a **successful** call; a 409 refusal on deployments that refuse such writes |
| `file_extension_not_allowed`    | 400  | upload/save — extension not on the allowlist |
| `file_too_large`                | 400 / 200 | one code, several caps: **400** on a write over that endpoint's own cap — 50 MiB (52,428,800 B) on `/app/file/upload` · `/save` · `/app/site/put` · a bundle entry, 100 MiB on `/app/f3/upload`, 20 MiB on `/app/doc/import*`, and the WASM module cap — and on `/app/site/get` · `/blob` reads over 50 MiB; **200** on `/app/file/get` over 10 MiB (10,485,760 B). Read the cap from `msg`, never assume one |
| `upload_request_too_large`      | 400  | the whole HTTP body exceeded its layer — 100 MiB (104,857,600 B) on `/app/file/upload`, 52 MiB (54,525,952 B) on `/app/bundle/upload`. No individual file broke its own cap |
| `folder_not_empty`              | 200  | `/app/file/del` without `recursive: true`; carries `item_count` |
| `pii_aggregate_only`            | 400  | aggregate-scope caller reading an individual row |
| `bundle_version_invalid` / `bundle_version_exists` / `bundle_version_not_found` / `bundle_no_previous` / `bundle_invalid_zip` / `bundle_too_many_entries` / `bundle_too_large` / `bundle_decompress_failed` | 400 | `/app/bundle/*` |
| `bundle_is_live` / `bundle_is_rollback_target` / `bundle_not_found` / `app_not_found` | 400 | `/app/bundle/delete` — the version is serving, is the rollback target, or does not exist (`app_not_found` also on `/app/bundle/unpublish`) |
| `draft_disk_missing` / `no_previous_release` | 200 | `/app/release` `/rollback` guards |
| `resource_not_found`            | 200  | bad `resource_tid` / `resource_ma` |
| `resource_referenced_by_link`   | 400  | `/app/resource/del` — a live `link`/`multilink` field points at it |
| `resource_not_deleted`          | **409** | `/app/resource/orphan-drop` on a live resource — soft-delete it first |
| `field_validation_failed`       | 400  | a schema validator rejected the value |
| `link_resource_not_found` / `link_target_not_found` | 400 | a `link`/`multilink` value points nowhere |
| `hook_validation_failed`        | 400  | a declared `require_fields` hook rejected the payload |
| `hook_invalid_shape`            | 400  | resource create/update — bad `hooks[]` entry |
| `hook_reject`                   | 400  | a JS code hook called `ctx.reject(...)` |
| `wasm_rejected` / `wasm_limit_exceeded` / `wasm_module_invalid` / `wasm_version_exists` / `wasm_version_not_found` / `wasm_op_id_invalid` / `wasm_version_invalid` | 400 | WASM operators |
| `where_invalid_key` / `where_too_many_keys` / `where_empty_array` / `where_invalid_array_value` / `where_null_value` / `cannot_filter_encrypted_field` / `cannot_filter_nested` / `cannot_filter_pii_field` | 400 | `/app/doc/list` filter |
| `offset_too_deep` / `cursor_invalid` | 400 | `/app/doc/list` paging |
| `batch_too_large` / `batch_empty` | 400 | `/app/doc/create-batch` · `/app/doc/create-many` |
| `many_item_invalid` / `many_op_invalid` / `many_op_unknown` / `me_not_one` / `tz_offset_invalid` / `patch_sensitive_field` / `patch_scope_column` / `many_update_wrong_resource` | 400 | `/app/doc/create-many` |
| `derive_refused` / `derive_locked` / `derive_changed_by_hook` / `derive_path_unsupported` / `derive_batch_conflict` / `derive_none` / `derive_input_required` / `derive_input_invalid` (+ `field`) | 400 | resource `derive` fields — resource save · doc create / update / create-many / derive |
| `write_check` / `write_check_refused` (+ `field`) | 400 | field `checks` — resource save · every doc write path |
| `match_on_required` / `match_on_too_many_keys` / `match_on_invalid_key` / `match_on_invalid_value` / `match_on_data_mismatch` / `match_on_ambiguous` | 400 | `/app/doc/upsert` |
| `csv_invalid` / `xlsx_invalid` / `xlsx_empty` / `mapping_invalid` / `import_too_large` | 400 | `/app/doc/import*` |
| `scope_not_configured`          | 400  | scope enforced but the resource has no `field_map` entry |
| `scope_field_map_invalid` / `scope_bindings_invalid` / `scope_bindings_patch_invalid` / `scope_bindings_patch_invalid_value` | 400 | `/app/scope/set` |
| `scope_form_required` / `scope_room_required` | 400 | scoped caller browsing across forms/rooms |
| `share_not_found`               | 200  | `/app/share/revoke` — already gone |
| `share_needs_full_access`       | 400  | `/app/share/create` — you read the doc masked or only in aggregate |
| `signed_url_expired`            | 410  | `GET /_signed/:token` past TTL |
| `signed_url_invalid`            | 403  | `GET /_signed/:token` bad signature |
| `public_form_not_configured` / `public_form_unknown_field` / `public_form_field_required` / `public_form_field_too_long` / `public_form_field_invalid_email` / `public_form_too_many_fields` / `public_form_rate_limited` / `public_form_quota_full` / `public_form_schema_invalid` / `public_form_scope_attrs_invalid` | 400 | public forms |
| `chat_room_required` / `chat_room_level_invalid` / `chat_room_scope_attrs_invalid` | 400 | chat room config |
| `email_dkim_not_configured`     | 400  | `/app/email/send` — the `from_domain` you named has no DKIM key on this app (or you named none and the app has no key at all) |
| `email_invalid_recipient`       | 400  | `/app/email/send` — a `to[]` entry is not a valid address |
| `domain_quota_reached`          | **402** | `/app/domain/preview` · `/add` — the app's domain cap is spent. A hard status on purpose: answering 200 here let an automated pipeline read "fine" and go on to make a DNS change that could never work |
| `quota_reached`                 | 200  | `/app/domain/preview` · `/add` — a *delegation* grant's `max_subs` is spent, not the app's own cap. Remediable by asking the parent owner. On `/app/domain/request` the same condition degrades to a 400 `bad_request` and this code is dropped |
| `private_needs_request`         | 200  | `/app/domain/preview` · `/add` under a `private` parent with no whitelist entry — the entry point to [bind requests](#bind-requests-asking-a-parent-owner-for-permission) |
| `license_tier_required`         | 200 / 400 | the app's tier is too low for the operator (integration) — 200 on `/app/integrations/enable`, 400 on WASM activate/dispatch |
| `tier_not_found` / `bad_target` / `missing_app_tid` | 200 | `/licenses/preview-upgrade` |
| `license_token_*`               | 200  | `/license/redeem` — see that endpoint |
| `entitlement_token_*` / `entitlement_plan_unknown` / `entitlement_subject_unsupported` | 200 | `/service/redeem` |
| `insufficient_credits`          | 402  | credit-settled plan change |
| `pack_not_buyable` / `conflict` | 400  | billing |
| `durable_disabled` / `projections_disabled` | 200 | durable subsystem unavailable on your deployment |
| `instance_busy` / `wrong_cell` / `wrong_cell_needs_idem` / `cell_forward_failed` / `instance_quota` / `tick_deadline` | 200 | durable message delivery |
| `proj_keys_quota`               | 402  | `/ws/durable/subscribe` key quota |
| `token_scope_denied`            | 403  | a service token whose `scopes` do not cover the request path; `data:{path, scopes}` |
| `token_scope_unavailable`       | 503  | the scope gate could not read the token's scopes — fail-closed, retry |
| `twofa_required`                | 403  | a call to one of the [`/admin/*` routes an app can call](#admin-routes-an-app-can-call) from a session whose user has confirmed 2FA but has no fresh step-up |
| `service_draining`              | 503  | the service is temporarily unavailable (for example during maintenance) — retry after the `Retry-After` delay |

Match on `code`, not on `msg` — messages are reworded and localised, and
some are Vietnamese.

---

## `/admin/*` routes an app can call

These gate on an app you name in the body, so an app Manager (or
Designer, where noted) can call them for their own app:

| Route | Gate |
|---|---|
| `/admin/public-form/list` | Manager on the target `app_tid` |
| `/admin/public-form/set-config` | Designer on the target `app_tid` |
| `/admin/public-form/get-config` | Designer on the target `app_tid` |
| `/admin/chat/{list-messages,delete-message}` | Manager on the target `app_tid` |
| `/admin/chat/set-room-config` | Designer on the target `app_tid` |
| `/admin/chat/get-room-config` | Designer on the target `app_tid` |
