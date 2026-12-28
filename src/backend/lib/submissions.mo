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

  func isBidiControl(c : Char) : Bool {
    let code = c.toNat32();
    (code >= 0x202a and code <= 0x202e) or (code >= 0x2066 and code <= 0x2069);
  };

  func isDisallowedControl(c : Char, allowLineBreaks : Bool) : Bool {
    let code = c.toNat32();
    if (isBidiControl(c)) { return true };
    if (code == 0x7f) { return true };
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
    if (value.encodeUtf8().size() > maximumBytes) {
      Runtime.trap(message);
    };
  };

  func isForbiddenEmailChar(c : Char) : Bool {
    let code = c.toNat32();
    c.isWhitespace() or
    isDisallowedControl(c, false) or
    c == '?' or
    c == '&' or
    c == '#' or
    c == '<' or
    c == '>' or
    code == 0x22 or // "
    code == 0x27 or // '
    c == '%' or
    c == ',' or
    c == ';' or
    code == 0x5c; // \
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
    var domainHasDot = false;
    var previousDot = false;
    var localEndsDot = false;
    var domainStartsBad = false;
    var domainEndsBad = false;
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
        if (domainLen == 0 and (c == '.' or c == '-')) {
          domainStartsBad := true;
        };
        if (c == '.') {
          if (previousDot) { Runtime.trap("Email format is invalid") };
          domainHasDot := true;
          previousDot := true;
        } else {
          previousDot := false;
        };
        domainEndsBad := (c == '.' or c == '-');
        domainLen += 1;
      };
    };

    if (atCount != 1 or localLen == 0 or localLen > 64 or localEndsDot or
        domainLen < 3 or not domainHasDot or domainStartsBad or domainEndsBad) {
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

  /// Duplicate receipts deliberately omit stored contact data so a public
  /// caller cannot recover another person's name/email by replaying a known
  /// email/message pair.
  func duplicateReceipt(existing : Types.Submission) : Types.Submission {
    {
      id = 0;
      kind = existing.kind;
      name = "";
      email = "";
      message = null;
      status = #new;
      createdAt = 0;
      updatedAt = 0;
    };
  };

  /// Returns the first stored submission of `kind` whose normalized email and
  /// normalized message/note both match, or `null` when none does.
  func findDuplicate(
    submissions : Map.Map<Nat, Types.Submission>,
    kind : Types.SubmissionKind,
    email : Text,
    message : ?Text,
  ) : ?Types.Submission {
    let normalizedEmail = normalizeEmail(email);
    let normalizedMessage = normalizeMessage(message);
    submissions.values().find(func(s) {
      s.kind == kind and
      normalizeEmail(s.email) == normalizedEmail and
      normalizeMessage(s.message) == normalizedMessage;
    });
  };

  /// Stores a Contact submission, or reports a redacted duplicate receipt. A
  /// duplicate is the same normalized email with the same normalized message.
  public func createContact(
    submissions : Map.Map<Nat, Types.Submission>,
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
    switch (findDuplicate(submissions, #contact, email, ?message)) {
      case (?existing) { #duplicate(duplicateReceipt(existing)) };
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
        #created(submission);
      };
    };
  };

  /// Stores a Waitlist submission, or reports a redacted duplicate receipt. A
  /// duplicate is the same normalized email with the same normalized note; an
  /// absent or empty note is distinct from a non-empty note.
  public func createWaitlist(
    submissions : Map.Map<Nat, Types.Submission>,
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
    switch (findDuplicate(submissions, #waitlist, email, note)) {
      case (?existing) { #duplicate(duplicateReceipt(existing)) };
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
        #created(submission);
      };
    };
  };

  /// Returns up to `maxListSubmissionsLimit` submissions matching `filter`,
  /// newest first. Keeping a defensive slice preserves Candid compatibility;
  /// cursor-based pagination should replace this before large-volume intake.
  public func listSubmissions(
    submissions : Map.Map<Nat, Types.Submission>,
    filter : Types.SubmissionFilter,
  ) : [Types.Submission] {
    let filtered = submissions.values().toArray().filter(func(s) {
      let kindOk = switch (filter.kind) {
        case null { true };
        case (?k) { s.kind == k };
      };
      let statusOk = switch (filter.status) {
        case null { true };
        case (?st) { s.status == st };
      };
      kindOk and statusOk;
    });
    let sorted = filtered.sort(func(a, b) {
      if (a.createdAt > b.createdAt) { #less }
      else if (a.createdAt < b.createdAt) { #greater }
      else if (a.id > b.id) { #less }
      else if (a.id < b.id) { #greater }
      else { #equal };
    });
    if (sorted.size() <= maxListSubmissionsLimit) { sorted } else {
      sorted.sliceToArray(0, maxListSubmissionsLimit.toInt());
    };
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

  /// Deletes a submission. Returns whether a record was removed.
  public func deleteSubmission(
    submissions : Map.Map<Nat, Types.Submission>,
    id : Nat,
  ) : Bool {
    switch (submissions.get(id)) {
      case null { false };
      case (?_) {
        submissions.remove(id);
        true;
      };
    };
  };
};
