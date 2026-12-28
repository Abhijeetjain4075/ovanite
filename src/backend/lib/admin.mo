import Char "mo:core/Char";
import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Types "../types/admin";

module {
  /// Hard cap on total registered admin records (including the owner).
  public let maxAdminCount : Nat = 50;

  let managementCanisterText : Text = "aaaaa-aa";

  /// Canonical textual form of the exact Internet Identity principal allowed
  /// to bootstrap ownership. A text value keeps this a static module constant;
  /// Principal.fromText is a runtime conversion and is not valid in a static
  /// library/module initializer. Compare against principal.toText()
  /// instead of parsing untrusted or misconfigured configuration at call time.
  ///
  /// IMPORTANT: null is the secure default and deliberately disables owner
  /// bootstrap. Set this to the verified operator principal's canonical text
  /// before deploying the backend. Never authorize ownership using a
  /// caller-supplied email: Internet Identity does not bind that text to identity.
  public let ownerPrincipalText : ?Text = null;

  /// Email is retained only as a secondary operator-facing consistency check.
  /// It is NOT an authentication factor and must never authorize ownership.
  public let ownerEmail : Text = "therealabhijeetjain@gmail.com";

  func isPrincipalTextChar(c : Char) : Bool {
    let code = c.toNat32();
    (code >= 0x30 and code <= 0x39) or (code >= 0x61 and code <= 0x7a) or c == '-';
  };

  func isValidPrincipalText(text : Text) : Bool {
    let len = text.size();
    if (len < 5 or len > 63) { return false };
    if (text.startsWith(#char '-') or text.endsWith(#char '-')) { return false };
    var hasDash = false;
    var prevDash = false;
    for (c in text.chars()) {
      if (not isPrincipalTextChar(c)) { return false };
      if (c == '-') {
        if (prevDash) { return false };
        hasDash := true;
        prevDash := true;
      } else {
        prevDash := false;
      };
    };
    hasDash;
  };

  /// Returns the trimmed configured owner principal text when it is valid,
  /// non-empty, and not a reserved IC pseudo-principal, or `null` otherwise.
  func configuredOwnerPrincipalText() : ?Text {
    switch (ownerPrincipalText) {
      case null { null };
      case (?raw) {
        let trimmed = raw.trim(#predicate(Char.isWhitespace));
        if (
          trimmed == "" or
          trimmed == managementCanisterText or
          trimmed == "2vxsx-fae" or
          not isValidPrincipalText(trimmed)
        ) {
          null;
        } else {
          ?trimmed;
        };
      };
    };
  };

  /// True only when an operator principal has been explicitly configured.
  public func isOwnerBootstrapConfigured() : Bool {
    configuredOwnerPrincipalText() != null;
  };

  /// True only when principal matches the explicitly configured owner.
  public func isConfiguredOwner(principal : Principal) : Bool {
    if (principal.isAnonymous()) { return false };
    let text = principal.toText();
    if (text == managementCanisterText) { return false };
    switch (configuredOwnerPrincipalText()) {
      case null { false };
      case (?expected) { text == expected };
    };
  };

  /// Returns every active admin (excluding stale revoked owner records),
  /// owner first then by `addedAt`, then by `principal`.
  public func listAdmins(admins : Map.Map<Principal, Types.Admin>) : [Types.Admin] {
    let all = admins.values().toArray().filter(func(a) {
      if (a.isOwner) { isConfiguredOwner(a.principal) } else { true };
    });
    all.sort(func(a, b) {
      if (a.isOwner and not b.isOwner) { #less }
      else if (b.isOwner and not a.isOwner) { #greater }
      else if (a.addedAt < b.addedAt) { #less }
      else if (a.addedAt > b.addedAt) { #greater }
      else { Principal.compare(a.principal, b.principal) };
    });
  };

  /// Returns the active admin record for `principal`, filtering stale owner
  /// rows after an `ownerPrincipalText` rotation.
  public func getAdmin(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
  ) : ?Types.Admin {
    switch (admins.get(principal)) {
      case null { null };
      case (?existing) {
        if (existing.isOwner and not isConfiguredOwner(principal)) { null } else { ?existing };
      };
    };
  };

  /// Returns whether the `admins` map is empty.
  public func isEmpty(admins : Map.Map<Principal, Types.Admin>) : Bool {
    admins.size() == 0;
  };

  /// Returns whether the currently configured owner principal already holds an
  /// active owner record in `admins`.
  public func hasActiveOwner(admins : Map.Map<Principal, Types.Admin>) : Bool {
    for (existing in admins.values()) {
      if (existing.isOwner and isConfiguredOwner(existing.principal)) {
        return true;
      };
    };
    false;
  };

  /// Records a non-owner admin with `role`. The special `#owner` role is
  /// reserved for the owner bootstrap/rotation and can never be delegated.
  /// Returns `false` when the principal is anonymous/management canister,
  /// already exists, `role == #owner`, or the admin roster cap is reached.
  public func addAdmin(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
    email : ?Text,
    role : Types.AdminRole,
    now : Nat,
  ) : Bool {
    if (role == #owner) { return false };
    if (principal.isAnonymous() or principal.toText() == managementCanisterText) {
      return false;
    };
    switch (admins.get(principal)) {
      case (?_) { false };
      case null {
        if (admins.size() >= maxAdminCount) { return false };
        admins.add(principal, {
          principal;
          email;
          isOwner = false;
          role;
          addedAt = now;
        });
        true;
      };
    };
  };

  /// Records only the explicitly preconfigured owner principal. Returns false
  /// when bootstrap is unconfigured, the caller is not the configured owner,
  /// or the currently configured owner has already claimed. When
  /// `ownerPrincipalText` was rotated to a new principal, atomically removes
  /// stale `isOwner` records before installing the new owner.
  public func claimOwner(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
    email : ?Text,
    now : Nat,
  ) : Bool {
    if (not isConfiguredOwner(principal)) { return false };
    if (hasActiveOwner(admins)) { return false };
    let staleOwners = admins.values().toArray().filter(func(a) {
      a.isOwner and not isConfiguredOwner(a.principal);
    });
    for (stale in staleOwners.values()) {
      admins.remove(stale.principal);
    };
    admins.add(principal, {
      principal;
      email;
      isOwner = true;
      role = #owner;
      addedAt = now;
    });
    true;
  };

  /// Removes an admin. Refuses to remove the owner. Returns whether a record
  /// was removed.
  public func removeAdmin(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
  ) : Bool {
    switch (admins.get(principal)) {
      case null { false };
      case (?existing) {
        if (existing.isOwner and isConfiguredOwner(principal)) { false } else {
          admins.remove(principal);
          true;
        };
      };
    };
  };

  /// Changes an admin's role. Refuses to change the owner's role. Returns the
  /// updated record, or `null` when the principal is not an admin or is the
  /// owner.
  public func setAdminRole(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
    role : Types.AdminRole,
  ) : ?Types.Admin {
    switch (admins.get(principal)) {
      case null { null };
      case (?existing) {
        // Owner is a unique authority, not a role that can be assigned to
        // another admin. Reject both demoting the owner and promoting anyone
        // else to the special owner role.
        if (existing.isOwner or role == #owner) { null } else {
          let updated : Types.Admin = {
            principal = existing.principal;
            email = existing.email;
            isOwner = existing.isOwner;
            role;
            addedAt = existing.addedAt;
          };
          admins.add(principal, updated);
          ?updated;
        };
      };
    };
  };

  /// Returns whether `principal` is an active registered admin.
  /// A stored owner record only remains valid while `principal` still matches
  /// `ownerPrincipalText`, so rotating the configured owner revokes the prior
  /// owner's read access immediately.
  /// Registration permits protected reads; write permission is checked
  /// separately so `#viewer` remains read-only.
  public func isAdmin(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
  ) : Bool {
    switch (admins.get(principal)) {
      case (?existing) {
        if (existing.isOwner) { isConfiguredOwner(principal) } else { true };
      };
      case null { false };
    };
  };

  /// Returns whether a principal may mutate site content or submissions.
  /// The unique configured owner can write; among delegated admins, only
  /// `#editor` can.
  public func canEditContent(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
  ) : Bool {
    switch (admins.get(principal)) {
      case (?existing) {
        if (existing.isOwner) { isConfiguredOwner(principal) } else { existing.role == #editor };
      };
      case null { false };
    };
  };

  /// Returns whether `principal` is the owner.
  public func isOwner(
    admins : Map.Map<Principal, Types.Admin>,
    principal : Principal,
  ) : Bool {
    switch (admins.get(principal)) {
      case (?existing) { existing.isOwner and isConfiguredOwner(principal) };
      case null { false };
    };
  };
};
