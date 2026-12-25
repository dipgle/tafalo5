# tfl5 Authorization Model

> Companion to [app-builder-guide.md](app-builder-guide.md). This is the
> SINGLE source of truth for how authorization works on tfl5. Every
> endpoint enforces the rules here.
>
> If you're tempted to add a new column for permission, **stop and read
> this doc** — the existing 6-array model handles every case the
> platform supports today.

---

## 1. TL;DR

**Authorization on tfl5 is FOUR layers that AND together.** Every doc
read/write must pass ALL *applicable* layers — any single layer can deny.
"Applicable" is load-bearing: see the banner below the diagram.

```
L1  App-level ACL       — 5 levels on the app (§2–§4)
        ↓  AND
L2  Resource-type ACL   — arrays on the resource definition (§6)
        ↓  AND
L3  Per-row / per-doc ACL — arrays on the doc/file (§5)
        ↓  AND
L4  Row-level scope      — field-based fencing (§7, opt-in)
```

On `/app/doc/update`, `/app/doc/del` and the update branch of
`/app/doc/upsert` a caller edits a doc only if L1 **and** L2 **and** L3
**and** L4 all say yes (`/app/doc/acl-set` runs L1, L3 and L4 — not L2).
Emptiness is permissive: an empty L2/L3 array inherits the layer above;
L4 is off unless the app opts in. `noaccess` and the scope filter never
*grant* — they only subtract.

🚨 **L3 applies to doc reads — since the 2026-11-17 server build.** `/app/doc/list`, `/app/doc/get`,
`/app/doc/aggregate`, rollup values and an operator's host query now evaluate the doc row's own
`readers` / `editors` / `deletable` / `noaccess` arrays, with the same rule writes use (§5). Before that
build they did **not**: a caller in a row's `noaccess` still read it. Two consequences to design for:
a row naming **anyone** in `editors` / `readers` / `deletable` is readable **only** by them (plus, unless
`noaccess` names them, the doc's author) — `editors: [bob]` alone hides the row from every other Reader,
**the app owner and Managers included** since the 2026-12-17 build (next banner); and `noaccess` now hides
the row. This is the single most important thing on this page; §5 has the detail.

🚨 **No role passes a row's own lock — since the 2026-12-17 server build (R3).** The app owner and Managers
used to bypass a doc row's, a file row's and a resource definition's own `editors` / `readers` / `deletable` /
`noaccess`. They no longer do: a row whose arrays name somebody binds the owner and Managers exactly as it binds
an Editor. A row whose arrays are **empty** still inherits the app level, where owner and Managers keep their
level. Their way in to a locked row is to **name themselves** in its ACL: `/app/doc/acl-set` and
`/app/file/acl-set` require app-level Manager and do **not** require access to the row; every `/app/doc/acl-set`
is written to the audit log as `doc.acl_set` (who, which row, the four arrays), regardless of the resource's
`audit_writes`. A resource definition's lock is reached the same way, through `/app/resource/update` (Manager).
The **creator of a resource definition** no longer passes its lock either.

🚨 **Only the app owner or a Manager sets a row's ACL when creating it — since the 2026-12-17 server build
(R4).** `/app/doc/create`, every item of `/app/doc/batch` and `/app/doc/upsert` (both branches) refuse a
non-empty `editors` / `readers` / `deletable` / `noaccess` from anybody else: HTTP 400,
`{"result": false, "code": "acl_at_create_manager_only", "field": "<array>"}`. The request is refused, not trimmed — a caller that sent a lock
must not believe the row is fenced when it is not. Omitted or empty arrays are fine; set the ACL afterwards
through a Manager — or, for every new row of a table, let a Manager configure the resource's **`row_acl_default`**
(since 2026-12-17): the server stamps it onto each new row, `$author` standing for the creator
([api-reference](api-reference.md#row_acl_default--the-acl-every-new-row-of-a-resource-gets-since-2026-12-17)).

🚨 **A row's `author` only records who created it — since the 2026-12-16 server build.** On doc rows and file
rows alike the author no longer edits, deletes, renames, restores, re-sets the ACL or passes `noaccess` on the
strength of having created the row: those need `editors` / `deletable` (or app owner/Manager when the row's
arrays are empty — see R3 above), like anyone else.
The one thing kept: a doc's author still READS their own row (unless its `noaccess` names them). With
`deletable` empty, only the app owner and Managers delete. Before that build the author passed all of these.

⚠ **Not every path runs every layer.** Design with this list in hand:

| Path | Layers it does **not** run |
|---|---|
| `/app/doc/derive` and a `lookup` filled on create — the **source** rows | L3, L4 — the server computes the value; the caller receives only the picked value, never the source row |
| `/app/doc/acl-set` | L2 |
| `/app/share/claim` (anonymous link) | L1–L4 — the token is the grant |
| `GET /public/:app_tid/:resource_ma/:public_code` (anonymous read by code) | L1–L4 — the resource's `sharing` switch is the only gate; fields declared in `pii_fields` are withheld ([api-reference](api-reference.md#public-read-by-code)) |
| `/app/f3/*` (encrypted attachments) | L2, L4 |
| `POST /ingest/:source_tid` (signed sources) | L2, L4 and validators. Since 2026-12-15 the resource's **hooks do run** here (`ctx.via == "ingest"`) |

The practical rule: per-doc and per-file arrays stop an app Editor on
`update`, on `upsert` when it updates an existing row, on `del` and on
`acl-set`, and a file row's own arrays stop them on an overwrite through
`/app/file/upload` / `save`. Since 2026-11-17 they also fence reads (§5); the
paths in the table above skip the layers listed there.

- 5 permission levels: `Owner > Manager > Designer > Editor > Reader`
- Each row that has ACL has 4-7 arrays of **tokens**: `managers`,
  `designers`, `editors`, `readers`, `deletable`, `noaccess`
  (and `authors` on resources)
- A **token** can be a `user_tid` (`u-…`), a username, a bracketed role
  token (`[r-…]`), or a group tid (`g-…`, plus the reserved `G_author`)
  — see §3
- `noaccess` is a hard veto, and **who bypasses it depends on which layer's
  array you mean** — the two answers are different, so name the layer:
  - **App-level `noaccess`** (on the app): **only the app author**
    bypasses it. The author short-circuits before anything else; the veto is
    then tested *before* the level arrays, so **a Manager listed in both
    `managers` and `noaccess` is DENIED** (§4). App-level `noaccess` *can* lock
    out a Manager — that is its job.
  - **Row-level and resource-level `noaccess`** (on a doc row, a file row, or
    the resource definition): **nobody bypasses it** since the 2026-12-17 build
    (R3) — not the app author, not app Managers, not the row's or resource's
    own `author`. Before that build the app author and Managers did (ACL-audit
    F9, now reversed). An owner or Manager locked out of a row gets back in by
    rewriting its ACL through `/app/doc/acl-set` / `/app/file/acl-set`, which
    leaves an audit record for the doc case.
  - Net: a *row's* `noaccess` does hide data from an admin — but not
    irrevocably, since the admin may rewrite the row's ACL, on the record. At
    the app level only the app author is unlockoutable.
- Per-doc and per-file ACL stack ON TOP of app-level ACL. Empty
  per-row ACL = inherit app-level.
- The resource-type ACL (L2) and row-level scope (L4) are the two layers
  that let you fence *categories* of data and *individual rows by field*
  without exploding role tokens.

**These four layers govern tenant data (`/app/*`).** Machine callers (service
tokens, signed sources) authenticate differently before landing in the same
four layers. When you design an app, the four layers are what you reason about.

---

## 2. The 5 permission levels

```
Owner   ───  only the app author can act
Manager ───  author OR in managers
Designer ──  author OR managers OR designers
Editor  ───  author OR managers OR designers OR editors
Reader  ───  author OR managers OR designers OR editors OR readers
```

The hierarchy is strictly **inclusive upward**: a Manager satisfies
every endpoint that requires Reader or Editor or Designer.

**Email verification gate — much narrower than it looks.** A write-class
level (Manager / Designer / Editor) requires a verified email
**only when the caller is the app's `author`**. The reasoning: if you are
not the author, you reached write-class through an explicit ACL grant — the
owner already vouched for you — so you are exempt. Two places are stricter:
F3 attachment upload, edit and delete (the doc-bound F3 routes) require a
verified email from **any** non-Reader caller who has an email on record, and
`/app/domain/request` plus `/app/domain/delegations/received` require one from
any caller who has an email on record. Three more carve-outs:

- **Reader is always exempt** (browse + account recovery).
- **Users with no email on record are exempt entirely** — phone-OTP and
  VNeID sign-ups have no inbox to verify into, and would otherwise be
  permanently locked out of every write.
- **Doc CRUD skips the gate altogether.** `/app/doc/*` uses the no-email
  variant of the permission check by product decision; files and app
  creation still enforce it.

App *creation* is gated separately, so a brand-new unverified user still
cannot bootstrap their own first app — only act on apps shared with them.
When the gate does fire, the failure carries `code: "email_not_verified"`.

### Mapping levels to endpoints (typical)

| Operation | Required level |
|---|---|
| Read app list / get app / read resources, docs, files | Reader |
| Create / update doc, upload file | Editor (or per-row override) |
| Reading the membership plane — `/app/member/{list,search,get}`; also `/app/scope/get`, `/app/domain/list` | **Designer** |
| Define resource; **all role work** — `/app/roles/list`, `/app/role/{create,edit,del}`, `/app/member/set-roles`; **binding a custom domain** — `/app/domain/{preview,add,verify}`; **every grant** (since 2026-12-17, R2) — `/app/invite-user`, `/app/member/remove`, `/app/scope/set`, `/app/doc/acl-set`, `/app/file/acl-set` | **Manager** |
| ACL writes — `/app/acl-set`, `/app/acl/*`, `/app/member/set-direct-grants` | **floor, raised by the bucket touched** — see §10 |
| Delete app, **un**bind a domain (`/app/domain/del`), transfer ownership; **appointing a manager** | Owner |

**Don't compute this table client-side — ask the server.** `/app/get` returns
`my_level`, one of `"owner"`, `"manager"`, `"designer"`, `"editor"`, `"reader"`,
decided by walking the *same* function every gate calls. It exists because a
client **cannot** answer "what may this caller do" from the ACL arrays alone:
those hold role and group tokens the server has to resolve, so a front-end that
tries ends up maintaining a second, wrong ladder — for example a screen that
fetches Manager-only data for every viewer, or one that offers an Owner-only
action to a Manager. Branch your UI on `my_level`, not on array arithmetic.

**Why all role work is Manager, and not the Editor it looks like.** A role
tid can itself sit in the app's `managers`, so handing out role editing hands
out manager appointment by proxy — gated at Designer (its prior value), a
Designer could assign a Manager-conferring role to itself. That is why
`/app/member/set-roles` carries the same Manager bar as `/app/role/*`. Roles
never confer Owner (author-only), so Manager is the correct bar and not a
higher one. This is a rule people try to "fix" back down to Editor; don't.

**Binding a domain is Manager; UNbinding is Owner.** `/app/domain/add` and
`/app/domain/verify` moved down to Manager on 2026-08-17 (verify is just the
second half of binding — a re-check of the DNS on a domain that is already
there), while `/app/domain/del` deliberately stayed at Owner. The asymmetry is
the point: a Manager can put the app on a hostname, only the owner can take a
live public site off the air. If you read "domains are Owner-only" anywhere, it
is describing the pre-2026-08-17 shape.

**The domain-DELEGATION surface splits on a different question, and three of its
routes take no app permission at all.** Delegation is where one app lets another
app bind a sub of its hostname, so the split is *"am I using the app I
administer"* vs *"am I handing my hostname to somebody else's app"*:

| Routes | Gate |
|---|---|
| `/app/domain/request` — ask an owner for a sub | **Manager** (using your own app), plus a verified email if you have one on record |
| `/app/domain/{mode,label-rules,get-config,whitelist/*,subs-of-parent,requests/received,request/approve,request/deny,delegation/test-pattern}` | **Owner** of the parent app, **plus** the parent domain row must actually belong to that app |
| `/app/domain/reclaim-sub` | **Owner of the parent DOMAIN** — see below; the `admin_app_tid` you pass is not the thing being authorised |
| `/app/domain/delegations/received`, `/app/domain/requests/mine`, `/app/domain/request/cancel` | **no app-level permission — session identity only** |

Both Owner rows stay Owner deliberately even though `add`/`verify`/`request`
moved to Manager: approving, denying, reclaiming or opening a parent up all hand
*this* app's hostname to a *different* app, which is giving an asset away rather
than using the app you administer — not the same act, so not the same gate. On
the grouped row the second condition matters as much as the first: the parent
row's `app_tid` must equal the `app_tid` you authorised against, so you cannot
spoof a parent by passing somebody else's domain string.

⚠ **`/app/domain/reclaim-sub` is the one whose gate is easy to misread.** It
takes an `admin_app_tid` and asks Owner on it — but that call exists only to
resolve *who you are* and run the email-verified gate. The authorisation that
actually decides the request is separate: the **strict** parent of the sub you
named is looked up, and its owner must be you. So the app you name is your own,
not the parent's, and holding Owner on some app of yours grants nothing here.
(The lookup is deliberately *strict*-suffix: using a plain longest-suffix match
would let the sub stand in as its own parent and compare you against the sub's
owner instead of the parent's.)

⚠ **Read the last row correctly: those routes are not "ungated", they are
SELF-SCOPED.** None of the three takes an `app_tid`, because they answer "what
can *I* do" rather than "what is this app configured to do", so there is no app to
gate against. `requests/mine` and `request/cancel` are fenced by the caller's own
identity — the listing returns only requests the caller made, and
`cancel` only touches a request that is both yours and still `pending`, answering
`not_found` otherwise (so it is not an existence oracle for other people's
requests). `delegations/received` returns the caller's own grants **plus every
public-mode parent domain on the platform**, with its label rules — that part is
platform-wide by design, not fenced by identity — and it requires a verified
email from a caller who has one on record. **Do not extend
that pattern to a route that does take an `app_tid`** — there, session identity
alone would be a missing gate rather than a scoped one.

**Designer READS the membership plane; every grant is a Manager's** (since 2026-12-17, R2:
«Owner appoints Managers, Managers hand out every other grant»). Designer gates every read of who has access
(`/app/member/{list,search,get}`), `/app/scope/get` and `/app/domain/list`. Writing any of it — inviting,
removing a member, re-drawing a scope block, granting any ACL bucket at app, doc or file level — takes Manager
(`managers` itself takes Owner). Before that build a Designer granted `editors` / `readers` / `deletable` /
`noaccess`, invited, removed members and set scope bindings; a screen that offered those controls to a Designer
must now hide them — branch on `my_level`.

---

## 3. Tokens — the things you put in ACL arrays

A "token" is a string entry in one of the ACL arrays. The array is
deliberately heterogeneous — it mixes four kinds of identifier:

| Form | Storage shape | Meaning |
|---|---|---|
| **user tid** | `u-<uuid>` (raw) | One specific user. |
| **username** | `<name>` (raw) | Whoever currently holds that username. Matches, but see the warning below. |
| **role token** | `[r-<uuid>]` — **bracketed** | Any user in that role's `members` array. |
| **group tid** | `g-<uuid>` (raw), or the reserved literal `G_author` | Members of a platform group. `G_author` is the synthetic "any authenticated caller" group and cannot be created or deleted. |

Note the shapes: tids are **hyphenated** (`u-`, `r-`, `g-`, `d-`, `f-`),
not underscored. Examples in this document use readable placeholders like
`u_alice` for legibility; real values are UUID-based.

**Why roles — and only roles — are bracketed.** Brackets are not
cosmetic and not a template placeholder: they prevent a
username-vs-role-tid collision. Usernames are sanitised on the way in with
`[` and `]` stripped, so a username can never equal `[r-…]`. Without the
brackets, someone could register the username `r-<known role tid>` and
match that role's grants through the username slot of their permission
set.

**You usually don't have to add the brackets yourself — on the dedicated ACL
endpoints.** These endpoints wrap a raw `r-…` on the way in and drop blank
entries:

| Layer | Endpoints |
|---|---|
| App | `/app/acl-set`, `/app/acl/set`, `/app/acl/revoke`, `/app/acl/bulk-import` |
| Resource (L2) | `/app/resource/create`, `/app/resource/update` |
| Per-row (L3) | `/app/file/acl-set`, `/app/doc/acl-set` |

The last two were the stragglers: until they adopted the rule, a raw `r-…`
posted to them was stored verbatim, authorised **nobody**, and still answered
`result: true`. They now wrap it for you, as the other endpoints in the table do.

⚠ **The ACL arrays accepted inline by `/app/doc/create`, `/app/doc/create-batch`,
`/app/doc/update` and `/app/doc/upsert` are stored verbatim** — no wrapping, no
blank-dropping. A raw `r-…` sent there grants nobody and still answers
`result: true`. Wrap role tids as `[r-…]` yourself on those paths, or set the ACL
through `/app/doc/acl-set` afterwards.

⚠ **Of the two per-row endpoints, only `/app/file/acl-set` echoes the STORED
arrays back** (so do the four app-level writers above). It returns what it
wrote — a raw `r-…` comes back wrapped, a blank entry is gone — so the response
is a usable confirmation. `/app/doc/acl-set` returns only `{tid, acl_updated:
true}`: it normalises just the same, but tells you nothing about what it kept.
Re-read the doc if you need to know.

The bracketed form is the canonical storage shape, and it is what you will see
when you read an ACL back. If you write to an ACL array through some other
path, wrap it yourself — an unbracketed role tid matches nothing.

**On the app layer, an entry that names nobody is refused by name.** Three
routes run this check — `/app/acl-set`, `/app/acl/set` and
`/app/acl/bulk-import` — and answer `code: "acl_token_unknown"`, with the
offending entries listed both in `msg` and in a machine-readable `unknown`
array. It exists because a mistyped username (for example in the wrong case)
would otherwise be accepted, stored verbatim and answer `result: true`, and the
person it was meant for would open an empty dashboard. Three properties
matter when you build against it:

- **Only entries the call ADDS are checked.** An array at rest may carry
  historical junk, and refusing today's `readers` edit because `managers` still
  holds a stale token from years ago would punish the wrong person. (This is
  also why `/app/acl/revoke` doesn't run it — a revoke adds nothing.)
- `G_author` and blank entries are skipped — the first is synthetic, the second
  is dropped by normalisation anyway.
- It answers "does this string name anybody at all", **not** "may you see them".
  A caller who can edit an app's ACL can already enumerate its members, so
  nothing is leaked; equally, don't use it as a username-existence oracle,
  because it only ever echoes back tokens the caller just typed.

⚠ **The other layers do NOT run it.** `/app/file/acl-set`, `/app/doc/acl-set`
and `/app/resource/{create,update}` normalise brackets but do **not** verify that
an entry resolves to anybody: a mistyped username in a per-doc `readers` array is
stored, grants nothing, and answers `result: true`. `/app/member/set-direct-grants`
has its own, narrower check — it validates that the single `user_tid` exists
(`code: "user_not_found"`) and only when the call is *granting*, because a revoke
has to keep working against a tid that no longer resolves. So: validate your
principals before writing an L2/L3 array, or read the row back and compare.

⚠ **Prefer `user_tid` over username.** Both match, but usernames are
mutable (`/user/username/change`). A username sitting in an ACL array
follows whoever holds that username *next*, not the person you meant to
grant. Tids never change.

### When a user makes a request, their effective permission set is:

```
perms = [
  for each role they're in:    "[<role-tid>]",   # bracketed
  for each group they're in:   "<group-tid>",    # raw
  their username,
  their user_tid,
]
```

The check `any_match(acl_array, perms)` returns true if any element
appears in both. That's it — no complex graph traversal, no implicit
inheritance.

---

## 4. The decision algorithm (app-level)

When a route requires a given level on an app:

```
1. Resolve the caller. NOT cookie-only: the session `_token` cookie or an
   `Authorization: Bearer <service token>` both land here. No valid
   identity → Unauthorized.
2. Build the caller's permission set (§3): roles, groups, username, user tid.
3. Re-check the user live: no such user, or banned → Unauthorized.
   (A ban takes effect at once.)
4. Load the app's author and its ACL arrays: managers, designers, editors,
   readers, deletable, noaccess.
5. If the app doesn't exist → AccessDenied
6. Normalize tids (legacy `u_<hex>` folds to canonical `u-<hex>` — see the
   precondition below; it is narrower than it looks)
7. Decide:
   a. If caller.user_tid == row.author → PASS (owner bypass)
   b. If level == Owner → DENY (only author passes Owner)
   c. If any token in row.noaccess matches caller.perms → DENY
   d. Test against the level's allowed arrays:
      - Manager: managers
      - Designer: managers OR designers
      - Editor:   managers OR designers OR editors
      - Reader:   managers OR designers OR editors OR readers
      If any match → PASS
8. Email gate — only when level != Reader AND caller IS the author (§2)
```

**Owner bypass.** The author always passes — including the `noaccess`
check. This is the lockout protection: even if a malicious co-manager
adds the author to `noaccess`, the author can still administer the app.

**noaccess wins over everything except author — the author is the ONLY
app-level bypass.** Being in `managers` is not one. Even a Manager listed in
both `managers` AND `noaccess` is denied, because step 7c runs before the level
arrays in 7d: the author short-circuits at 7a, everyone else meets the veto
first. This ordering is **reversed at the row and resource levels** (§5, §6),
where app Managers *do* bypass the veto (a row's own author no longer does) — which is why
§1 states the two layers separately. If you find a sentence saying app Managers
bypass `noaccess` without naming a layer, it is wrong at L1; fix it rather than
reconciling it.

**The `u_` → `u-` fold has a precondition.** It fires only when the remainder
after `u_` is **at least 8 characters and every character is a hex digit or a
dash**. `u_3f2a…` folds; `u_legacy_<uuid>` does **not**, because the letters in
`legacy_` are not hex, and neither does a short ad-hoc username like `u_alice`.
That is deliberate — the rule has to separate the handful of genuinely legacy
tids from ordinary usernames that merely start with `u_`.

The platform matches both spellings of a user tid when it evaluates a caller
against an ACL, including in listing calls such as `/app/list` and in
`/app/member/remove`: a grant — and, importantly, a `noaccess` entry — written
in either spelling takes effect. Prefer the canonical `u-…` spelling when you
write tokens yourself.

### An ACL denial is HTTP 200 — but that is no longer true of every refusal

**`code` is the field to branch on** — not the status, and not `result` alone
(see the ⚠ under the table). The line now falls here:

| Refusal | Status | `result` | `code` |
|---|---|---|---|
| ACL denial (`AccessDenied`) | **200** | `false` | `access_denied` |
| Missing row (`NotFound`) | **200** | `false` | `not_found` |
| Business refusal (`Refused`) — e.g. removing the author | its real status (**409** here) | `false` | endpoint-specific |
| Validation (`BadRequest`) | **400** | `false` | `bad_request` or a specific code |
| Service-token off-scope (§14) | **403** | `false` | `token_scope_denied` |
| Scope lookup unavailable (§14) | **503** | `false` | `token_scope_unavailable` |
| Rate limit | **429** | `false` | `rate_limit_exceeded` |
| Not authenticated (`Unauthorized`) | **401** | ⚠ `true` | `unauthorized` |

🚨 **The last row is the one that bites.** An unauthenticated refusal carries
`result: **true**` together with `isSignout: true` — the legacy SDK contract
pairs those to drive a silent re-auth rather than a failure surface. So
`if (r.result) { /* success */ }` treats "you are not logged in" as success.
Check `isSignout` (or the status) before you trust `result`.

On some deployments the `400`, `401` and business-refusal statuses are returned
as `200` instead. Which means you cannot rely on the status *either way*: the same
refusal may arrive as `200`. The `code` is the only field stable across both
configurations. (See README → Quirks.)

---

## 5. Per-row ACL — docs + files

Some rows (docs, files) carry their own ACL arrays. These layer on
top of app-level:

**For docs:** `editors`, `readers`, `deletable`,
`noaccess` + `author`. Docs have **no** `managers` or `designers`
array.

**For files:** `managers`, `editors`, `readers`,
`deletable`, `noaccess` + `author`.

### 🚨 Where this layer actually runs

| Path | Per-doc ACL evaluated? |
|---|---|
| `/app/doc/list` | Yes (Reader), since 2026-11-17 — in the query, so `total` and paging count only rows the caller may read |
| `/app/doc/get` | Yes (Reader), since 2026-11-17 — a refused row answers `access_denied` |
| `/app/doc/aggregate`, rollup values on list/get, operator host query (`query`) | Yes (Reader), since 2026-11-17 — rows the caller may not read are not counted |
| `/app/doc/update` | Yes (Editor). Its body also accepts `editors` / `readers` / `deletable` / `noaccess`, but only from the app owner/Manager (the doc's author too, until 2026-12-16) — anyone else sending one of them gets `access_denied` and nothing is written (the same rule as `acl-set`) |
| `/app/doc/upsert` | Yes on the update branch (Editor on the matched row — its `noaccess` and an explicit `editors` list apply, as on `update`). The create branch has no row to check; since 2026-12-17 any ACL array in the body needs the app owner/Manager on both branches (§1, R4) |
| `/app/doc/del` | Yes (Editor **plus** a `deletable` cross-check) |
| `/app/doc/acl-set` | **No, since 2026-12-17** — app-level Manager (the owner passes it) plus L4 scope; the row's own arrays are not asked, because this is how an owner/Manager reaches a locked row (§1, R3). Every call is audited as `doc.acl_set`. Before: Editor on the row, then app owner/Manager (the doc's author too, until 2026-12-16) |
| `/app/share/create` | Yes (Editor on the doc being shared) — plus, since 2026-10-10, L2 (Editor on the resource) and L4 (the row in scope, at PII level Full unless `fields` leaves the PII out) |
| `/app/file/list`, `get`, `sign-url`, `del`, `rename`, `restore` | Yes |
| `/app/file/upload`, `/app/file/save` onto an existing path | Yes, since 2026-10-10 — Editor on the existing file row's own arrays, then scope (until then: app Editor + scope only) |
| `/app/f3/{upload,download,list,delete,edit}` | Yes |
| `/app/f3/{grant,revoke,access-log,grants}` | No — app-level only (Editor for grant/revoke, Manager for the two reads) |

Read paths run L1 + L2 + L3 + L4. **Until the 2026-11-17 server build they skipped L3**, so a user in a
doc's `noaccess` could still read it; an app that relied on that (e.g. `editors` set only to limit who
edits) now hides those rows from everyone not named. Changing a doc's ACL arrays takes the app
owner/Manager, on `/app/doc/acl-set` and on `/app/doc/update` alike (the doc's author too, until 2026-12-16).

**Deleting a file** (`/app/file/del`, and `rename` / `restore`, which use the same gate) takes a `deletable`
member; with `deletable` empty, the app owner/Manager (a non-empty `deletable` binds them too since 2026-12-17)
— NOT the file's author (2026-12-16; from 2026-11-17 the author passed).
An upload carries no ACL arrays, so an Editor cannot remove a file they just uploaded (e.g. after the
`/app/doc/create` it was for was refused) unless the app puts them in `deletable` or a Manager cleans up.
The file row's `noaccess` vetoes; a recursive folder delete still checks every child.

### Decision order for per-doc / per-file (on the paths that do run it):

```
1. Caller must pass app-level Reader check (gates probing).
2. (removed 2026-12-17, R3) — the app owner/Managers used to PASS here.
3. If row.noaccess matches caller.perms → DENY (hard veto) — everyone:
   the row's author (since 2026-12-16), the app owner/Managers (since 2026-12-17).
3b. DOC rows, Reader only: if caller == row.author → PASS (a creator sees
   what they created). The author gets nothing at Editor or for delete.
4. If row has ANY non-empty explicit editors/readers/deletable array:
   - Reader: row.editors OR row.readers OR row.deletable
   - Editor: row.editors
   - Manager/Designer/Owner at row level → DENY (not meaningful here)
5. If row has NO explicit ACL → inherit: Reader passes (already proven
   at step 1); other levels re-run the app-level decision — where the app
   owner/Managers keep their level. Delete with `deletable` empty: app
   owner/Managers only.
```

⚠ **No role skips steps 3–4** (since 2026-12-17, R3): the app owner and Managers meet `noaccess` and an explicit
array like anyone else; a row's `author` has since 2026-11-17 (files) / 2026-12-16 (docs). A Manager who must
reach a locked row names themselves in it through `/app/doc/acl-set` / `/app/file/acl-set` — on the record.

#### File rows — the three gates, and worked cases (2026-11-17)

After the app-level gate (Reader to see, Editor to write or delete), a FILE row is judged in this order:

| Action | 1 · app owner / Manager | 2 · row `noaccess` matches | 3 · file `author` | 4 · row ACL all empty | 5 · otherwise |
|---|---|---|---|---|---|
| see (`list`, `get`, `sign-url`) | *no special rule* (since 2026-12-17) | refused | *no special rule* | pass (inherits) | in `managers` / `editors` / `readers` / `deletable` |
| overwrite (`upload` / `save` onto the path) | *no special rule* (since 2026-12-17) | refused | *no special rule* (since 2026-12-16) | pass (any app Editor) | in `managers` / `editors` |
| delete · rename · restore (`del`, `rename`, `restore`) | pass only when `deletable` is empty | refused | *no special rule* (since 2026-12-16) | owner / Manager only | in `deletable` |

Set the arrays with `POST /app/file/acl-set {app_tid, path, managers?, editors?, readers?, deletable?, noaccess?}`.
Tokens: a user tid (`u-…`), a role (`[r-…]`) or a group (`g-…`) — `G_author` is NOT matched on a file row (it is
not among a caller's app tokens), so it cannot stand for «everyone» here. In every
case below `u-nv` uploaded the file (its author), `[r-nv]` is the staff role, `u-ql` an app Manager.

1. **Just uploaded, nothing set** (`{}`) — every app Reader sees it; every app Editor (`u-nv` among them) may
   overwrite; only the owner and `u-ql` may delete. This is a form's photo before anyone decides about it.
2. **Only staff see it** — `{"readers": ["[r-nv]"]}`. Callers outside `[r-nv]` no longer see it — the owner and
   `u-ql` included, since 2026-12-17. Overwrite now needs `managers` / `editors` (empty here) ⇒ nobody, until a
   Manager adds a name with `acl-set`. Delete: `deletable` is empty ⇒ the owner / `u-ql`.
   ⚠ The author has no SEE rule on a file: if `u-nv` is not in `[r-nv]`, add `"u-nv"` to `readers`, or they stop
   seeing their own file.
3. **Someone else may delete it** — `{"deletable": ["u-ke-toan"]}`: `u-ke-toan` deletes; seeing follows rule 5
   (`deletable` also sees).
4. **Someone else may replace it** — `{"editors": ["u-ky-thuat"]}`: `u-ky-thuat` overwrites (the author only if
   listed too); app
   Editors not listed no longer do; `u-ky-thuat` does NOT delete (needs `deletable`). Any non-empty array also
   narrows SEEING to the people listed (rule 5) — add `readers` for everyone else who must still see it.
5. **Secret file, named managers only** — `{"managers": ["u-ql"], "noaccess": ["u-nv"]}`: the non-empty
   `managers` hides it from everyone not listed (rule 5), and `noaccess` shuts out its author too (step 2) — only
   `u-ql` sees and replaces it (other app Managers and the owner do not, since 2026-12-17); with `deletable` empty
   the owner and app Managers delete it. Do not use `noaccess` to «protect» an ordinary file: it removes seeing too.
6. **The author only** — `{"readers": ["u-nv"]}` (no `noaccess`): others — app Managers included, since
   2026-12-17 — do not see it; `u-nv` sees
   (in `readers`) but neither overwrites nor deletes — add `"u-nv"` to `editors` / `deletable` for that.
7. **A photo the author must see but no longer delete or replace** (e.g. after the reading it belongs to was
   verified) — `{"readers": ["u-nv"]}`, case 6. (Before 2026-12-16 this was not expressible: the author passed
   delete and overwrite.)

Docs (rows) differ in one place: a DOC row's author still SEES it (step 3b) — after the `noaccess` veto.

⚠ **There is no row-level bypass any more (2026-12-17, R3 — reverses ACL-audit F9).** A row's `noaccess` does
hide it from the app owner and Managers. Recovery is not lost, it moved: the owner/a Manager rewrites the row's
ACL with `/app/doc/acl-set` (no row access needed, always audited) or `/app/file/acl-set`. The row's author has
no part in either (2026-12-16).

**Key insight:** **empty per-row ACL means inherit**, not "deny." A doc
with all four arrays empty is visible to anyone with app-level Reader.

**Per-row ACL can GRANT additional write access.** A doc with `editors:
[u_bob]` makes Bob an editor even if Bob is only an app-level Reader.
Since 2026-12-17 only the app owner/a Manager writes those arrays — at create time too (§1, R4).
This is the row-scoping mechanism for fine-grained delegation.

**Per-row `noaccess` restricts reads and writes** (reads since 2026-11-17). A doc with
`noaccess: [u_carol]` blocks Carol from `/app/doc/update`, `/app/doc/del`,
from `/app/doc/upsert` overwriting the row when `match_on` finds it, and
hides it from her `list` / `get` / `aggregate`.

**An explicit array also limits who READS.** A doc with only `editors: [u_bob]` is read by Bob and the
author — not by other app Readers, nor (since 2026-12-17) by the app owner/Managers. To let everyone read and only Bob edit,
leave the row's arrays empty and grant Bob at L1/L2 instead, or list the readers in `readers`.

**Email gate at row level.** The row-level check has its own email gate for
non-Reader levels, but every `/app/doc/*` endpoint uses the no-email
variant, so in practice it only fires on the F3 file paths.

---

## 6. Resource-level ACL — gating a KIND of data (L2)

The per-row ACL in §5 answers *"who can touch THIS record."* The
resource-level ACL answers the coarser question *"who can touch THIS
KIND of record at all"* — it gates the `/app/doc/*` HTTP ops listed below
(every one except `acl-set` and `import-preview`) on a resource **type**
before the request ever reaches an individual row.

A resource definition carries the same ACL-array shape as an app and
docs:

```
author
editors      ← enforced by the doc gate
readers      ← enforced by the doc gate
deletable    ← enforced by the doc gate
noaccess     ← enforced by the doc gate (hard veto)
managers     ← stored + returned, NOT used by the doc gate*
designers    ← stored + returned, NOT used by the doc gate*
authors      ← stored + returned, NOT used by the doc gate*
```

\* **Accuracy note.** The doc-op gate reads and enforces only
`author`, `editors`, `readers`, `deletable`, `noaccess`. The
`managers` / `designers` / `authors` arrays are stored
and echoed back by `/app/resource/get`, but at Manager/Designer level
the gate returns deny — so they do not currently grant doc access on
their own. Rely on `editors` / `readers` / `deletable` to fence a resource —
since 2026-12-17 they bind the app owner, Managers and the resource's creator
too (no bypass, step 2 below). Don't design around
the resource's `managers` as a doc gate; it isn't wired as one today.

### How it's enforced

On every doc op the handler calls, in order:

```
app-level check (Reader|Editor)     ← L1
  → resource ACL check (resource, level)  ← L2
    → row scope filter                    ← L4
```

The L2 call sits between the app-level check and the row scope filter.
It is wired on the `/app/doc/*` HTTP paths below, and — since 2026-10-10 —
on a WASM operator's `host_mutate` create/update (Editor) as well as its
`host_query` (Reader). It is **not** run by `/app/share/claim`, the
anonymous `GET /public/…` read by code, `/app/f3/*` or `/ingest` — see the
table in §1.

| Doc op | L2 level asked |
|---|---|
| `/app/doc/list` | Reader |
| `/app/doc/get` | Reader |
| `/app/doc/create` | Editor |
| `/app/doc/create-batch` | Editor |
| `/app/doc/upsert` | Editor |
| `/app/doc/import` | Editor |
| `/app/doc/update` | Editor |
| `/app/doc/del` | Editor |

Note `/app/doc/acl-set` is the one doc endpoint that does **not** consult
L2. And the `deletable` cross-check on delete happens at the **doc** layer
(§5), not here — L2 asks plain `Editor` for a delete, which consults
the resource's `editors` only.

Decision inside the resource ACL check:

```
1. If the resource doesn't exist → NotFound (not a deny).
2. (removed 2026-12-17, R3 + R4) — the resource's `author` and the app
   owner/Managers used to PASS here. They now meet steps 3–5 like anyone;
   to reach a locked resource a Manager names themselves in its ACL with
   `/app/resource/update`.
3. If resource.noaccess matches caller.perms → DENY.
4. If resource has NO explicit editors/readers/deletable → PASS
   (empty = permissive; inherit the app-level + per-row decision).
5. Else AND-gate the caller into the level's array:
   - Reader: editors OR readers OR deletable
   - Editor: editors
   - Manager / Designer / Owner: DENY
```

**Empty = inherit, not deny** — same rule as per-row (§5). A resource
with all positive arrays empty is fully governed by L1 + L3 + L4, so
existing resources keep behaving exactly as before until you opt in by
populating an array.

**Deny is quiet on `list`, loud on `get`.** When L2 denies a `list`, the
endpoint returns the same empty-success envelope as a zero-row page — no
existence leak. `get` and every write instead return `access_denied`. Don't
assume the whole read surface is existence-safe; only `list` is.

### Setting + reading the resource ACL

- **Read:** `POST /app/resource/get { app_tid, tid }` returns the arrays
  in `data.{editors,readers,deletable,noaccess,managers,designers,authors,author}`.
  The endpoint itself is Reader-gated, but the ACL arrays are only
  populated for an owner/manager caller; a mere Reader gets the schema
  with every array `[]` (not a denial).
- **Set:** the arrays are written through `/app/resource/create` and
  `/app/resource/update`, both Manager-gated, and both accepting exactly
  four fields: `readers`, `editors`, `noaccess`, `deletable`. There is **no
  write surface at all** for `managers` / `designers` / `authors` — another
  reason not to design around them.
  - On **update**, omitted = preserve, `[]` = clear.
  - On **create** there is nothing to preserve: an omitted array is created
    empty, i.e. permissive.
  - Role tids are bracket-wrapped (`[r-…]`) on the way in.
- There is **no** `/app/resource/acl-set` endpoint — use create/update.

### Resource-ACL vs per-row ACL — when to use which

| | Resource-level (L2) | Per-row (L3) |
|---|---|---|
| Scope | a whole resource **type** | one doc/file **record** |
| Question | "who can touch this KIND of data" | "who can touch THIS record" |
| Typical use | lock a `salary` resource to HR; open a `notice` resource to all | grant Bob edit on one specific doc |
| Lives on | the resource definition | the doc or file |

Use L2 to draw the broad boundary (only HR reads any `salary` doc),
then L3 to carve exceptions within what L2 already allows. They AND
together — L2 can only *narrow*, never widen, what L3 also permits.

A rollup field on resource A that aggregates resource B's rows counts only
the B rows the caller's own `/app/doc/list` of B would return: L2 on B (at
Reader), then the caller's scope on B. A caller B's ACL excludes gets the
empty aggregate (0, or `null` for avg/min/max). Before 2026-10-10 a rollup
aggregated every B row regardless of the caller's access to B.

⚠ **L2 does not reach attachments.** F3 attachments on a doc in a fenced
resource are gated by the doc's own ACL (L3) on upload/download/list/edit/
delete, not by L2 — fence them with per-doc `readers` / `noaccess`.

---

## 7. Row-level scope — field fencing (L4)

Scope is the fourth and innermost layer. Instead of putting a role
token on **every row** (the §11 approach), you declare — once, in the
app config — *which column* carries the tenancy value and *which values*
each user is allowed to see. The server then AND-s the predicate
`row's column ∈ caller's allowed set` directly into the query.

You configure it purely with **data** — two keys in the app's scope
configuration, no schema change and no new code:

- **`field_map`** — per resource, which column maps to which scope tier
  (e.g. `"deal": { "S": "company_id", "O": "owner_id" }`).
- **`bindings`** — per user, which scope code + values they hold
  (e.g. `"u-alice": [{ "scope": "S", "params": { "S": "acme" } }]`).

The engine is **domain-neutral**: the scope codes are just letters
(`W`/`S`/`C` = a 3-level widest→narrowest hierarchy, `M` = multi at the
narrow tier, `O` = own-records, `G` = global, `N` = none). A CRM reads
`S` as "company"; a school reads `S` as "school". Multi-role users get
their bindings UNION'd (OR).

**Read vs write.** On `/app/doc/list` the predicate is applied as part of the
query (the row's scope column must be in the allowed set). On
`/app/doc/{get,create,update,del}` it's evaluated against the
row's indexed data. A user with no matching binding lists **zero rows**
— a silent, existence-safe empty page.

**Activation (all three must be true to enforce):**

1. Scope enforcement is available and enabled on your deployment — where it
   isn't, scope is bypassed entirely (ships dark by default).
2. Per-app opt-in — the scope `field_map` is present **and non-empty**.
3. The requested resource has an entry in `field_map`; if it doesn't,
   the request is default-denied (`scope_not_configured`, 400).

For an app that hasn't opted in, L4 is a no-op and only L1–L3 apply.

### Scope vs role-tokens (§11) — both valid

| | Role-token per row (§11) | Scope (L4) |
|---|---|---|
| Grant lives on | each doc's ACL array | one `bindings` map in app config |
| "User sees rows where field X = their value" | one role + one token per distinct value, on every row | one `field_map` entry + one binding per user |
| Membership change | edit role members | edit one binding |
| Best when | small, discrete grants; ad-hoc sharing | many rows partitioned by a stable field (tenant / owner / org unit) |

Scope scales better precisely when the number of distinct values is
large: you avoid minting a role and stamping a token onto every row.
Role tokens remain the right tool for small, explicit, per-doc grants.

> This section only **introduces** scope. The full model — every scope
> code, the generic-vs-legacy keys, and the worked CRM + school examples
> — lives in **[scope.md](scope.md)**. Don't reimplement the spec here.

---

## 8. Roles — the indirection that makes scaling work

A role is a named, mutable list of `user_tid`s, scoped per-app.

```
POST /app/role/create
{ "app_tid": "a_xxx",
  "name": "homeroom_teacher_class_7A",
  "description": "...",
  "members": ["u_teacher1", "u_teacher2"] }
→ { tid: "r_homeroom7a", ... }

POST /app/role/edit
{ "app_tid": "a_xxx", "tid": "r_homeroom7a",
  "members": ["u_teacher1", "u_teacher2", "u_teacher3"] }    ← replaces full list

POST /app/role/del
{ "app_tid": "a_xxx", "tid": "r_homeroom7a" }
```

`/app/role/del` deletes the role and strips its bracketed token from every ACL
array on **the app and its files**.

⚠ **The cleanup does not reach docs or resources.** A deleted role's
token stays in the per-doc and per-resource `editors`, `readers`, `deletable`
and `noaccess` arrays indefinitely. It grants
nothing — role tids are fresh UUIDs, so recreating a role with the same
*name* produces a different tid and cannot silently re-grant — but two
things follow that you should plan for:

1. **Audits get noisy.** Stale `[r-…]` tokens look like live grants when
   someone reads an ACL back. If you delete roles, sweep your own docs.
2. **Revocation is not uniform.** "Delete the role" fully revokes at the
   app and file layers, and revokes L2/L3 grants only in the sense that the
   token now matches nobody. To revoke *deliberately*, prefer emptying the
   role's `members` via `/app/role/edit` — that takes effect everywhere at
   once, because membership is what the permission set is built from.

### Why roles matter

Putting a `[r-<uuid>]` token in an ACL array is the **only** scalable
authorization pattern at tenant scale:

- ❌ **Don't** put thousands of individual `user_tid`s in `readers`
  — array grows linearly and every membership change is N updates.
  The bulk app-level setters (`/app/acl-set`, `/app/acl/set`,
  `/app/acl/bulk-import`) and role create/edit refuse more than 5000
  entries; the one-at-a-time `/app/member/*` grants and per-doc, per-file
  and resource arrays have no cap, which makes them easier to bloat.
- ✅ **Do** put one `[r-<uuid>]` token in `readers` + manage role
  members via `/app/role/edit` — O(1) per ACL row, and it revokes
  everywhere at once (§8).

**School example:** think one role per (school × class × year). When a
teacher moves classes, update one role membership, not every attendance
row.

---

## 9. The lock-out guard — protecting Owner

Protections built into tfl5 endpoints:

**App owner can never be locked out.**
- The app author bypasses `noaccess` at every layer.
- Ownership changes only through an ownership offer: the Owner files it
  with `/app/transfer-ownership` (and can withdraw it with `/cancel`), and
  nothing changes until the named recipient accepts it
  (`/app/transfer-ownership/accept`) within 7 days.
  `/app/update` cannot touch it: it rejects the six ACL arrays with
  `app_update_no_acl_fields` and the `acls` blob with
  `app_update_no_nested_acls`. No other path hands ownership to a different
  live person.

**Only the app's AUTHOR appoints managers — but one route bypasses that.**
- The app's `managers` array is priced at **Owner** in the shared ladder, and every
  ACL-writing route asks that ladder (§10). So a non-author cannot add or
  remove a manager through `/app/acl-set` or any `/app/acl/*` endpoint at
  all: the request is refused at the gate, before the lock-out guard below
  is even consulted.
- ⛔ **`/app/member/remove` is the exception, and it is a wide one.** It
  strips the target from **all seven** app ACL arrays — `managers`,
  `designers`, `developers`, `editors`, `readers`, `deletable`, `noaccess`
  — plus every role's members list in the app, in one call, with **no**
  lock-out guard applied. Its floor is **Manager** (since 2026-12-17, R2;
  Designer before), raised by the target's highest standing — held
  directly or through a role — on the §10 ladder: removing someone in
  `managers` costs **Owner** (since 2026-09-27, WP-11).
- **Read that as: a Manager can evict anyone below Manager** in a single
  call — and the same call also clears that person's `noaccess` veto and
  every role membership they hold in the app. Evicting a Manager is the
  author's.
- Asking to remove the **author** answers **409** with
  `code: "owner_protected"` — "Cannot remove the app author. Transfer
  ownership first." Both spellings of the author's tid are checked, so
  naming them in the legacy `u_<uuid>` form does not slip past the guard.

**The lock-out guard — three checks, and it is now the second line.**
`/app/acl-set`, `/app/acl/set`, `/app/acl/revoke` and `/app/acl/bulk-import`
all run it. A non-author caller cannot **(a)** remove *themselves* from
`managers`, **(b)** add *themselves* to `noaccess`, or **(c)** remove the
*author* from `managers`.

- (a) and (b) are evaluated against the caller's **full** permission set,
  so you can't dodge them by holding your grant through a role.
- (c) is a **delta** check — "you did not remove the owner", not "the owner
  is present". An author may legitimately not sit in `managers` at all
  (being the author is enough), and a presence check would then reject
  every Manager's edit to an unrelated bucket. It matches by **substring**,
  because entries reach storage either raw or bracket-wrapped depending on
  which path wrote them. The message is "You can't remove the app owner's
  manager access".
- The author is exempt from all three — Owner retains ultimate control.

⚠ **The guard is now defence-in-depth, not the wall.** Since `managers`
became Owner-gated, a non-author cannot reach that bucket in the first
place. The guard stays as a second check behind the per-route gates.

⚠ **`/app/member/*` guards differently.** `set-direct-grants` prices the
level it demands by the array being touched — the same ladder as §10, so
`managers` requires Owner and every other array (including `noaccess`)
requires Manager (since 2026-12-17; `editors` / `readers` / `deletable` /
`noaccess` were Designer before). It does **not** run the self-lockout
guard, so a Manager can put another Manager — or themselves — into
`noaccess` through it. Prefer `/app/acl/*` for ACL
editing when you want the guard.

---

## 10. ACL patching endpoints

### App-level
```
POST /app/acl-set
{ "app_tid": "a_xxx",
  "managers": ["u-<uuid>", "[r-<uuid>]"],        ← optional; omit = preserve
  "designers": [...],
  "editors": [...],
  "readers": [...],
  "deletable": [...],
  "noaccess": [...] }
```

Omit a field to preserve. Pass an empty array `[]` to clear.

**Manager is the FLOOR, not the gate.** Every route that writes these
arrays asks one shared ladder, and the requirement is
`strictest(endpoint floor, ladder(buckets touched))`:

| Bucket touched | Level the ladder prices it at |
|---|---|
| `managers` | **Owner** — i.e. the app author and nobody else |
| `designers`, `developers`\*, `editors`, `readers`, `deletable`, `noaccess` | **Manager** (since 2026-12-17, R2 «Owner appoints Managers, Managers hand out every other grant»; the last four were Designer before) |
| *(no bucket touched)* | Manager, the same fallback as a single bucket |

Touching a high-privilege array is itself a high-privilege act, so the
requirement follows the **bucket**, not the endpoint — in either direction,
granting or revoking. A payload that touches `managers` therefore demands
Owner no matter how much Manager you hold; a payload that touches only
`readers` still demands Manager *here*, because Manager is this endpoint's
own floor and `strictest` never lowers a bar. Lock-out guard applies (§9).

\* **`developers` is retired from the ACL surface — but not from every route,
so don't call it gone.** The app's `developers` array still exists and the
ladder above still prices it, yet the permission check **never consults it**:
an entry there grants nothing at any level. Nor can you get one there through
this family — `/app/acl/{set,revoke}` refuse the bucket name outright
(`unknown_acl_bucket`), `/app/acl/bulk-import` and `/app/acl-set` ignore the
field (an older client still sending it has it silently dropped), and
`/app/get` doesn't return it. **One route still writes it:**
`/app/member/set-direct-grants` accepts `developers` as a grant key and will
happily put somebody in an array nothing consults. Treat a populated `developers` array as historical residue, not as a
grant, and don't build a screen that offers it.

### App-level, incrementally

`/app/acl-set` replaces each array you send as a whole (omitted arrays are
preserved), so adding one token means read-splice-write of the full array —
awkward for an admin UI and racy. Four incremental endpoints exist, all with **Manager as their
floor** — and on the three that WRITE, the same bucket ladder raising it
(above). The three writers share the same bracket-normalisation and the same
lock-out guard; the two that can make an array *grow* (`set`, `bulk-import`)
also share the 5000-entry cap (`acl_array_too_large` past it) and the
unknown-entry refusal (`acl_token_unknown`). `revoke` skips both, because a
removal cannot overflow a cap and adds nothing to check. `set` and `revoke`
name their bucket in the body, so an unrecognised one answers
`unknown_acl_bucket`; `bulk-import` takes a typed `grants` object instead, so an
unrecognised key there is **silently dropped** rather than refused — check your
spelling, because the call answers `result: true` having ignored it:

```
POST /app/acl/list          { app_tid }                     → the six arrays
POST /app/acl/set           { app_tid, bucket, members }     ← replace ONE bucket
POST /app/acl/revoke        { app_tid, bucket, member }      ← remove one principal
POST /app/acl/bulk-import   { app_tid, ... }                 ← several buckets at once
POST /app/role/list-for-user { app_tid, user_tid }           ← Manager OR self
```

🚨 **The two multi-bucket endpoints differ in WHEN the raise fires.** This
is the trap that bites hardest, because the symptom points nowhere near the
cause:

| Endpoint | Prices the… | Re-posting an **unchanged** `managers` array |
|---|---|---|
| `/app/acl-set` | **CHANGE** | free — Manager is enough |
| `/app/acl/bulk-import` | **PRESENCE** | demands **Owner** |

`/app/acl-set` compares incoming against current as **sets, after
normalisation** — order, duplicates and the two `u_`/`u-` spellings all
carry no meaning in an ACL array — so a re-save that alters nothing asks
for nothing extra. `/app/acl/bulk-import` asks only whether the key was
present in the payload at all.

**Consequence:** a "save all six arrays" dialog ported from one endpoint to
the other silently starts demanding Owner. The bug report you get will be
*"our Managers can suddenly no longer edit readers"* — accurate, and with
nothing to do with `readers`. If a screen sends whole-ACL payloads, send
them to `/app/acl-set`, or send `bulk-import` only the buckets that
actually changed.

There is also a people-centric surface — `/app/member/{list,get,set-roles,
set-direct-grants,remove}` — for rendering "who has access to this app".
Read the caution in §9 before granting Manager — `remove` is Manager since 2026-12-17.

### Per-doc
```
POST /app/doc/acl-set
{ "app_tid": "a_xxx", "tid": "d_xxx",
  "editors": [...], "readers": [...],
  "deletable": [...], "noaccess": [...] }
```

Requires Editor on the doc, and then the caller must be app owner/manager
(the doc's author too, until 2026-12-16). Omit-to-preserve. A scope check on the current row
applies, so a narrowly-scoped Manager can't rewrite ACL on rows outside
their lane.

`/app/doc/update` accepts the same four arrays under the same
owner/manager-or-author rule (§5); any other caller gets `access_denied`.

### Per-file
```
POST /app/file/acl-set
{ "app_tid": "a_xxx", "path": "assets/report.pdf",
  "stage": "release",                    ← optional
  "managers": [...], "editors": [...],
  "readers": [...], "deletable": [...],
  "noaccess": [...] }
```

Three things differ from the per-doc endpoint — all easy to get wrong:

1. It addresses the file by **`path`** (plus optional `stage`), not by tid.
2. **App-Manager only.** Unlike per-doc, the file's author gets nothing.
3. **It is a full replace, not a patch.** An omitted array is written as
   `[]`, i.e. **cleared**. Always send all five arrays.

### Sharing (read-only grants)
```
POST /app/share/create
{ "app_tid": "a_xxx",
  "doc_tid": "d_xxx",
  "target": "<user_tid> | [r-…] | <g-…> | G_author | anonymous",
  "fields": ["field1", "field2"],        ← optional field-level whitelist
  "expires_at": 1700000000000,           ← optional ms epoch
  "resharable": false,
  "note": "..." }
→ { tid: "sh-…", target, token }         ← `token` is a random hex string
                                            when target = "anonymous",
                                            otherwise an empty string ""
```

Creating a share requires **Editor on that doc** (a per-doc check, not just
app-level), and the resource must not have sharing switched off. Since
2026-10-10 it also runs the resource ACL (L2, Editor) and, under scope (L4),
needs the row inside the caller's scope at PII level **Full** — at `Masked` the
share must carry a `fields` list that leaves out the resource's `pii_fields`
(`share_needs_full_access` otherwise). Before that, an Editor the resource
excluded, or who read the row masked, could publish it whole. Share is an
orthogonal channel; it doesn't mutate the doc's own ACL.

`/app/share/list` returns an anonymous share's `token` only to the user who
created it and to owners/managers — the token is the doc, for anyone.

**Only `target: "anonymous"` grants anything today**, through the claim
token. A share naming a user, role or group is recorded, but no read path
consults it — it neither widens nor narrows what that principal can read.

`POST /app/share/list { app_tid }` is gated at app-level Editor and returns
the app's 200 most recent shares (revoked ones included), **with the `token`
of each anonymous link**.
Treat app Editor as able to read any doc that has an anonymous share.

Revoke with `POST /app/share/revoke { app_tid, tid }` — note this is gated
at app-level Editor, which is *weaker* than create, so anyone who can edit
in the app can revoke any share. A missing share returns
`code: "share_not_found"`.

Anonymous link claim: `POST /app/share/claim { app_tid, token }` — **both
fields are required**, and this is the one unauthenticated endpoint in the
family. It returns the doc's level-0 data (narrowed by `fields`).

If a resource must never leave through a link, switch sharing off on it
**and revoke its existing links** — the switch is checked when a share is
created, not when a link is claimed, and L2 and scope do not stop a doc Editor
from creating one.

> The `fields` whitelist above is *access* control, not *confidentiality*
> — it narrows what a share exposes, but the tfl5 server can still read
> the underlying data. For the confidentiality / trust model (tfl5 is
> **custodial** — the server can read stored data; it is **not**
> zero-knowledge), see **[security-model.md](security-model.md)**.

---

## 11. Role-based ACL conventions for a school management app

This section shows how to map a typical set of school roles (principal,
teacher, parent, health staff, administrator) cleanly onto tfl5's ACL
using only existing primitives — no platform changes required.

> ⚠ **Read §5 first.** Since 2026-11-17 the per-row arrays below govern
> **reads as well as writes**: `/app/doc/list` and `/app/doc/get` return a
> row that names anyone in `editors` / `readers` / `deletable` only to a
> caller matching one of them (plus the app owner/Managers and, unless
> `noaccess` names them, the doc's author), and `noaccess` hides it. A row whose arrays are all
> empty is readable by every app Reader. Per-row arrays are kept on every
> row, though, so for a boundary that follows a whole resource type or a
> field every row already carries, the coarser layers are easier to keep
> right:
>
> - **Resource ACL (§6)** if the boundary is a whole resource type
>   ("only health staff touch `health_event` at all"), **or**
> - **Scope (§7)** if the boundary is a field every row already carries
>   (`school_id`, `class_id`, `parent_id`) — which is the natural fit for
>   everything below, and is why [scope.md](scope.md) exists.
>
> Treat the role/token layout in this section as the per-row model and
> the delegation vocabulary; pair it with scope for cohort boundaries.

### Role naming convention

For an app `a-example` with school-management data:

| Functional role | Suggested tfl5 role name | Members | Token in ACL |
|---|---|---|---|
| School Principal | `principal_<school_id>` | Principal user_tids for that school | `[r_principal_<school_id>]` |
| Homeroom Teacher | `homeroom_<class_id>` | The one homeroom teacher | `[r_homeroom_<class_id>]` |
| Subject Teacher | `subject_<subject_id>_<class_id>` | Subject teacher(s) | `[r_subject_<subject_id>_<class_id>]` |
| Parent of Student | `parent_of_<student_id>` | 1-N parents of that student | `[r_parent_of_<student_id>]` |
| School Health Staff | `health_<school_id>` | Health staff at school | `[r_health_<school_id>]` |
| Ward Health Officer | `health_ward_<ward_id>` | Cross-school within ward | `[r_health_ward_<ward_id>]` |
| Ward Administrator | `admin_ward_<ward_id>` | Ward leadership | `[r_admin_ward_<ward_id>]` |

### Default app-level ACL

```json
{
  "managers": ["u_app_ops_admin"],
  "designers": [],
  "editors": [],                    ← per-row only; app-level open is too coarse
  "readers": ["G_author"],          ← every authenticated user can READ
                                    ← every doc in this app, unless L2/L4 narrow it
  "deletable": [],
  "noaccess": []
}
```

Then every doc carries explicit per-row arrays. Be clear about what
`G_author` in `app.readers` does: it lets **every authenticated user read
every doc in this app** unless a resource ACL (§6), scope (§7) or the doc's
own arrays narrow it. A doc whose per-row arrays are all empty stays
readable by all of them.

### Per-row ACL patterns

For **student records** (`resource: student`):
```json
{ "editors":  ["[r_homeroom_<class_id>]", "[r_principal_<school_id>]"],
  "readers":  ["[r_parent_of_<student_id>]", "[r_health_<school_id>]",
               "[r_admin_ward_<ward_id>]"],
  "deletable": ["[r_principal_<school_id>]"]
}
```

For **attendance rows** (`resource: attendance`):
```json
{ "editors": ["[r_homeroom_<class_id>]"],
  "readers": ["[r_parent_of_<student_id>]", "[r_principal_<school_id>]",
              "[r_admin_ward_<ward_id>]"]
}
```

For **health events** (`resource: health_event`):
```json
{ "editors": ["[r_health_<school_id>]"],
  "readers": ["[r_parent_of_<student_id>]",
              "[r_health_ward_<ward_id>]",
              "[r_principal_<school_id>]"]
}
```

### Hard boundary: principal of school A cannot touch school B's data

Because `[r_principal_school_a]` and `[r_principal_school_b]` are
distinct tokens, the principal of school A cannot **write** school B's
docs — they're not in the role membership, so the token doesn't match.

For **reads**, the same tokens fence a doc that carries them in its own
arrays (§5) — but a doc created with empty arrays is readable by every app
Reader, so the boundary is only as good as every write that sets those
arrays. For a hard school boundary, fence it one of two ways:

- **Scope (recommended here):** declare `school_code` as the fenced column
  for these resources and bind each principal to their own school. Reads
  then return only rows whose `school_code` is theirs — out-of-scope rows are
  never returned.
- **Resource ACL:** put `[r_principal_school_a]` in the resource's `readers` and
  give each school its own resource. Coarser, but it does gate reads.

### Ward health officer spans schools

A ward-level health officer is granted `[r_health_ward_<ward_id>]`
and that token is added to readers on every health_event in that ward.
The role membership is the single source of truth for "who is the ward
health officer today."

---

## 12. Common mistakes — read before designing

1. **Don't use username in ACL arrays.** A username *does* match — but
   usernames are changeable, so the grant silently follows whoever holds
   the name next. Use `user_tid`.

2. **Don't hand-write a role token without brackets.** The canonical form
   is `[r-<uuid>]`. The platform's own ACL endpoints add the brackets for
   you; anything else writing that array must add them, or the token
   matches nothing.

3. **Don't put thousands of user_tids in an array.** Use a role.
   (The bulk app-level setters and role create/edit refuse more than 5000
   entries; other paths are not capped.)

4. **Don't use `editors` to delegate read.** Editors can WRITE.
   Use `readers` for read-only grants.

5. **Don't assume an empty per-doc `readers` hides a row on read.**
   Since 2026-11-17 a row's own arrays fence `list` and `get` (§5), but a
   row whose `editors` / `readers` / `deletable` are all empty is readable
   by anyone with app-level Reader who clears the resource ACL and scope,
   and the app owner/Managers always read it (the doc's author too, unless
   `noaccess` names them). Fence
   whole cohorts with the resource ACL (§6) or scope (§7).

6. **Don't try to lock out the owner.** It won't work + you'll trip
   the lockout guard.

7. **Don't store the owner's actions in a separate "audit" array — but do
   check what the platform log actually covers first.** App-level ACL edits,
   ownership transfer and app-level/per-doc refusals are there; role CRUD,
   resource/per-doc/per-file ACL edits and share create/revoke write nothing,
   doc writes are opt-in per resource, and `/app/member/*` rows do not
   surface in the tenant feed at all (§13). As a tenant you read it with
   `POST /app/audit/list` (Manager on your app).

8. **Don't grant via the app's `managers` array if a role works.**
   Roles are cheap and revocable; manager is heavy + lockout-tied.

9. **Don't design custom ACL columns.** This is THE most common
   foot-gun. Every authorization need so far has fit the 6-array
   model. If yours doesn't, ask tfl5 team first.

10. **Don't mix `noaccess` semantics with "deleted."** `noaccess` is
    a permission veto, not a deletion marker. Use `deleted_at` for
    soft-delete.

11. **Don't rely on the HTTP status code — and don't rely on `result` alone
    either.** An ACL denial is HTTP 200 with
    `{result: false, code: "access_denied"}`, but other refusals now carry
    real statuses (400 / 401 / 403 / 409 / 429 / 503), *and* some deployments
    return several of those as 200. Worse, an
    **unauthenticated** refusal answers `result: **true**` with
    `isSignout: true`. Branch on `code` — and check `isSignout` before you
    treat `result: true` as success. Full table in §4.

12. **Don't treat role deletion as revocation of every grant.** Empty the
    role's `members` instead — see §8.

---

## 13. Audit + traceability

App-level ACL edits, ownership transfer, app create/update/delete, and the
authentication events all write one row to the audit
log, with a **server-resolved** actor (never a client-supplied one).

⚠ **"Every mutation" is the wrong mental model — check coverage before you rely
on it.** Four gaps are real and none of them announce themselves:

| Mutation | Row written? | Visible in `/app/audit/list`? |
|---|---|---|
| `/app/acl-set`, `/app/acl/{set,revoke,bulk-import}` | yes (`app.acl_set`, `app.acl_revoke`) | yes |
| `/app/transfer-ownership` | yes | yes |
| `/app/member/{set-roles,set-direct-grants,remove}` | yes | **no** — see below |
| `/app/role/{create,edit,del}` | **no row at all** | n/a |
| `/app/resource/{create,update}` (incl. its ACL arrays), `/app/doc/acl-set`, `/app/file/acl-set` | **no row at all** | n/a |
| `/app/share/{create,revoke}` | **no row at all** | n/a |
| `/app/doc/{create,update,del}` | **only if the resource opts in** | yes, when written |
| `/app/doc/{create-batch,import,upsert}` | yes, always (`doc.create_batch`, `doc.upsert.*`) | yes |

- **Only app-level ACL edits are audited.** Changing a resource ACL, a doc's
  or a file's own arrays, or creating/revoking a share leaves no trace in the
  log.

- **Role CRUD is unaudited.** Creating, editing or deleting a role writes
  nothing. Since a role's `members` list is what every `[r-…]` grant resolves
  through, "who did I give this access to" is answerable from the ACL arrays but
  "who changed the role's membership" is not. `/app/member/set-roles` *is*
  recorded, so the member-centric path leaves a trace where the role-centric one
  does not — if that distinction matters to you, drive membership changes
  through `/app/member/set-roles`.
- **The `/app/member/*` rows are filed against the USER, not the app.** They are
  written (`member.remove`, `member.set_roles`, `member.set_direct_grants`), but
  the tenant feed matches rows by app tid or
  by joining a child resource — and a `user` row is neither. **So the one route
  that can strip a member out of every ACL array in one call (§9) does
  not appear in the app owner's own audit feed.** Plan for that: if you need
  membership changes in a tenant-readable trail, mirror them into a doc of your
  own.
- **Doc-write auditing is opt-in per resource** for `/app/doc/{create,update,del}`
  and for a WASM operator's `host_mutate` create/update.
  It is off unless you set `audit_writes` on the resource
  (`/app/resource/{create,update}`), and it is off by default. (`create-batch`,
  `import` and `upsert` write their own row either way.) When on, the row
  records **content hashes** before and after —
  not values — plus the doc tid; enough to prove a change happened and to detect
  a later edit, not enough to reconstruct what the field said.

**REFUSALS are recorded too — an app owner can see who probed them.** A
refusal by the app-level gate or the per-doc gate writes its own row: action
`app.access.denied`, `result: "failure"`, and a `detail.required_level`
naming the level the caller **lacked** (naming what they lack is what tells
an owner whether to grant it), plus `detail.doc_tid` when the refusal was
doc-level. Filter for it with `action_prefix` on `/app/audit/list`.
Refusals by the resource ACL (L2), by scope (L4), by the owner/author check
of `/app/doc/acl-set`, by the delete `deletable` check, and per-doc refusals of
a WASM operator's `host_mutate` update are **not** recorded.

Three properties to know before you build on it:

- **Only callers who are somebody.** A row is written only for a request
  that carried a valid session, matched a live non-banned user, *and* named
  an app that exists. Anonymous, expired and banned callers fail earlier
  and are deliberately **not** recorded — they carry no actor to attribute,
  and one row per unauthenticated poll would drown the log the owner is
  meant to read.
- **No sampling and no dedupe**, deliberately. One account probing the same
  endpoint repeatedly is exactly the shape an owner needs to see, and
  collapsing repeats would erase it. So expect volume from a misconfigured
  client, and don't design a dashboard that assumes one row per incident.
- **No `client_ip` — but the user agent IS kept.** At that layer no
  trustworthy network address is available, and a spoofable IP in an audit row
  is worse than an absent one. The `user_agent` header is recorded as-is; treat it as a hint, not
  as identification — it is equally caller-supplied, it is just not being
  mistaken for a network fact.

Like every other audit write it is best-effort: if the write fails, the
refusal is still a refusal.

- **As a tenant**, read it with `POST /app/audit/list` — Manager on your
  own `app_tid`. The tid you authorise against is also the query scope, so
  there's no way to read another app's trail through it. **The feed is not
  app-rows-only:** child-resource events (docs, resources, files, folders,
  app sources) are included — so `target_kind` is **not** always `"app"`.
  Rows for **deleted** children stay visible on purpose: the history of a thing
  somebody removed is precisely what an audit reader came for. Payloads are
  omitted unless you pass `include_payload`; the window defaults to 7 days
  and is capped at 90 per call.
  - 🚨 **On a `doc` row, `target_tid` is the RESOURCE's tid, not the doc's.**
    The doc tid lives in the payload as `doc_tid` (under `docs[].tid` for a
    `doc.create_batch` row), so it is only visible with
    `include_payload: true`. Filtering `target_tid` by a doc tid returns
    nothing — filter by the resource tid and read `doc_tid` off the payload.

Together these give you traceability without adding audit columns to your
own resources — unless your requirement is FIELD-specific rather than
row-specific. The tamper-evidence properties (and their honest limits) are
in [security-model.md §6](security-model.md).

---

## 14. Callers that are not a logged-in person

The four layers describe a human with a session. Two other kinds of caller
reach the same endpoints, and you should know they exist:

| Principal | How it authenticates | Effect on the four layers |
|---|---|---|
| **Service token** | `Authorization: Bearer st_…`, revocable, optional TTL | Full ACL evaluation **as its bound user** — the token is that user, so its user's ACL is the *ceiling*. A `scopes` list narrows it **below** that ceiling: scopes **are enforced** before the request reaches the handler (with the exceptions listed below), and a token used off-scope is refused **403 `token_scope_denied`**. See the scope gate below. |
| **Signed source** (`/ingest/:source_tid`) | HMAC-SHA256 over `timestamp . body` with a replay window | The signature establishes identity; the write then runs as an auto-provisioned service principal through the app-level Editor check **only** — the resource ACL (L2), scope (L4) and field validators are not evaluated on `/ingest`. The resource's hooks **are** (since 2026-12-15): `before_create` can refuse the push, and the hook sees the principal as `ctx.user` and `ctx.via == "ingest"`. |

### Service-token scopes — a path-prefix gate

A service token's `scopes` list **is enforced**. The gate runs before any
handler, and it decides before any of the four ACL layers runs. Cookie sessions
and non-`st_` bearers pass through untouched.

⚠ **A few routes sit outside the gate.** The two realtime sockets
(`/ws/chat`, `/ws/durable/subscribe`) accept service tokens through the
ordinary identity path, so a path-scoped token can open them regardless of its
scopes — and they do carry tenant data. The **public serving fallback** (tenant
pages and ACL-gated assets) is also outside the gate: a service token presented
there is authenticated, but its scopes are not checked. Everything under
`/app/*` and `/user/*` is behind the gate.

**A scope is a request PATH PREFIX, matched on segment boundaries** — or the
literal `*`, which means everything. `/app/bundle` permits `/app/bundle`,
`/app/bundle/upload` and `/app/bundle/activate`; it does **not** permit
`/app/bundlefoo`, which is a different route that merely starts with the
same letters. A trailing slash on the scope is ignored (`/app/bundle/` and
`/app/bundle` are the same scope — a stray slash must not silently
lock your token out), and a **blank** entry beside a path scope grants
nothing. A list made only of blank entries cannot be evaluated and is
therefore **unrestricted** (clause 2 below).

There are no named capabilities (such as `deploy` or `data:read`): scopes are
path prefixes only. A route nobody wrote a scope for matches no scope, so it is
denied by construction.

### 🚨 Two grandfather clauses — check yours before you trust it

Both clauses exist for compatibility with older tokens, and
**either one can leave a token you believe is restricted completely
unrestricted:**

1. **An EMPTY `scopes` list means UNRESTRICTED.** Tokens issued before scopes
   were enforced carry an empty list, and they keep working. Empty is a
   compatibility rule for those older tokens, **not** a setting anybody should
   choose.
2. **A scope value the gate cannot EVALUATE does not restrict.** Only
   entries equal to `*` or starting with `/` are evaluated. A token whose
   scopes are all dot-named labels — `["app.list", "user.read"]`, the shape
   someone would have typed back when scopes were not enforced — is treated
   as **unscoped**. Ask for those to be replaced with path scopes.

A **mix** is enforced against the evaluable half only. A legacy label
sitting beside a path scope cannot widen it back, and a legacy label that
reaches the matcher matches nothing on its own — `app.list` does **not**
match `/app/list`.

**Consequence for you:** "my token has a `scopes` list" is not the same
claim as "my token is restricted". Verify it (below), or
expect a token labelled for one job to hold the whole account.

### What a caller sees

| Outcome | Status | `code` |
|---|---|---|
| Path covered by an evaluable scope | handler runs | — |
| Path outside every evaluable scope | **403** | `token_scope_denied` |
| The scope lookup itself failed | **503** | `token_scope_unavailable` |
| Unknown token | falls through to the anonymous path | — |
| Revoked or expired token that carries path scopes, on an off-scope path | **403** | `token_scope_denied` |

- The **403** body is `{result: false, msg, code, data: {path, scopes}}`.
  Note the asymmetry, because it will look like a bug: `msg` names only the
  **evaluable** scopes — the ones you can act on — while `data.scopes`
  echoes the **full stored list**, unenforceable legacy labels included. If
  those two disagree, clause 2 above is the reason.
- The **503** is a refusal, not a pass-through. Waving a request through
  because the scope lookup was unreachable would turn a transient outage
  into an authorisation bypass, which is the one failure mode this gate
  exists to stop, so it fails **closed**.
- An **unknown token is deliberately not this gate's business.** It falls
  through untouched to the ordinary anonymous path, because answering `403`
  here would make the gate a token-existence oracle — a way to tell "no
  such token" apart from "wrong scope".

These two are in §4's refusal table, and they are the earliest entries in it:
real statuses, decided before any ACL layer runs. Note also that neither is
affected by the compatibility mode that may return ACL/validation errors as
200 — that mode does not cover this gate.

### Getting a service token — and checking that it is restricted

**Issuing a service token is not a tenant surface.** You ask the platform
operator for one. When you do, ask for **path scopes** (for example
`/app/bundle`), and ask for a token bound to a narrowly-privileged user.

Then **verify the restriction is enforced** before you rely on it: call a path
outside the scopes you asked for, with that token, and expect **403
`token_scope_denied`**. A normal response means the token is effectively
unrestricted (see the two clauses above) — ask for it to be reissued with path
scopes. Don't assume a `scopes` list restricts anything until you have seen it
refuse.

**So: prefer narrowly-SCOPED tokens.** Path scopes are the mechanism for
confining a credential to the job it was issued for. Scoping is still only
ever a *narrowing*: a token can never reach past what its bound user's ACL
already allows, so both halves matter — a narrow user **and** a narrow scope.

**Entitlements are not a fifth authorization layer.** The service/entitlement
engine and app-creation rights resolve *how much* a subject may do (quota,
rate limits, app-create rights bought in packs) and sit in the same request
path — but they never decide *who may see which row*. A quota failure is a
quota error, not an ACL denial.
