import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Runtime "mo:core/Runtime";
import AccessControl "mo:caffeineai-authorization/access-control";
import Verify "mo:identity-attributes/Internal/Verify";

/// Safe replacement for `caffeineai-authorization/MixinAuthorization` that
/// preserves the exact Candid interface without permitting unbounded writes to
/// `accessControlState.userRoles` or `challenges`. Ovanite's authoritative
/// admin roster lives solely in `lib/admin.mo`.
mixin (
  _accessControlState : AccessControl.AccessControlState,
) {
  public shared func _internet_identity_sign_in_start() : async Blob {
    Runtime.trap("Identity attribute verification is disabled");
  };

  public shared ({ caller = _ }) func _internet_identity_sign_in_finish()
    : async Result.Result<(), Verify.Error>
  {
    #err(#FrontendOriginsNotConfigured);
  };

  public shared ({ caller = _ }) func _initialize_access_control() : async () {
    // Deliberate no-op: prevents unbounded stable-map growth from arbitrary
    // authenticated callers and ensures no caller can claim generic `#admin`.
  };

  public query ({ caller }) func getCallerUserRole() : async AccessControl.UserRole {
    if (caller.isAnonymous()) { #guest } else { #user };
  };

  public shared ({ caller = _ }) func assignCallerUserRole(
    user : Principal,
    role : AccessControl.UserRole,
  ) : async () {
    ignore user;
    ignore role;
    Runtime.trap("Unauthorized: generic access-control roles are disabled");
  };

  public query ({ caller = _ }) func isCallerAdmin() : async Bool {
    // Generic Caffeine access control is never authoritative in Ovanite.
    // Use `getCallerAdmin` / `isCallerOwner` for real admin authorization.
    false;
  };
};
