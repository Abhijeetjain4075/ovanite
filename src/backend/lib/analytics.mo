import Map "mo:core/Map";
import List "mo:core/List";
import Char "mo:core/Char";
import Text "mo:core/Text";
import Types "../types/analytics";

module {
  /// Maximum accepted byte length of raw route input before scanning.
  public let maxRawPathBytes : Nat = 512;

  /// Maximum accepted length of a normalized route path, in characters/bytes.
  public let maxPathLength : Nat = 128;

  /// Maximum number of distinct tracked route paths stored in canister state.
  public let maxTrackedRoutes : Nat = 1_000;

  func isBidiControl(c : Char) : Bool {
    let code = c.toNat32();
    (code >= 0x202a and code <= 0x202e) or (code >= 0x2066 and code <= 0x2069);
  };

  func isDisallowedChar(c : Char) : Bool {
    let code = c.toNat32();
    c.isWhitespace() or
    code < 0x20 or
    code == 0x7f or
    isBidiControl(c) or
    c == '%' or
    c == '\\';
  };

  func asciiLower(value : Text) : Text {
    let out = List.empty<Char>();
    for (c in value.chars()) {
      let code = c.toNat32();
      if (code >= 0x41 and code <= 0x5a) {
        out.add((code + 0x20).toChar());
      } else {
        out.add(c);
      };
    };
    Text.fromIter(out.values());
  };

  /// Normalizes and validates a raw route path.
  ///
  /// Returns the canonical path when it is a countable public route, or `null`
  /// when it must not be counted. The rules are deliberately conservative so
  /// arbitrary caller input cannot create unbounded state or bypass admin
  /// exclusion:
  ///
  /// - raw input exceeding `maxRawPathBytes` is rejected before scanning;
  /// - surrounding whitespace is trimmed;
  /// - the path must start with `/`;
  /// - a query string (`?`) or fragment (`#`) is stripped;
  /// - `%`, `\`, embedded whitespace, control chars, bidi overrides, and dot
  ///   segments (`.` / `..`) are rejected;
  /// - duplicate slashes are collapsed and trailing slashes (except `/`) removed;
  /// - the path must be non-empty and at most `maxPathLength` chars/UTF-8 bytes;
  /// - admin routes (any ASCII case-variant under `/admin`) are rejected.
  public func normalizePath(raw : Text) : ?Types.RoutePath {
    // Reject oversized raw input before trimming or iterating.
    if (raw.encodeUtf8().size() > maxRawPathBytes) {
      return null;
    };

    let trimmed = raw.trim(#predicate(Char.isWhitespace));
    if (not trimmed.startsWith(#char '/')) {
      return null;
    };

    let segments = List.empty<Text>();
    let current = List.empty<Char>();
    for (c in trimmed.chars()) {
      if (c == '?' or c == '#') {
        break;
      };
      if (c == '/') {
        if (current.size() > 0) {
          let seg = Text.fromIter(current.values());
          if (seg == "." or seg == "..") {
            return null;
          };
          segments.add(seg);
          current.clear();
        };
      } else {
        if (isDisallowedChar(c)) {
          return null;
        };
        current.add(c);
      };
    };
    if (current.size() > 0) {
      let seg = Text.fromIter(current.values());
      if (seg == "." or seg == "..") {
        return null;
      };
      segments.add(seg);
    };

    let collapsed = "/" # segments.values().join("/");
    if (collapsed.size() == 0 or
        collapsed.size() > maxPathLength or
        collapsed.encodeUtf8().size() > maxPathLength) {
      return null;
    };

    let folded = asciiLower(collapsed);
    if (folded == "/admin" or folded.startsWith(#text "/admin/")) {
      return null;
    };

    ?collapsed;
  };

  /// Records one view of `raw` and returns the outcome.
  ///
  /// The counter is additive: a valid path increments its aggregate total by
  /// exactly one, so repeated calls are safe and never create per-visitor rows.
  /// An invalid, admin, or over-cap new path is ignored and stores nothing.
  public func recordView(
    views : Map.Map<Types.RoutePath, Types.RouteViews>,
    raw : Text,
    now : Types.Timestamp,
  ) : Types.RecordViewResult {
    let path = switch (normalizePath(raw)) {
      case (?p) { p };
      case null { return #ignored };
    };

    let updated = switch (views.get(path)) {
      case (?existing) {
        {
          path = existing.path;
          views = existing.views + 1;
          firstSeenAt = existing.firstSeenAt;
          lastSeenAt = now;
        };
      };
      case null {
        if (views.size() >= maxTrackedRoutes) {
          return #ignored;
        };
        {
          path;
          views = 1;
          firstSeenAt = now;
          lastSeenAt = now;
        };
      };
    };

    views.add(path, updated);
    #recorded(updated);
  };

  /// Returns the aggregate total for a normalized path, or `null` when the
  /// path has never been recorded.
  public func getViews(
    views : Map.Map<Types.RoutePath, Types.RouteViews>,
    raw : Text,
  ) : ?Types.RouteViews {
    switch (normalizePath(raw)) {
      case (?path) { views.get(path) };
      case null { null };
    };
  };

  /// Returns every recorded route with its aggregate total, ordered by path.
  public func listViews(
    views : Map.Map<Types.RoutePath, Types.RouteViews>,
  ) : [Types.RouteViews] {
    views.values().toArray().sort(func(a, b) {
      Text.compare(a.path, b.path);
    });
  };
};
