import Runtime "mo:core/Runtime";

/// Fail-closed replacement for `caffeineai-object-storage/Mixin` while object
/// storage remains disabled. Preserves the exact Candid surface without
/// exposing unauthenticated gateway-principal mutation, certificate minting,
/// unbounded blob-liveness scans, or cashier refill underflows.
mixin () {
  type _ImmutableObjectStorageRefillInformation = {
    proposed_top_up_amount : ?Nat;
  };

  type _ImmutableObjectStorageRefillResult = {
    success : ?Bool;
    topped_up_amount : ?Nat;
  };

  type _ImmutableObjectStorageCreateCertificateResult = {
    method : Text;
    blob_hash : Text;
  };

  public shared ({ caller = _ }) func _immutableObjectStorageRefillCashier(
    refillInformation : ?_ImmutableObjectStorageRefillInformation,
  ) : async _ImmutableObjectStorageRefillResult {
    ignore refillInformation;
    Runtime.trap("Object storage is disabled");
  };

  public shared ({ caller = _ }) func _immutableObjectStorageUpdateGatewayPrincipals() : async () {
    Runtime.trap("Object storage is disabled");
  };

  public query ({ caller = _ }) func _immutableObjectStorageBlobsAreLive(hashes : [Blob]) : async [Bool] {
    if (hashes.size() > 100) {
      Runtime.trap("Too many blob hashes requested");
    };
    Runtime.trap("Object storage is disabled");
  };

  public query ({ caller = _ }) func _immutableObjectStorageBlobsToDelete() : async [Blob] {
    Runtime.trap("Object storage is disabled");
  };

  public shared ({ caller = _ }) func _immutableObjectStorageConfirmBlobDeletion(blobs : [Blob]) : async () {
    ignore blobs;
    Runtime.trap("Object storage is disabled");
  };

  public shared ({ caller = _ }) func _immutableObjectStorageCreateCertificate(
    blobHash : Text,
  ) : async _ImmutableObjectStorageCreateCertificateResult {
    ignore blobHash;
    Runtime.trap("Object storage is disabled");
  };
};
