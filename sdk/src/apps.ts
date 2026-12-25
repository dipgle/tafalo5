// AppsClient — the spine root (`apps`) + membership plane.
//
// `/app/update` is dual-purpose: a body WITHOUT `tid` creates a new app;
// WITH `tid` it edits. The ACL arrays (managers/designers/editors/readers/
// deletable/noaccess) are set via `/app/acl-set`. Members are users mapped
// into per-app roles or granted directly.

import type { HttpCore } from "./http.js";

export type AppPermLevelName = "owner" | "manager" | "designer" | "editor" | "reader";

/** The browser features `Permissions-Policy` names — the only values `/app/update` accepts in `browser_features`. */
export type BrowserFeature =
  | "geolocation"
  | "microphone"
  | "camera"
  | "payment"
  | "usb"
  | "magnetometer"
  | "gyroscope"
  | "accelerometer";

/** State of an ownership offer, judged against the clock. */
export type OwnershipOfferStatus = "pending" | "accepted" | "declined" | "cancelled" | "expired" | "void";

/** What `transferOwnership` returns: the offer just filed. */
export interface OwnershipOfferFiled {
  offer_tid: string;
  app_tid: string;
  status: "pending";
  from: string;
  to: string;
  to_username: string;
  kept_old_as_manager: boolean;
  /** Epoch ms. */
  expires_at: number;
}

/** The app's latest offer, as its owner sees it. */
export interface OwnershipOffer {
  offer_tid: string;
  status: OwnershipOfferStatus;
  to: string;
  to_username: string | null;
  keep_old_as_manager: boolean;
  reason: string | null;
  created_at: number;
  expires_at: number;
  decided_at: number | null;
}

/** An open offer made to the signed-in user. */
export interface ReceivedOwnershipOffer {
  offer_tid: string;
  app_tid: string;
  app_name: string;
  from: string;
  from_username: string | null;
  keep_old_as_manager: boolean;
  reason: string | null;
  created_at: number;
  expires_at: number;
}

/** What `acceptOwnershipOffer` returns. */
export interface OwnershipOfferAccepted {
  offer_tid: string;
  status: "accepted";
  app_tid: string;
  from: string;
  to: string;
  kept_old_as_manager: boolean;
}

export interface AppConfig {
  tid: string;
  name?: string;
  description?: string;
  icon?: string;
  author?: string;
  /** The caller's level on this app (`/app/get`). */
  my_level?: AppPermLevelName;
  /** Path served for every unknown URL (single-page apps), or null. */
  single_page?: string | null;
  /** Path served on 404, or null. */
  error_page?: string | null;
  /**
   * Declared data region code, or null when not declared. A preference
   * recorded for contracts/filings — NOT a storage guarantee. Read-only:
   * set by a platform operator, never by `update()`.
   */
  region?: string | null;
  /** Resolved Vietnamese / English label for `region`, or null. */
  region_label_vi?: string | null;
  region_label_en?: string | null;
  /** Browser features this app's own pages may use (`feature=(self)` in Permissions-Policy); empty = all off. */
  browser_features?: BrowserFeature[];
  domains_quota?: { max: number; used: number };
  managers?: string[];
  designers?: string[];
  editors?: string[];
  readers?: string[];
  deletable?: string[];
  noaccess?: string[];
  [k: string]: unknown;
}

export interface AppMember {
  user_tid: string;
  username: string | null;
  display_name: string | null;
  email?: string | null;
  phone?: string | null;
  created_at?: number;
  /** The user id is in an ACL but the account no longer exists. */
  stale?: boolean;
  /**
   * Fields that are stored but this server cannot decrypt — their value is
   * `null` here without meaning "never set".
   */
  unreadable?: Array<"email" | "display_name" | "phone">;
  [k: string]: unknown;
}

export interface AppAcl {
  managers?: string[];
  designers?: string[];
  editors?: string[];
  readers?: string[];
  deletable?: string[];
  noaccess?: string[];
}

export class AppsClient {
  constructor(private readonly http: HttpCore) {}

  /** Apps the current user belongs to. */
  list(): Promise<AppConfig[]> {
    return this.http.post<AppConfig[]>("/app/list", {});
  }

  /** One app's settings, including its ACL arrays and the caller's `my_level`. */
  get(appTid: string): Promise<AppConfig> {
    return this.http.post<AppConfig>("/app/get", { tid: appTid });
  }

  /** Create a new app (omit `tid`). Only name/description/icon are honored
   *  in `data` — ACL fields here are REJECTED (use `setAcl`). */
  create(data: { name?: string; description?: string; icon?: string }): Promise<AppConfig> {
    return this.http.post<AppConfig>("/app/update", { data });
  }

  /**
   * Edit an app (Manager). `single_page` / `error_page` name a path served
   * for unknown URLs / on 404; pass `""` to clear. `browser_features`
   * replaces the list of browser features the app's own pages may use
   * (`[]` = all off; an unknown name refuses the update with
   * `validation_browser_feature_unknown`). ACL changes go through `setAcl`.
   */
  update(
    tid: string,
    data: {
      name?: string;
      description?: string;
      icon?: string;
      single_page?: string;
      error_page?: string;
      browser_features?: BrowserFeature[];
    },
  ): Promise<AppConfig> {
    return this.http.post<AppConfig>("/app/update", { tid, data });
  }

  /**
   * Delete an app (Owner). The first call soft-deletes it; calling again on
   * a soft-deleted app destroys it and all its data for good.
   */
  del(appTid: string): Promise<void> {
    return this.http.post("/app/del", { tid: appTid }).then(() => undefined);
  }

  /**
   * Offer the app to another user (Owner only). This files an offer —
   * nothing changes yet: the app changes hands only when the person named
   * accepts it (`/app/transfer-ownership/accept`) within 7 days, and the
   * owner can withdraw it before then (`/app/transfer-ownership/cancel`).
   * One open offer per app (409 `offer_pending`). On acceptance the previous
   * owner loses access unless `keepOldAsManager: true` was passed, which
   * keeps them as a Manager. Resolves to the filed offer, or `null` when
   * you named yourself (already the owner — nothing filed).
   *
   * Filing the offer takes fresh authentication (proof you are present
   * now). With no proof the server answers
   * `code: "password_required"`; pass `password`. When the account also has
   * 2FA on, the next refusal is `code: "totp_required"` — pass `code` (a TOTP
   * or backup code) alongside the password.
   */
  transferOwnership(
    appTid: string,
    newOwnerTid: string,
    opts: {
      keepOldAsManager?: boolean;
      reason?: string;
      password?: string;
      code?: string;
    } = {},
  ): Promise<OwnershipOfferFiled | null> {
    return this.http
      .post<OwnershipOfferFiled | undefined>("/app/transfer-ownership", {
        app_tid: appTid,
        new_owner_tid: newOwnerTid,
        ...(opts.keepOldAsManager ? { keep_old_as_manager: true } : {}),
        ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
        ...(opts.password ? { password: opts.password } : {}),
        ...(opts.code ? { code: opts.code } : {}),
      })
      .then((d) => d ?? null);
  }

  /**
   * The app's latest ownership offer (Owner), or `null` if there has never
   * been one. A pending offer past `expires_at` reads `expired`.
   */
  ownershipOffer(appTid: string): Promise<OwnershipOffer | null> {
    return this.http.post<OwnershipOffer | null>("/app/transfer-ownership/pending", { app_tid: appTid });
  }

  /** Withdraw the app's open ownership offer (Owner). None open → 409 `no_pending_offer`. */
  cancelOwnershipOffer(appTid: string): Promise<void> {
    return this.http
      .post("/app/transfer-ownership/cancel", { app_tid: appTid })
      .then(() => undefined);
  }

  /**
   * Open ownership offers made to the signed-in user. Offers that expired,
   * whose app was deleted, or that the offerer can no longer give are left out.
   */
  receivedOwnershipOffers(): Promise<ReceivedOwnershipOffer[]> {
    return this.http.post<ReceivedOwnershipOffer[]>("/app/transfer-ownership/received", {});
  }

  /**
   * Accept an ownership offer made to you — the app changes hands here.
   * Must be a signed-in person (a service token is refused). An unverified
   * email on record → `email_not_verified` and the offer stays open.
   * 409 `offer_not_open` (answered, withdrawn, expired, or not yours) or
   * `offer_void` (the app was deleted or changed hands another way).
   */
  acceptOwnershipOffer(offerTid: string): Promise<OwnershipOfferAccepted> {
    return this.http.post<OwnershipOfferAccepted>("/app/transfer-ownership/accept", { offer_tid: offerTid });
  }

  /** Decline an ownership offer made to you; nothing changes. Not open → 409 `offer_not_open`. */
  declineOwnershipOffer(offerTid: string): Promise<void> {
    return this.http
      .post("/app/transfer-ownership/decline", { offer_tid: offerTid })
      .then(() => undefined);
  }

  // ---- ACL + members -------------------------------------------------

  /**
   * Replace some of the app's ACL arrays (Manager). Each array you pass
   * replaces the stored one; arrays you omit are kept. Role ids may be sent
   * raw (`r-…`); the server stores them as `[r-…]`.
   */
  setAcl(appTid: string, acl: AppAcl): Promise<void> {
    return this.http.post("/app/acl-set", { app_tid: appTid, ...acl }).then(() => undefined);
  }

  /**
   * One page of the app's members (Designer). Filter with `search` (username)
   * or `roleFilter` (a role tid, or `"__direct"` for members granted
   * directly). Pass the returned `nextOffset` as `offset` for the next page.
   */
  async members(
    opts: { search?: string; roleFilter?: string; limit?: number; offset?: number } = {},
  ): Promise<{ members: AppMember[]; total: number; nextOffset: number | null }> {
    const env = await this.http.postEnvelope<{ data: AppMember[]; total: number; next_offset: number | null }>(
      "/app/member/list",
      {
        ...(opts.search !== undefined ? { search: opts.search } : {}),
        ...(opts.roleFilter !== undefined ? { role_filter: opts.roleFilter } : {}),
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
      },
    );
    return { members: env.data ?? [], total: env.total, nextOffset: env.next_offset ?? null };
  }

  /**
   * Invite someone by email, optionally with roles. A new address gets a
   * sign-in link (`status: "sent"`); an address that already has an account
   * answers `status: "user_already_exists"` with its `user_tid`, and that
   * user is added to `roleTids` at once (made an app Reader when no role is
   * given) — no second call needed.
   */
  invite(input: { email: string; roleTids?: string[]; redirectTo?: string; note?: string }): Promise<{
    tid?: string;
    status: "sent" | "user_already_exists" | "would_send" | (string & {});
    user_tid?: string;
  }> {
    return this.http.post("/app/invite-user", {
      email: input.email,
      ...(input.roleTids !== undefined ? { role_tids: input.roleTids } : {}),
      ...(input.redirectTo !== undefined ? { redirect_to: input.redirectTo } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    });
  }

  /** Set a member's roles to exactly `roleTids` (Manager). */
  setMemberRoles(userTid: string, roleTids: string[]): Promise<void> {
    return this.http
      .post("/app/member/set-roles", { user_tid: userTid, role_tids: roleTids })
      .then(() => undefined);
  }

  /** Remove a user from every role and direct grant in the app (Designer). */
  removeMember(userTid: string): Promise<void> {
    return this.http.post("/app/member/remove", { user_tid: userTid }).then(() => undefined);
  }

  /**
   * Find users by username to add to the app (Designer). Case-insensitive
   * substring match on `username` only; banned accounts are excluded.
   * `query` must be at least 2 characters (else code `query_too_short`);
   * `limit` defaults to 10, max 25.
   */
  searchMembers(
    query: string,
    opts: { limit?: number } = {},
  ): Promise<Array<{ user_tid: string; username: string; display_name: string | null }>> {
    return this.http.post("/app/member/search", { query, ...opts });
  }
}
