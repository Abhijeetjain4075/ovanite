import Array "mo:core/Array";
import Char "mo:core/Char";
import Runtime "mo:core/Runtime";
import Text "mo:core/Text";
import Map "mo:core/Map";
import Types "../types/submissions";

module {
  /// Hard cap on stored submissions to prevent unbounded state growth once
  /// public submission writes are enabled.
  public let maxSubmissionCount : Nat = 10_000;

  /// Defensive query response cap keeping `listSubmissions` within IC response
  /// limits while preserving the current Candid signature. A future cursor API
  /// can add paginated access without changing existing records.
  public let maxListSubmissionsLimit : Nat = 100;

  let maxRawEmailBytes : Nat = 512;
  let maxRawNameBytes : Nat = 1_024;
  let maxNameBytes : Nat = 400;
  let maxRawMessageBytes : Nat = 20_480;
  let maxMessageBytes : Nat = 10_000;
  let maxRawNoteBytes : Nat = 2_048;
  let maxNoteBytes : Nat = 1_500;

  func isBidiOrInvisible(c : Char) : Bool {
    let code = c.toNat32();
    code == 0x00ad or
    code == 0x061c or
    (code >= 0x200b and code <= 0x200f) or
    (code >= 0x202a and code <= 0x202e) or
    code == 0x2060 or
    (code >= 0x2066 and code <= 0x2069) or
    code == 0xfeff;
  };

  func isDisallowedControl(c : Char, allowLineBreaks : Bool) : Bool {
    let code = c.toNat32();
    if (isBidiOrInvisible(c)) { return true };
    if (code == 0x7f or (code >= 0x80 and code <= 0x9f)) { return true };
    if (not allowLineBreaks and (code == 0x2028 or code == 0x2029)) { return true };
    if (code < 0x20) {
      if (allowLineBreaks and (code == 0x09 or code == 0x0a or code == 0x0d)) {
        return false;
      };
      return true;
    };
    false;
  };

  func hasControlOrBidi(value : Text, allowLineBreaks : Bool) : Bool {
    for (c in value.chars()) {
      if (isDisallowedControl(c, allowLineBreaks)) {
        return true;
      };
    };
    false;
  };

  // Bound user-controlled payloads before storage. Frontend validation is for
  // usability only; a direct canister caller must not be able to bypass limits.
  func trimmed(value : Text) : Text {
    value.trim(#predicate(Char.isWhitespace));
  };

  func requireLength(value : Text, minimum : Nat, maximum : Nat, message : Text) {
    let count = Text.size(value);
    if (count < minimum or count > maximum) {
      Runtime.trap(message);
    };
  };

  func requireRawBytes(value : Text, maximumBytes : Nat, message : Text) {
    if (value.size() > maximumBytes or value.encodeUtf8().size() > maximumBytes) {
      Runtime.trap(message);
    };
  };

  func isAsciiAlpha(c : Char) : Bool {
    let code = c.toNat32();
    (code >= 0x41 and code <= 0x5a) or (code >= 0x61 and code <= 0x7a);
  };

  func isAsciiAlphaNum(c : Char) : Bool {
    let code = c.toNat32();
    (code >= 0x30 and code <= 0x39) or isAsciiAlpha(c);
  };

  func isAllowedLocalEmailChar(c : Char) : Bool {
    let code = c.toNat32();
    if (code < 0x21 or code > 0x7e) { return false };
    isAsciiAlphaNum(c) or
    c == '.' or c == '!' or c == '#' or c == '$' or c == '%' or c == '&' or
    c == '*' or c == '+' or c == '-' or c == '/' or c == '=' or c == '?' or
    c == '^' or c == '_' or c == '{' or c == '|' or c == '}' or c == '~';
  };

  func isForbiddenEmailChar(c : Char) : Bool {
    let code = c.toNat32();
    code < 0x21 or
    code > 0x7e or
    c.isWhitespace() or
    isDisallowedControl(c, false) or
    c == '?' or
    c == '&' or
    c == '#' or
    c == '<' or
    c == '>' or
    c == '/' or
    c == ':' or
    c == '(' or
    c == ')' or
    c == '[' or
    c == ']' or
    code == 0x60 or // `
    code == 0x22 or // "
    code == 0x27 or // '
    c == '%' or
    c == ',' or
    c == ';' or
    code == 0x5c; // \
  };

  func isValidDomainSegment(segment : Text) : Bool {
    let len = segment.size();
    if (len == 0 or len > 63) { return false };
    if (segment.startsWith(#char '-') or segment.endsWith(#char '-')) { return false };
    for (c in segment.chars()) {
      if (not (isAsciiAlphaNum(c) or c == '-')) { return false };
    };
    true;
  };

  func isValidTld(segment : Text) : Bool {
    if (segment.size() < 2) { return false };
    let lower = segment.toLower();
    if (lower.startsWith(#text "xn--")) {
      return segment.size() >= 6;
    };
    for (c in segment.chars()) {
      if (not isAsciiAlpha(c)) { return false };
    };
    true;
  };

  func normalizePublicEmail(value : Text) : Text {
    requireRawBytes(value, maxRawEmailBytes, "Email length is invalid");
    let email = trimmed(value);
    requireLength(email, 3, 254, "Email length is invalid");
    if (email.encodeUtf8().size() > 254) {
      Runtime.trap("Email length is invalid");
    };

    var atCount : Nat = 0;
    var localLen : Nat = 0;
    var domainLen : Nat = 0;
    var previousDot = false;
    var localEndsDot = false;
    for (c in email.chars()) {
      if (isForbiddenEmailChar(c)) {
        Runtime.trap("Email contains invalid characters");
      };
      if (c == '@') {
        atCount += 1;
        if (atCount == 1) {
          localEndsDot := previousDot;
          previousDot := false;
        };
      } else if (atCount == 0) {
        if (not isAllowedLocalEmailChar(c)) {
          Runtime.trap("Email contains invalid characters");
        };
        if (localLen == 0 and c == '.') {
          Runtime.trap("Email format is invalid");
        };
        if (c == '.') {
          if (previousDot) { Runtime.trap("Email format is invalid") };
          previousDot := true;
        } else {
          previousDot := false;
        };
        localLen += 1;
      } else if (atCount == 1) {
        domainLen += 1;
      };
    };

    if (atCount != 1 or localLen == 0 or localLen > 64 or localEndsDot or domainLen < 3 or domainLen > 253) {
      Runtime.trap("Email format is invalid");
    };

    let parts = email.split(#char '@').toArray();
    if (parts.size() != 2) {
      Runtime.trap("Email format is invalid");
    };
    if (parts[0].encodeUtf8().size() > 64) {
      Runtime.trap("Email format is invalid");
    };
    let domain = parts[1];
    if (domain.startsWith(#char '.') or domain.endsWith(#char '.')) {
      Runtime.trap("Email format is invalid");
    };
    let segments = domain.split(#char '.').toArray();
    if (segments.size() < 2) {
      Runtime.trap("Email format is invalid");
    };
    for (segment in segments.values()) {
      if (not isValidDomainSegment(segment)) {
        Runtime.trap("Email format is invalid");
      };
    };
    if (not isValidTld(segments[segments.size() - 1])) {
      Runtime.trap("Email format is invalid");
    };
    email;
  };

  func normalizePublicName(value : Text) : Text {
    requireRawBytes(value, maxRawNameBytes, "Name must be between 2 and 100 characters");
    let name = trimmed(value);
    requireLength(name, 2, 100, "Name must be between 2 and 100 characters");
    if (name.encodeUtf8().size() > maxNameBytes) {
      Runtime.trap("Name exceeds maximum byte size");
    };
    if (hasControlOrBidi(name, false)) {
      Runtime.trap("Name contains invalid control characters");
    };
    name;
  };

  func normalizeContactMessage(value : Text) : Text {
    requireRawBytes(value, maxRawMessageBytes, "Contact message must be between 10 and 5000 characters");
    let message = trimmed(value);
    requireLength(
      message,
      10,
      5000,
      "Contact message must be between 10 and 5000 characters",
    );
    if (message.encodeUtf8().size() > maxMessageBytes) {
      Runtime.trap("Contact message exceeds maximum byte size");
    };
    if (hasControlOrBidi(message, true)) {
      Runtime.trap("Contact message contains invalid control characters");
    };
    message;
  };

  func normalizeWaitlistNote(value : ?Text) : ?Text {
    switch (value) {
      case null { null };
      case (?note) {
        requireRawBytes(note, maxRawNoteBytes, "Waitlist note must not exceed 500 characters");
        let cleaned = trimmed(note);
        requireLength(cleaned, 0, 500, "Waitlist note must not exceed 500 characters");
        if (cleaned == "") { return null };
        if (cleaned.encodeUtf8().size() > maxNoteBytes) {
          Runtime.trap("Waitlist note exceeds maximum byte size");
        };
        if (hasControlOrBidi(cleaned, true)) {
          Runtime.trap("Waitlist note contains invalid control characters");
        };
        ?cleaned;
      };
    };
  };

  /// Conservative, deterministic normalization: trim surrounding whitespace and
  /// case-fold. Used for the email only, so genuinely different submissions are
  /// never blocked.
  public func normalizeEmail(email : Text) : Text {
    email.trim(#predicate(Char.isWhitespace)).toLower();
  };

  /// Conservative, deterministic normalization for a message/note: trim
  /// surrounding whitespace only. Case is preserved because message content is
  /// meaningful. An absent or empty note normalizes to `null`, which is a
  /// distinct value from any non-empty note.
  public func normalizeMessage(message : ?Text) : ?Text {
    switch (message) {
      case null { null };
      case (?text) {
        let trimmed = text.trim(#predicate(Char.isWhitespace));
        if (trimmed == "") { null } else { ?trimmed };
      };
    };
  };

  /// Collision-free composite dedupe key (null byte cannot appear in validated
  /// email or message payloads, and the presence tag separates `null` from `""`).
  public func dedupeKey(
    kind : Types.SubmissionKind,
    email : Text,
    message : ?Text,
  ) : Text {
    let kindTag = switch (kind) {
      case (#contact) { "c" };
      case (#waitlist) { "w" };
    };
    let normEmail = normalizeEmail(email);
    let normMessage = normalizeMessage(message);
    let msgPart = switch (normMessage) {
      case null { "0" };
      case (?text) { "1\u{00}" # text };
    };
    kindTag # "\u{00}" # normEmail # "\u{00}" # msgPart;
  };

  func ensureDedupeIndex(
    submissions : Map.Map<Nat, Types.Submission>,
    index : Map.Map<Text, Nat>,
    ready : { var value : Bool },
  ) {
    if (ready.value) { return };
    index.clear();
    for (s in submissions.values()) {
      let key = dedupeKey(s.kind, s.email, s.message);
      if (index.get(key) == null) {
        index.add(key, s.id);
      };
    };
    ready.value := true;
  };

  /// Duplicate receipts deliberately omit stored contact data so a public
  /// caller cannot recover another person's name/email by replaying a known
  /// email/message pair.
  func duplicateReceipt(kind : Types.SubmissionKind) : Types.Submission {
    {
      id = 0;
      kind;
      name = "";
      email = "";
      message = null;
      status = #new;
      createdAt = 0;
      updatedAt = 0;
    };
  };

  func findDuplicateIndexed(
    submissions : Map.Map<Nat, Types.Submission>,
    index : Map.Map<Text, Nat>,
    ready : { var value : Bool },
    kind : Types.SubmissionKind,
    email : Text,
    message : ?Text,
  ) : ?Text {
    ensureDedupeIndex(submissions, index, ready);
    let key = dedupeKey(kind, email, message);
    switch (index.get(key)) {
      case null { null };
      case (?id) {
        switch (submissions.get(id)) {
          case (?_) { ?key };
          case null {
            index.remove(key);
            null;
          };
        };
      };
    };
  };

  /// Stores a Contact submission, or reports a redacted duplicate receipt.
  public func createContactIndexed(
    submissions : Map.Map<Nat, Types.Submission>,
    index : Map.Map<Text, Nat>,
    ready : { var value : Bool },
    nextId : { var value : Nat },
    input : Types.ContactInput,
    now : Nat,
  ) : Types.SubmitResult {
    if (submissions.size() >= maxSubmissionCount) {
      Runtime.trap("Maximum submission capacity reached");
    };
    let name = normalizePublicName(input.name);
    let email = normalizePublicEmail(input.email);
    let message = normalizeContactMessage(input.message);
    switch (findDuplicateIndexed(submissions, index, ready, #contact, email, ?message)) {
      case (?_) { #duplicate(duplicateReceipt(#contact)) };
      case null {
        let id = nextId.value;
        nextId.value := id + 1;
        let submission : Types.Submission = {
          id;
          kind = #contact;
          name;
          email;
          message = ?message;
          status = #new;
          createdAt = now;
          updatedAt = now;
        };
        submissions.add(id, submission);
        index.add(dedupeKey(#contact, email, ?message), id);
        #created(submission);
      };
    };
  };

  /// Stores a Waitlist submission, or reports a redacted duplicate receipt.
  public func createWaitlistIndexed(
    submissions : Map.Map<Nat, Types.Submission>,
    index : Map.Map<Text, Nat>,
    ready : { var value : Bool },
    nextId : { var value : Nat },
    input : Types.WaitlistInput,
    now : Nat,
  ) : Types.SubmitResult {
    if (submissions.size() >= maxSubmissionCount) {
      Runtime.trap("Maximum submission capacity reached");
    };
    let name = normalizePublicName(input.name);
    let email = normalizePublicEmail(input.email);
    let note = normalizeWaitlistNote(input.note);
    switch (findDuplicateIndexed(submissions, index, ready, #waitlist, email, note)) {
      case (?_) { #duplicate(duplicateReceipt(#waitlist)) };
      case null {
        let id = nextId.value;
        nextId.value := id + 1;
        let submission : Types.Submission = {
          id;
          kind = #waitlist;
          name;
          email;
          message = note;
          status = #new;
          createdAt = now;
          updatedAt = now;
        };
        submissions.add(id, submission);
        index.add(dedupeKey(#waitlist, email, note), id);
        #created(submission);
      };
    };
  };

  /// Returns `true` if `a` should precede `b` (newest `createdAt`, then highest `id`).
  func isNewer(a : Types.Submission, b : Types.Submission) : Bool {
    if (a.createdAt != b.createdAt) { a.createdAt > b.createdAt } else { a.id > b.id };
  };

  /// Returns up to `maxListSubmissionsLimit` submissions matching `filter`,
  /// newest first, keeping at most `maxListSubmissionsLimit` items in memory.
  public func listSubmissions(
    submissions : Map.Map<Nat, Types.Submission>,
    filter : Types.SubmissionFilter,
  ) : [Types.Submission] {
    var top : [Types.Submission] = [];
    for (s in submissions.values()) {
      let kindOk = switch (filter.kind) {
        case null { true };
        case (?k) { s.kind == k };
      };
      let statusOk = switch (filter.status) {
        case null { true };
        case (?st) { s.status == st };
      };
      if (kindOk and statusOk) {
        let len = top.size();
        if (len == maxListSubmissionsLimit and not isNewer(s, top[len - 1])) {
          // Older than every element currently in the bounded top-100 window.
        } else {
          let newLen = if (len < maxListSubmissionsLimit) { len + 1 } else { maxListSubmissionsLimit };
          var inserted = false;
          var nextIdx : Nat = 0;
          let rebuilt = Array.tabulate(newLen, func(_i) {
            if (not inserted) {
              if (nextIdx >= len or isNewer(s, top[nextIdx])) {
                inserted := true;
                return s;
              };
            };
            let item = top[nextIdx];
            nextIdx += 1;
            item;
          });
          top := rebuilt;
        };
      };
    };
    top;
  };

  /// Returns a single submission by id.
  public func getSubmission(
    submissions : Map.Map<Nat, Types.Submission>,
    id : Nat,
  ) : ?Types.Submission {
    submissions.get(id);
  };

  /// Sets a submission's review status. Returns `null` when absent.
  public func setSubmissionStatus(
    submissions : Map.Map<Nat, Types.Submission>,
    id : Nat,
    status : Types.SubmissionStatus,
    now : Nat,
  ) : ?Types.Submission {
    switch (submissions.get(id)) {
      case null { null };
      case (?existing) {
        let updated : Types.Submission = {
          id = existing.id;
          kind = existing.kind;
          name = existing.name;
          email = existing.email;
          message = existing.message;
          status;
          createdAt = existing.createdAt;
          updatedAt = now;
        };
        submissions.add(id, updated);
        ?updated;
      };
    };
  };

  /// Deletes a submission and removes its transient dedupe index entry.
  public func deleteSubmissionIndexed(
    submissions : Map.Map<Nat, Types.Submission>,
    index : Map.Map<Text, Nat>,
    ready : { var value : Bool },
    id : Nat,
  ) : Bool {
    switch (submissions.get(id)) {
      case null { false };
      case (?existing) {
        submissions.remove(id);
        if (ready.value) {
          let key = dedupeKey(existing.kind, existing.email, existing.message);
          if (index.get(key) == ?id) {
            index.remove(key);
          };
        };
        true;
      };
    };
  };
};
