# Security & confidentiality model

> Read this before you promise your end-users anything about privacy. It states
> **plainly what tfl5 protects, and what it does NOT** — so you don't accidentally
> tell a customer their data is "end-to-end encrypted" when it isn't.
>
> One-line summary: tfl5 is a **custodial** platform. Your data is strongly
> encrypted **at rest against outsiders and DB theft**, but the **platform
> operator can decrypt it** (they hold the keys). It is **not zero-knowledge**.

---

## 1. The trust boundary — the client is never trusted

Every access decision is made **server-side**. The browser/SDK is treated as
hostile input:

- ACL (all 4 layers — see [acl-model.md](acl-model.md)), [scope](scope.md), quota,
  and rate limits are enforced on the server. A raw API call that skips your UI
  gets exactly the same checks as a click.
- Client-side "hide the button" logic is **UX only**, never a security control.
  If a field must be hidden from a role, hide it on the server (encryption level /
  scope PII level), not just in the SPA.
- **A machine credential gets the same four layers, plus one fence of its own.** A
  service token authenticates *as its bound user*, so that user's ACL is its
  ceiling — and its `scopes` list, when it holds path prefixes, narrows it below
  that ceiling before any handler runs. Two grandfather clauses mean a `scopes`
  list is not automatically a restriction: an empty list is unrestricted, and so
  is a list the gate cannot evaluate. **"My token has scopes" is not the same
  claim as "my token is restricted"** — see [acl-model.md §14](acl-model.md)
  before you describe a credential as limited.

**Takeaway:** you can build a UI that trusts the server's answers; you cannot build
security by trusting the client.

⚠ **But know which layer fences what.** "Enforced server-side" is not the same as
"every array you populate restricts every operation". Doc reads are fenced by the
app level, the resource-type ACL, scope and — since 2026-11-17 — the doc's own ACL
arrays; but a doc whose per-doc arrays are all empty is readable by every app
Reader, and the app owner/Managers always read it (the doc's author too, unless
its `noaccess` names them). If a
class of rows must be invisible to someone holding app-Reader, fence it with the
resource ACL or [scope](scope.md), and read [acl-model.md §5](acl-model.md) before you promise a
customer that "only their own records are visible".

---

## 2. Encryption at rest — what's encrypted, and how

Fields are tiered by a `level` you set in the resource schema
([recipes.md §6](recipes.md), [api-reference.md](api-reference.md) Resources):

| Level | Name | Storage | Searchable? |
|-------|------|---------|-------------|
| 0 (default) | public | indexed field — stored in **plaintext** | yes (`/app/doc/list where:`) |
| 1 | sensitive | encrypted field — **encrypted** (AEAD) | no |
| 2 | top-secret | encrypted field — **encrypted** (AEAD) | no |
| 3 | per-grantee sealed | **not in doc fields** — use [F3 attachments](api-reference.md) | n/a |

- Encryption is **ChaCha20-Poly1305** with per-field AAD bound to
  `doc_tid | field_name`, so a ciphertext can't be cut-and-pasted onto another doc
  or field.
- Each app's data is encrypted with keys the **platform** holds (see §3).
- **Anything you don't mark level ≥ 1 is stored plaintext** in the indexed fields
  (that's what makes it filterable). A field you *forget* to tag lands in
  plaintext — tag sensitive fields deliberately.

⚠ **Level 1 vs level 2 are NOT an access tier.** Both are encrypted identically,
and **any caller who passes app-Reader, the resource ACL and scope gets the
decrypted value back in the response JSON.** "Level 2" does not mean "fewer people can read it" —
that's what ACL, scope, and the scope **PII level** (§5) are for. Encryption-at-rest
protects against the *storage/DB*, not against an *authorized reader*.

---

## 3. Custodial, NOT zero-knowledge — say this to your customers

**On every authorized read, the server unwraps the app's data key, decrypts the
encrypted fields, and returns plaintext in the response.** That means:

| Who | Can read your tenant's sensitive data? |
|-----|-----------------------------------------|
| An outsider with **only** a stolen DB dump | **No** — encrypted fields are ciphertext; the keys are not in the dump |
| The **platform operator** (holds the keys + server access) | **Yes** |
| Your app's code | Yes |
| A WASM operator running on the server | Through `host_call`: level-0 fields only — the bridge never decrypts encrypted fields. Run as a doc-lifecycle hook it receives the write's plaintext payload, level 1–2 fields included (`before_*` as `data`, `after_create` as `doc.data`) |
| A **user**, via the API | Only what their ACL + scope allow (decrypted for them) |

So tfl5 gives you: **encryption at rest against DB theft and external attackers**,
per-app key isolation and AEAD integrity. It does **not** give you:
**zero-knowledge / end-to-end / tenant-held-key** confidentiality — there is no
path today where the server cannot read the plaintext.

**If your compliance story requires "the platform operator cannot read this data,"
tfl5 does not provide it out of the box.** Your options:

1. **Client-side E2E (only true zero-knowledge path today).** Encrypt in your own
   client with a key the server never sees (derived from a user passphrase or held
   on the device), and store the **ciphertext as opaque bytes** in a level-1 field
   or an [F3 attachment](api-reference.md). tfl5 stores blind bytes; only your
   client decrypts. This is *your* code, not a tfl5 feature.
2. **F3 sealed attachments** (below) — better than plain field encryption for
   "only granted users open it", but still custodial (the platform holds the keys
   that protect the private keys).
3. A hardware enclave / TEE — **not** provided by tfl5.

Putting the crypto inside a **server-side WASM operator does not help** — operators
run in-process, the host can read guest memory, and their keys come from the same
custodial store. WASM only achieves zero-knowledge when it runs in **your client**.

---

## 4. F3 sealed attachments — per-grantee "only key-holders open it"

For "content only specific users can decrypt", tfl5 has **F3** (see
[api-reference.md](api-reference.md) `/app/f3/*`):

- Each user has an **X25519 keypair** (public key plaintext, used to seal; private
  key **stored encrypted under platform-held keys**).
- **Only attachments uploaded at `level: 3` are sealed per grantee.** Their file key is
  random and sealed to each grantee's public key; to read, the grantee opens the
  grant with their private key, and granting = re-sealing the key to another user's
  public key.
- **Levels 1–2 — and the default upload level is 1 — are not sealed per grantee.**
  Their file key is derived from the app key and the doc, so anyone who passes the
  doc's ACL can read them; no grant is involved. Pass `level: 3` when you mean
  "only the people I grant".
- This is the closest tfl5 gets to "you need a key to read it." **But it is still
  custodial:** the private keys are protected by platform-held keys, so the operator can open any
  grant. It protects against a DB-only attacker, not against the operator.

---

## 5. PII masking on read (rides on scope)

When [scope](scope.md) is enforced, a caller's binding can carry a **PII level** so
that even an *in-scope* row comes back with sensitive fields **masked**. Three
levels, wire codes `F` / `M` / `A` (the long forms `Full` / `Masked` / `Aggregate`
are accepted too):

| Level | Code | Effect on a row the caller is otherwise allowed to read |
|---|---|---|
| Full | `F` | unchanged (the default when a binding declares no level) |
| Masked | `M` | fields listed in `pii_fields` are rewritten before the response |
| Aggregate | `A` | row-level reads are refused; the caller may only count/aggregate |

⚠ **Any other `pii_level` value — a typo, or lowercase `"m"` — is read as Full.**
A mistyped level silently grants unmasked rows, so validate bindings before you
write them.

Which fields get masked, and how, is per-resource **data**, declared in the
scope `field_map` (via `/app/scope/set`) as `<resource>.pii_fields` = `{field: kind}`. A list of
field names (`["phone", "email"]`) or a single name (`"phone"`) is read as
those fields with no kind, so each is redacted in full (`"***"`) — before
2026-10-10 either shape masked **nothing**. Kinds:

- `name` → initials joined with `.` (`"Nguyen Van An"` → `"N.V.A"`)
- `cccd` / `phone` → the literal `"****"` followed by the last 4 non-space
  characters (`"****1234"`); a value of 4 characters or fewer becomes `"****"`
- `email` → first character of the local part (`"a***@xyz.com"`)
- any **unrecognised** kind *string* → `"***"` (a misspelt kind fails closed)
- a kind that is **not a string at all** (a number, an object, `null`) →
  `"***"` too. Before 2026-10-10 such a field came back **unmasked**; an older
  copy of this page that says so describes that bug.

Multiple matching bindings resolve to the **least-strict** level. Without scope
enforced, no masking is applied.

**Aggregate drill-down is possible, and it is logged.** An `A`-level caller hitting
`/app/doc/get` or `/app/file/get` is refused with `pii_aggregate_only` — *unless* they supply an
`X-Audit-Reason` header, in which case the read is escalated to Full and recorded
with `drill_down=true` plus the reason text. That is a deliberate break-glass path,
not a leak: design your roles knowing an `A`-level user can reach Full data by
stating a reason. Refused attempts are logged too.

---

## 6. Auditing & traceability

Mutations write a row to the platform audit log with a **server-resolved** actor
(not client-supplied) and timestamp — but the coverage is not uniform, and
promising a customer "every change is logged" overstates it. Role CRUD writes no
row at all, doc writes are logged only for resources that opt in, and the
`/app/member/*` mutations are recorded against the *user* rather than the app, so
they never appear in the tenant feed below. The coverage table is in
[acl-model.md §13](acl-model.md); read it before you write an audit claim into a
contract.

**Refusals are recorded, not just successes.** A refusal by the app-level gate or
the per-doc gate writes its own row (refusals by the resource ACL or by scope do
not) — `result: "failure"`, and a detail
field naming the level the caller *lacked*. So an app owner can see who probed
them, which is a capability worth telling your customers about. It applies only
to callers who are somebody (valid session, live non-banned user, existing app):
anonymous and expired callers fail earlier and are deliberately not recorded,
because one row per unauthenticated poll would drown the table the owner is meant
to read. No IP address is stored — at that layer the only address available is a
spoofable header, and a forgeable IP in an audit row is worse than none.
Details, including how to filter for these rows, in
[acl-model.md §13](acl-model.md).

Two read surfaces:

- `POST /app/audit/list` — the **per-app** feed, gated on Manager of that
  `app_tid`. The authorised tid is also the query scope, so there is no way to read
  another app's audit through it. **It is not app-rows-only:** child-resource
  events (docs, resources, files, folders, app sources) are included, resolved by
  joining each child's own `app_tid` column rather than trusting an `app_tid` in
  the payload — which a caller could otherwise forge to inject rows into another
  app's forensic record. Rows for deleted children stay visible on purpose.
  Payload bodies are omitted unless you ask for `include_payload`, and the window
  is capped at 90 days per call.

Three more tables complete the picture:

- **The PII access log.** With scope enforced, reads on `/app/doc/{list,get}`,
  `/app/file/{list,get,sign-url}` and `/admin/public-form/list` write a row — one
  row per *request*, carrying `row_count`, **not** one row per record returned.
  The byte download itself (public path or signed URL) writes none.
- **The F3 attachment access log.** Attachment opens write their own row, readable
  via `/app/f3/access-log` (Manager).
- **The identity access log**, and this one is **not success-only.** When somebody
  resolves another user's identity facets (`/user/identity/resolve`), disclosures
  are recorded — and so is the specific shape *"this subject disclosed **nothing**
  to this viewer"*, written as `action: "deny"`, `granted: false`. That is the
  shape of being looked up by someone holding no grant at all, and it is the event
  the subject is owed. The log is read by the **subject**, over their own rows
  only, via `POST /user/identity/access-log`.

  Three deliberate silences, each of which you must not read as "nobody looked":

  - A **partial** refusal is not logged. A viewer holding a grant for `avatar` who
    asks for `[avatar, display_name]` and gets one of them is what every ordinary
    render of a user list looks like; recording it would write a denial row per
    render and push the probes worth seeing off a log that returns at most 200
    rows.
  - A facet the subject simply never **set** is not a denial — an absent avatar is
    not an access decision.
  - **Nothing at all is written about a subject whose erasure has been carried
    out.** Erasure means no new personal data about them, and a row naming who
    looked them up is exactly that. During the cancellable grace window after the
    request, lookups are still logged. (A banned-but-present subject *is* still logged — they
    exist, and the refusal is a fact about their account.) A viewer who looks
    themselves up is not logged either.

  Unlike the permission-refusal rows above, these store a client IP and user
  agent — this layer has an actual socket peer, not a caller-supplied header.
  (`/user/identity/access-log` does not return those two fields to the subject.) Read
  it as the connecting address, which is not guaranteed to be the end user's IP.

All of these writes are **best-effort**: the request still succeeds if a log write
fails, so an access log is evidence rather than a hard gate.
An identity disclosure has already happened by the time its log write runs —
failing the request would only make the caller retry and disclose again.

### Tamper-evidence: a signed hash-chain (and exactly what it proves)

The audit trail is **tamper-evident**: rows are hash-chained and signed shortly
after they are written: editing, re-ordering or removing a sealed row breaks
verification, and a fresh hash cannot be forged without the platform's key.

Signature failures and linkage breaks are tamper verdicts; **gaps are not**,
because a legitimate retention prune or an erasure also leaves a gap — which also
means a **deleted** row shows up only as a gap, and removing the newest rows leaves
no trace at all.

⚠ **Say this precisely, because it is easy to oversell.** The signing key is held
by the **platform operator** — signing is **custodial**, exactly like the encryption
in §3. The chain therefore proves tampering by anyone *without* the key:
application bugs, lower-privilege actors, storage corruption, casual editing. It
does **not** make the log insider-proof — an operator holding the key can edit a row
and re-chain it. There is also a **seal-lag window**: rows written in the last few
seconds are not yet sealed and so are not yet covered.

Insider-proof immutability needs the chain head anchored **off-box** (WORM sink or
external anchoring). The built-in chain does not provide that. If your regulatory
posture requires operator-proof audit, plan for that step and do not market the
built-in chain as an immutable ledger.

---

## 7. Supply chain: what JavaScript can run in your users' browsers

A published page is only as trustworthy as the code it loads. The platform's
`Content-Security-Policy` on HTML responses allows scripts from `'self'` plus
**three provider widgets on four hosts** — Google Identity Services
(`accounts.google.com`), the Telegram login widget (`telegram.org`,
`oauth.telegram.org`) and Cloudflare Turnstile (`challenges.cloudflare.com`,
listed unconditionally). They stay because a provider widget only functions when
loaded from the provider's own origin; everything else is gone.

Every other third-party browser library the platform ships (charts, QR rendering,
the Microsoft sign-in library, the code-editor library) is served **from the
platform's own origin** under `/_tfl5/vendor/<file>`. That matters for three concrete reasons:

1. **No CDN host allowlist.** Allowing a CDN host authorises every file that host
   will ever serve, and there is no subresource-integrity pin available when a
   provider updates in place. Dropping the host is strictly smaller than any
   allowlist.
2. **Provenance is pinned, not assumed.** Each vendored file is taken from the
   publisher's own release and checked against a recorded SHA-256, and the shipped
   browser assets are checked so that none reaches for a host outside the CSP
   allowlist.
3. **No third-party availability or privacy dependency.** A CDN outage cannot break
   charts on published pages, and your visitors' IP addresses are not disclosed to a
   CDN.

Version numbers are part of the vendored filenames, so those URLs are safely
long-cached and a version bump changes the URL rather than silently re-pointing
cached clients.

The remaining honest caveat: the policy still includes `'unsafe-inline'` for
`script-src` and `style-src`, so CSP is not currently a defence against an injected
inline script. Treat output escaping in your own app as the primary XSS control;
CSP here is defence-in-depth against *third-party host* compromise, not against
your own template bugs. Some deployments may not enforce the policy at all —
confirm whether yours does. API paths (`/app/`, `/auth/`, …) carry no CSP.

**Browser features (`Permissions-Policy`).** Every response turns all eight
features off — `geolocation`, `microphone`, `camera`, `payment`, `usb`,
`magnetometer`, `gyroscope`, `accelerometer` — so a page cannot even ask for the
microphone, and a page cannot grant itself more (the header wins over anything in
the HTML). An app's Manager may switch features on for **that app's own pages**
(Studio ▸ App config ▸ Browser features, or `browser_features` on `/app/update`):
each becomes `feature=(self)`, i.e. allowed for the app's own origin only, never
for an embedded third-party frame, and the browser still asks the visitor before
using it. API responses, Studio and every other app keep everything off. This is
safe as `(self)` because one origin always serves exactly one app (a bound domain
maps to one app; the test stage is the app's own `<tid>.<base>` host). The change
is audited (`app.update`, with the list before and after).

---

## 8. Published site content — public by DEFAULT, and the two tiers differ

The `/app/site/*` authoring endpoints are Manager-gated, and the in-editor
`/app/site/preview` of an unpublished draft is Manager-gated. Do not treat an
unpublished draft as confidential on that basis — the per-file ACL below is the
fence, not draft status. What happens once a snapshot is **live** depends on which
serve tier answers, and the two are not the same contract:

| Serve tier | Per-file ACL on the serve path? |
|---|---|
| **Snapshot** (content-addressed engine, `/app/site/*`) | **Yes** — enforced |
| **Bundle** (the older publish path) | **No** — public by contract |

**The snapshot tier does enforce per-file ACL.** It applies the same per-file ACL
evaluation as the other serve paths, and it has to: this tier takes priority over
every other one, so an ACL it skipped would be an ACL that publishing silently
removed. Three properties are worth knowing:

- **The ACL is read LIVE, not frozen into the snapshot.** Revoking access takes
  effect without republishing (allow a short delay for ACL changes to propagate),
  and rolling back to an older snapshot still honours today's ACL. The snapshot
  stores bytes; the file's own ACL record (per app, stage and path) stores who may
  read them.
- **The release-stage ACL is always consulted, on either stage.** On the sandbox/test
  host the test-stage ACL is consulted *as well*, and **either verdict can deny** —
  so the sandbox is never more permissive than whichever stage restricts the file.
- **A denial is a 404**, not a 403 — the gate does not confirm that the path
  exists.

⚠ **"Enforced" is not "default-deny".** The evaluator allows when the file has **no
ACL record** and allows when its ACL lists are **all empty**. Fencing a
published file is therefore opt-in: you get privacy by *setting* an ACL on it, and
a file nobody ever ACL'd is public. Anonymous callers carry an empty permission
set, so a file that *does* carry a positive ACL fails closed against them.

🚨 **Known gap — an orphaned entry is served.** An entry still present in the
snapshot whose file record has since been **deleted** is treated as "no ACL →
allow" and **is served**. So deleting the file record is *not* a way to un-publish a
byte: republish the snapshot without the entry, or give the file a restrictive ACL
instead of removing it.

Two further carve-outs, both intentional: the app's own **error page** is served
*before* the ACL gate (gating it would answer a bare 404 to exactly the visitors it
was written for), and the **bundle** tier consults no per-file ACL at all, because a
bundle is the front-end the tenant ships to its users — app code, not user data.

⚠ **A snapshot does not carry its own ACL.** Only the live per-file ACL is
consulted by the gate; do not assume that publishing a snapshot freezes who can read
each entry.

> Verify this behaviour on your own deployment before you rely on it for a
> compliance claim.

⚠ **Do not put a shared cache or CDN in front of ACL'd snapshot files.** The gate
runs at the origin; a cache in between is outside it. For a file that must stay
private, hand out a signed URL (`/app/file/sign-url`) instead.

Practical rule, unchanged in spirit: **do not put a secret in a published site
file.** The snapshot tier will fence a file you explicitly ACL, but the default is
open, the orphaned-row gap is real, and the bundle tier does not fence at all.
Anything that must be access-controlled belongs in a doc (`/app/doc/*`, four ACL
layers), a file with per-row ACL (`/app/file/*`), or an F3 attachment (§4).

---

## 9. Sandboxed operators can't exfiltrate

[WASM operators](api-reference.md) run in a strict sandbox: **no network, no
filesystem, no clock, no ambient capability** — the only imports linked into the
guest are the two audited host calls (`host_log`, `host_call`). `host_call` runs
as the **caller**: reads go through app-Reader, the resource ACL, the per-doc ACL and
scope; writes check app-level Editor (`create`) or the doc's per-doc Editor (`update`),
the resource ACL and write scope, and record the same write-audit rows as the HTTP
path (see [wasm-operator-abi.md §8](wasm-operator-abi.md)).
A buggy or malicious operator is bounded on CPU (fuel-metered), memory (a resource
limiter), host-call count and host-call payload size; the 5-second wall clock
bounds how long the *caller* waits. It has **no channel to send your data out**. It is a safe place to run
tenant-authored server logic; it is **not** a confidentiality boundary against the
operator (§3).

---

## 10. Things that are OFF unless the operator turns them on

Do not assume a subsystem is live just because its endpoints exist in the API
reference. Four defaults worth knowing when you scope a project:

| Subsystem | Default | How you find out |
|---|---|---|
| Row-level [scope](scope.md) enforcement | **off** | only enforced on deployments where it is enabled, *and* when the app has a per-app `field_map` |
| Durable operator subsystem | **off** | may be unavailable on your deployment; every durable endpoint returns "not enabled on this deployment" in that case |
| Payment providers | **may be unavailable** | on the webhook path an unconfigured provider is indistinguishable from a 404, while `GET /billing/catalog` reports which providers can settle (`payment_providers[].settles`) |
| **Doc-write audit rows** | **off** | `audit_writes` on the resource, set through `/app/resource/{create,update}`. Nothing warns you it is off; the writes simply leave no trace (§6) |

The pattern is deliberate — a new subsystem is opt-in, never on by default. Confirm
which are enabled on the deployment you're targeting, and don't design a
security control around scope until you've confirmed it enforces (see
[scope.md §6](scope.md)).

---

## 11. Checklist — before you promise privacy

- ✅ "Encrypted at rest, safe if the database is stolen" — **true** for level ≥ 1
  fields and F3.
- ✅ "Access is enforced by the server, not the client" — **true**.
- ⚠ "Only granted users can open this file" — **true only for F3 attachments
  uploaded at level 3** (custodially). Levels 1–2, the default, follow the doc's
  ACL (§4).
- ✅ "Third-party JavaScript can't be swapped under us" — **true** for what the
  platform serves: self-hosted, provenance-locked, test-gated (§7). Three provider
  widgets are the documented exception.
- ⚠ "Tamper-proof audit trail" — it is **signed and tamper-evident** (§6), which
  detects edits by anyone without the operator's key. Deleting rows is not a hard
  verdict (a gap, or no trace for the newest rows). It is **not** operator-proof
  and not yet anchored off-box; don't market it as an immutable ledger.
- ⚠ "Every change is logged" — **partial**, and the gaps are in the places people
  assume are covered: role CRUD writes no row, doc writes are opt-in per resource,
  and membership changes do not reach the tenant feed (§6 →
  [acl-model.md §13](acl-model.md)). Refusals, by contrast, *are* recorded — an
  app owner can see who probed them, and a user can see who was refused their
  identity details.
- ⚠ "Our API tokens are locked to one job" — **only if their scopes are path
  prefixes.** An empty scope list, or a list of dot-named labels, leaves the token
  with everything its user can reach (§1 → [acl-model.md §14](acl-model.md)).
- ❌ "The platform / the vendor cannot read this" — **false** unless you do
  client-side E2E yourself.
- ❌ "End-to-end / zero-knowledge encrypted" — **false** for platform-side
  encryption. Only your own client-side E2E earns that phrase.
- ⚠ "Files on our published site are private" — **only if you ACL'd them, and
  only on the snapshot tier.** That tier does enforce per-file ACL against the live
  file ACL; but the default is open (no ACL, or an empty ACL, both allow), an
  entry whose file record was deleted is still served, and the older bundle tier
  fences nothing. Don't promise this for a site as a whole — promise it per file
  you have explicitly restricted and verified (§8).

When in doubt, describe it as **"custodial, encrypted at rest, with a
tamper-evident audit log"** — accurate, and it won't come back to bite you in a
compliance review.
