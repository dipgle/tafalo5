# Row-level scope — field-based access fencing

> The **4th authorization layer** in tfl5 (see [acl-model.md](acl-model.md) for the
> other three: app-level → resource-type → per-row ACL). Scope answers a
> different question than ACL: not *"is this user an editor?"* but *"of the rows
> this user could otherwise touch, which ones are **in their lane**?"*
>
> Scope is **opt-in and domain-neutral** — the engine knows nothing about
> schools or companies; it just enforces *"row's column X ∈ the caller's allowed
> set"*, configured entirely with per-app **data** (no backend change, no schema).
>
> ⭐ **Scope is the layer that fences doc READS by cohort.** Per-doc ACL
> arrays also fence `/app/doc/list` and `/app/doc/get` (since 2026-11-17,
> [acl-model.md §5](acl-model.md)), but only on rows whose arrays name
> someone — a row created with empty arrays is readable by every app Reader.
> So if your requirement is "user A must not *see* user B's rows", scope (or
> a resource-level ACL) is the dependable way to get it, not a per-doc
> `readers` list you must remember to fill on every write.
>
> Scope fences `/app/doc/*` and, through the `_files` entry (§6), `/app/file/*`.
> It does **not** fence opening an anonymous share link (`/app/share/claim` — creating
> one is fenced, at PII level Full), F3 attachments
> (`/app/f3/*`) or signed-source writes (`/ingest`) — see the
> table in [acl-model.md §1](acl-model.md#1-tldr). Scope applies to every caller
> — owner and Managers included — but it is not a boundary
> against anyone at Designer level or above, because they can rewrite bindings,
> their own included (§7).

---

## 1. Why scope exists (vs a role token per row)

[acl-model.md §11](acl-model.md) shows the pure-ACL way to fence a school: mint one
role per `(school × class × student)` and drop `[r_...]` tokens onto every row.
That works, but it explodes when the fence is a **data field** every row already
carries:

- 5,000 students × a `parent_of_<id>` role each = 5,000 roles to mint and keep in
  sync, and every attendance row needs the right token stamped on write.
- With scope you declare **once**: *"the `student` resource is fenced by its
  `parent_id` column; a parent is bound to their own ids"* — and the server
  automatically restricts every read to rows whose `parent_id` is one of this
  parent's ids.
  New rows are fenced by their data, not by a token someone remembered to stamp.

Use **role tokens** (ACL) for *"who can act on this KIND of thing"* and coarse
membership. Use **scope** for *"which ROWS, by a field the data already has"* —
multi-tenant SaaS (`company_id`), org hierarchies (`region → team → own`),
per-owner records (`owner_id`). They **compose**: both must pass.

---

## 2. The config: `scope`

Scope is part of the app's ACL configuration, under `scope`, with two keys:

```jsonc
"scope": {
  "field_map": {
    "<resource_ma>": {          // one entry per resource you want fenced
      "S":  "company_id",       // column for scope tier S
      "O":  "owner_id",         // column for "own records"
      "own_param": "owner_ids"  // params key holding the O id-list
    }
  },
  "bindings": {
    "<user_tid>": [             // canonical `u-…` tid; what each user may see
      { "scope": "S", "params": { "S": "acme" },              "role_code": "cs"  },
      { "scope": "O", "params": { "owner_ids": ["u-bob"] },   "role_code": "rep" }
    ]
  }
}
```

- **`field_map`** maps each **resource** to which **column** implements each scope
  tier. Set it, and that resource is opted into scope.
- **`bindings`** maps each **user** to a list of grants. A grant names a **scope
  code** + the **value(s)** the user is allowed. Users who hold several positions at once
  get all their bindings **OR-ed** (union).

You read/write this via [`/app/scope/get`](api-reference.md) and
[`/app/scope/set`](api-reference.md) (Designer-level) — see §7.

---

## 3. Scope codes — a fixed, domain-neutral vocabulary

A binding names a **code**; the engine maps it to `field_map[code] = params[code]`:

| Code | Shape | Resolves to |
|------|-------|-------------|
| `G`  | global               | matches **every** row (this binding) |
| `W`  | tier-1 (widest)      | `field_map["W"] = params["W"]` |
| `S`  | tier-2               | `field_map["S"] = params["S"]` |
| `C`  | tier-3 (narrowest)   | `field_map["C"] = params["C"]` |
| `M`  | multi at tier-3      | `field_map["C"] = ANY(params["M"])` |
| `O`  | own records          | `field_map["O"] = ANY(params[own_param])` |
| `N`  | none                 | matches **no** row (hard block) |

`W`/`S`/`C` are just a **3-level containment hierarchy**, widest → narrowest — use
as many as you need. `M` is the multi-value form of `C`. `O` fences to a list of
ids the caller owns. **The letters carry no built-in meaning** — a CRM reads `S`
as "company" and `C` as "team"; a school reads `W`/`S`/`C` as "ward / school /
class". Pick whichever tiers fit; ignore the rest.

### Generic vs legacy keys (both accepted)

Each code resolves its column + value **generically first** (keyed by the code
itself), then falls back to a **legacy school-flavoured alias**. Both forms work
forever, so older configs keep running unchanged:

| Code | Generic column key | Legacy alias | Generic params key | Legacy params key |
|------|--------------------|--------------|--------------------|-------------------|
| `W`  | `"W"`  | `"ward"`      | `"W"` | `"ward_code"`   |
| `S`  | `"S"`  | `"school"`    | `"S"` | `"school_code"` |
| `C`  | `"C"`  | `"class"`     | `"C"` | `"class_code"`  |
| `M`  | `"C"` (col) | `"class"` | `"M"` | `"class_codes"` |
| `O`  | `"O"`  | `"own_field"` | via `own_param` | via `own_param` (default `"student_ids"`) |

**New apps: use the generic keys** (`"S"`, `"O"`, …) and stay domain-neutral.

---

## 4. Two complete examples

### CRM — users see only their company's rows; reps see only their own

```jsonc
"scope": {
  "field_map": {
    "deal": { "S": "company_id", "O": "owner_id", "own_param": "owner_ids" }
  },
  "bindings": {
    "u-alice": [ { "scope": "S", "params": { "S": "acme" },            "role_code": "cs"  } ],
    "u-bob":   [ { "scope": "O", "params": { "owner_ids": ["u-bob"] }, "role_code": "rep" } ]
  }
}
```
→ Alice reads every `deal` where `company_id = 'acme'`; Bob reads only deals where
`owner_id = 'u-bob'`. No role tokens, no per-row stamping.

### School — parent sees own child; teacher sees own class; ward officer spans a ward

```jsonc
"scope": {
  "field_map": {
    "student": { "W": "ward_code", "S": "school_code", "C": "class_code",
                 "O": "student_id", "own_param": "student_ids" }
  },
  "bindings": {
    "u-parent":  [ { "scope": "O", "params": { "student_ids": ["s-101"] } } ],
    "u-teacher": [ { "scope": "C", "params": { "class_code": "7A1" } } ],
    "u-ward":    [ { "scope": "W", "params": { "ward_code": "NgocHa" } } ],
    "u-multi":   [ { "scope": "M", "params": { "class_codes": ["7A1","7A2"] } } ]
  }
}
```

---

## 5. How resolution works

On every `/app/doc/*` call for a fenced resource:

1. The server loads the caller's bindings for that app.
2. Each binding compiles to a predicate (column equals a value, column is one of
   a list, or always / never). Bindings are **OR-ed** (a user with two bindings
   sees the union).
3. On **`list`** the predicate is `AND`-ed into the query filter — out-of-scope
   rows simply don't come back (no existence leak). On **`get`** it is checked
   against the row: an out-of-scope tid answers `access_denied` while a missing one
   answers `not_found`, so `get` does reveal whether a tid exists.
4. On **writes** it's checked against the row: create needs the new row
   in-scope; update needs **both** the current row **and** the new `data` body
   in-scope (so you can't scope-move a row out from under yourself). `update`
   replaces the row's level-0 data wholesale — it does not merge — so **resend
   the scope column(s) with every update that carries `data`**, or it is refused.
   `upsert` applies the same double check on its update branch; `create-batch`
   (like `create`) checks each new row; `del` and `acl-set` check the current row
   only.

The predicate is evaluated against the row's **level-0 (unencrypted) fields**.
A scope column must therefore be declared `level: 0` — an encrypted field cannot
fence anything, because the server would have to decrypt every row to filter.

Edge cases (all fail-safe):
- User has **no** bindings → sees **zero** rows (deny-by-default), not an error.
- A binding maps to a column missing from `field_map` → that binding matches
  no rows (no error, no accidental open).
- A **`G`** binding matches every row (use sparingly — that's "see everything").
- On update, the second check only runs when the request actually carries a
  `data` body. An ACL-only update skips it — harmless, since nothing can move.

---

## 6. Activation — scope ships **dark** by default

Three conditions, **all** required, before scope enforces anything:

1. **Scope enforcement is available and enabled on your deployment.** Where it
   is not, scope is bypassed entirely, so you can ship config first and enforce
   later; your app needs no change when enforcement is enabled.
2. **Per-app opt-in** — the scope `field_map` (set via `/app/scope/set`) is present *and* non-empty. An
   empty object counts as not opted in. Apps that never set it are unaffected even
   when enforcement is on.
3. **Resource in `field_map`** — a resource with no entry is **default-deny** for a
   scoped app (rather than silently open): `scope_not_configured`, HTTP 400.

**Opting in also fences files.** `/app/file/*` resolves the pseudo-resource
`_files` (rows are matched on the file's `scope_attrs`), so add a `_files`
entry or the file endpoints (`list`, `get`, `upload`, `save`, `sign-url`,
`del`, `rename`, `acl-set`) answer `scope_not_configured`.
Public forms use a `_form` entry (matched on each form's `scope_attrs`) and chat
uses a `_chat` entry (matched on each room config's `scope_attrs`); a missing
entry answers `scope_not_configured` on that surface too.

**Confirming it's live.** The `/app/doc/list` response carries
`meta.scope_filter_applied`. Note the shape of that signal:

- When scope is **not** enforced (enforcement off on the deployment, app not opted in), there is
  **no `meta` key at all** — so "`scope_filter_applied` is absent" means *not
  enforced*, which is exactly the case you must not mistake for a pass.
- When enforced, its value is an object such as
  `{"enforced": true, "bindings_count": 2, "roles": [...]}`, or
  `{"enforced": true, "reason": "no_bindings", "bindings_count": 0}` for a user
  with nothing bound.

**Scope config changes apply on the next request.** There is no delay to wait
out after `/app/scope/set`.

---

## 7. Endpoints

**`POST /app/scope/get`** — Designer-level. `{ app_tid }` →

```jsonc
{ "result": true, "app_tid": "a_xxx",
  "field_map":   { ... },   // verbatim; app config, no PII
  "my_bindings": [ ... ],   // ONLY the caller's own bindings
  "timestamp":   1700000000000 }
```

Both fields sit at the **top level**, not under `data`. Unset scope returns
`{}` / `[]` — the same shape as a fresh app, so a sync script can treat "no
scope yet" like "no diff". Even a Designer cannot read *another* user's bindings
through this endpoint.

**`POST /app/scope/set`** — Designer-level. Three patch modes, applied in this
order (`field_map`, then `bindings`, then `bindings_patch`):
```jsonc
{ "app_tid": "a_xxx",
  "field_map": { ... },              // replace the whole field_map (omit or null
                                     //   = keep; send {} to clear, which also
                                     //   turns scope off for the app)
  "bindings":  { ... },              // replace ALL bindings (null = keep, {} = clear)
  "bindings_patch": {                // OR: per-user patch (merge/clear one user)
     "u-alice": [ ... ],             //   set alice's bindings
     "u-bob":   null                 //   clear bob's bindings
  } }
→ { "result": true,
    "data": { "app_tid", "bindings_count", "field_map_size" },
    "timestamp": ... }
```
⚠ **Anyone at Designer level can rewrite any user's bindings — their own
included** (for example, grant themselves `G`). Scope is a fence for Readers and
Editors; it is not a boundary against Designers, Managers or the owner.

Validation errors (all HTTP 400): `scope_field_map_invalid`,
`scope_bindings_invalid`, `scope_bindings_patch_invalid`, and
`scope_bindings_patch_invalid_value` when a patch entry is neither an array nor
`null`.

---

## 8. Scope carries a PII level too

A binding may declare a **`pii_level`** that narrows what an in-scope row shows —
e.g. an aggregate role that may count students but not see their names. Three
values, and anything unrecognised falls back to `F`:

| Value | Meaning |
|---|---|
| `"F"` / `"Full"` | the row comes back unchanged (default) |
| `"M"` / `"Masked"` | fields listed in that resource's `pii_fields` are masked |
| `"A"` / `"Aggregate"` | the row is dropped from `list`; `get` refuses it |

When multiple bindings match a row, the caller gets the **least-strict** level
(`F` beats `M` beats `A`).

Two behaviours to design around:

- On `/app/doc/list`, `A`-level rows are **silently dropped** and the count
  appears as `meta.pii_aggregate_dropped`. An aggregate caller therefore sees a
  short page, not an error.
- On `/app/doc/get`, an `A`-level caller gets HTTP 400 `pii_aggregate_only` —
  **unless** they send an `X-Audit-Reason` header, which escalates the read to
  Full and records it with `drill_down=true` and the reason text. This is a
  deliberate break-glass path; assume an `A` role can reach Full data by stating
  a reason, and that both the escalation and the refusal are logged.

And one rule that follows from the levels: **a `where` filter on a field in
`pii_fields` only matches rows the caller reads at `F`.** Otherwise "does
`phone = 0987654321` match?" would tell an `M` or `A` caller the value they are
not shown. A caller with some `F` binding gets the `F` rows that match (the
others look exactly like no match); a caller with none gets HTTP 400
`cannot_filter_pii_field`. The WASM `host_query` bridge applies the same rule.

See [security-model.md §5](security-model.md) for the masking rules and the
`pii_fields` declaration this rides on.

---

## 9. Gotchas

1. **Scope is `AND`-ed with ACL, not instead of it.** A caller still needs
   app-level Reader, the resource ACL and the per-row ACL (on reads, and on
   `update`/`del`/`acl-set` and `upsert`'s update branch). Scope only
   *subtracts* rows.
2. **`field_map` columns must be columns the row actually has**, and must be
   **level 0** (unencrypted). A typo → that binding matches no rows. Three more
   conditions. Scope values on the **row** must be JSON strings, or `list`
   and `get`/writes disagree — a numeric `42` shows in
   `list` but is refused on `get`. Values in a **binding** must be strings
   too: a non-string value makes that binding match no rows on both paths (the
   user sees nothing). Column names must match `[A-Za-z0-9_]+`: a bad name
   hides every row from `list` while `get`/writes can still match.
3. **No bindings = no rows.** Don't forget to bind a user, or they see nothing —
   and it will look like an empty dataset, not a permission error.
4. **`G` is "see everything"** — reserve it for admin/service roles.
5. **It's opt-in, and enforcement may be unavailable on a deployment** — check that `meta.scope_filter_applied` is
   *present* before trusting the fence in a security-sensitive flow. A missing
   `meta` key means scope did nothing.
6. **Bindings are keyed by the canonical `u-…` tid.** A legacy `u_…` key never
   matches, and that user sees zero rows.
7. **A binding's `pii_level` can still expose Full data** via the
   `X-Audit-Reason` break-glass on `/app/doc/get` (§8). It is logged, not blocked.
