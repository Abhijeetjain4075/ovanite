import Map "mo:core/Map";
import List "mo:core/List";
import Storage "mo:caffeineai-object-storage/Storage";
import Char "mo:core/Char";
import Text "mo:core/Text";
import Runtime "mo:core/Runtime";
import Types "../types/content";

module {
  /// Hard bounds keep administrative input and public query responses finite.
  public let maxProductCount : Nat = 100;
  public let maxFaqCount : Nat = 100;
  public let maxPublicFaqLimit : Nat = 20;
  public let maxProductNameBytes : Nat = 480;
  public let maxProductDescriptionBytes : Nat = 8_192;
  public let maxFaqQuestionBytes : Nat = 1_200;
  public let maxFaqAnswerBytes : Nat = 12_000;
  public let maxSiteContentFieldBytes : Nat = 12_000;
  public let maxUrlBytes : Nat = 2_048;
  public let maxRawUrlBytes : Nat = 4_096;
  public let maxImageKeyBytes : Nat = 256;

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

  func isAsciiAlphaNum(c : Char) : Bool {
    let code = c.toNat32();
    (code >= 0x30 and code <= 0x39) or
    (code >= 0x41 and code <= 0x5a) or
    (code >= 0x61 and code <= 0x7a);
  };

  func isAsciiHexDigit(c : Char) : Bool {
    let code = c.toNat32();
    (code >= 0x30 and code <= 0x39) or
    (code >= 0x41 and code <= 0x46) or
    (code >= 0x61 and code <= 0x66);
  };

  func isValidPort(port : Text) : Bool {
    let len = port.size();
    if (len == 0 or len > 5) { return false };
    var numeric : Nat = 0;
    for (c in port.chars()) {
      let code = c.toNat32();
      if (code < 0x30 or code > 0x39) { return false };
      numeric := numeric * 10 + (code - 0x30).toNat();
    };
    numeric >= 1 and numeric <= 65535;
  };

  func isValidHostname(host : Text) : Bool {
    if (host.size() == 0) { return false };
    if (host.startsWith(#char '[') or host.endsWith(#char ']')) {
      if (not (host.startsWith(#char '[') and host.endsWith(#char ']'))) {
        return false;
      };
      var index : Nat = 0;
      let hostLen = host.size();
      var innerLen : Nat = 0;
      var hasColon = false;
      for (c in host.chars()) {
        if (index > 0 and index + 1 < hostLen) {
          if (not (isAsciiHexDigit(c) or c == ':' or c == '.')) {
            return false;
          };
          if (c == ':') { hasColon := true };
          innerLen += 1;
        };
        index += 1;
      };
      return innerLen > 0 and hasColon;
    };
    if (host == "." or host.startsWith(#char '.') or host.endsWith(#char '.')) {
      return false;
    };
    var previousDot = false;
    for (c in host.chars()) {
      if (c == '.') {
        if (previousDot) { return false };
        previousDot := true;
      } else if (isAsciiAlphaNum(c) or c == '-') {
        previousDot := false;
      } else {
        return false;
      };
    };
    true;
  };

  func isValidAuthority(authority : Text) : Bool {
    if (authority.size() == 0) { return false };
    if (authority.contains(#char '@') or authority.contains(#char '%') or authority.contains(#char '\\')) {
      return false;
    };
    if (authority.startsWith(#char '[')) {
      let hostChars = List.empty<Char>();
      let portChars = List.empty<Char>();
      var inBracket = true;
      var sawClose = false;
      var sawColon = false;
      for (c in authority.chars()) {
        if (inBracket) {
          hostChars.add(c);
          if (c == ']') {
            inBracket := false;
            sawClose := true;
          };
        } else if (not sawColon) {
          if (c == ':') {
            sawColon := true;
          } else {
            return false;
          };
        } else {
          portChars.add(c);
        };
      };
      if (not sawClose) { return false };
      let host = Text.fromIter(hostChars.values());
      if (not isValidHostname(host)) { return false };
      if (sawColon) {
        return isValidPort(Text.fromIter(portChars.values()));
      };
      return true;
    };

    let hostChars = List.empty<Char>();
    let portChars = List.empty<Char>();
    var sawColon = false;
    for (c in authority.chars()) {
      if (c == ':') {
        if (sawColon) { return false };
        sawColon := true;
      } else if (sawColon) {
        portChars.add(c);
      } else {
        hostChars.add(c);
      };
    };
    let host = Text.fromIter(hostChars.values());
    if (not isValidHostname(host)) { return false };
    if (sawColon) {
      return isValidPort(Text.fromIter(portChars.values()));
    };
    true;
  };

  /// Validates and normalizes required text at the canister boundary.
  func normalizeRequiredText(
    value : Text,
    maximumChars : Nat,
    maximumBytes : Nat,
    allowLineBreaks : Bool,
    fieldName : Text,
  ) : Text {
    if (value.encodeUtf8().size() > maximumBytes + 1024) {
      Runtime.trap(fieldName # " exceeds maximum byte size");
    };
    let normalized = value.trim(#predicate(Char.isWhitespace));
    let length = Text.size(normalized);
    if (length == 0 or length > maximumChars) {
      Runtime.trap(fieldName # " has an invalid length");
    };
    if (normalized.encodeUtf8().size() > maximumBytes) {
      Runtime.trap(fieldName # " exceeds maximum byte size");
    };
    if (hasControlOrBidi(normalized, allowLineBreaks)) {
      Runtime.trap(fieldName # " contains invalid control characters");
    };
    normalized;
  };

  /// Returns the patch value when present, otherwise the stored value.
  /// Site-copy fields are bounded independently from the frontend validation.
  func mergeText(patch : ?Text, current : ?Text) : ?Text {
    switch (patch) {
      case (?value) {
        if (value.encodeUtf8().size() > maxSiteContentFieldBytes) {
          Runtime.trap("Site content fields must be 12000 UTF-8 bytes or fewer");
        };
        if (Text.size(value) > 10000) {
          Runtime.trap("Site content fields must be 10000 characters or fewer");
        };
        if (hasControlOrBidi(value, true)) {
          Runtime.trap("Site content fields contain invalid control characters");
        };
        ?value;
      };
      case null { current };
    };
  };

  /// Validates an administrator-supplied HTTPS URL at the canister boundary:
  /// bounded length and UTF-8 bytes, HTTPS scheme only, valid host/optional
  /// port authority, and no credentials, backslashes, percent-encoding in the
  /// authority, control characters, bidi overrides, or whitespace.
  func normalizeHttpsUrl(raw : Text, field : Text) : Text {
    if (raw.encodeUtf8().size() > maxRawUrlBytes) {
      Runtime.trap(field # " must be 2048 characters or fewer");
    };
    let url = raw.trim(#predicate(Char.isWhitespace));
    if (Text.size(url) > 2048 or url.encodeUtf8().size() > maxUrlBytes) {
      Runtime.trap(field # " must be 2048 characters or fewer");
    };
    if (not url.startsWith(#text "https://")) {
      Runtime.trap(field # " must use HTTPS");
    };

    let authorityChars = List.empty<Char>();
    var inAuthority = true;
    var index : Nat = 0;
    for (c in url.chars()) {
      if (c.isWhitespace()) {
        Runtime.trap(field # " must not contain whitespace");
      };
      if (c == '\\') {
        Runtime.trap(field # " must not contain backslashes");
      };
      if (isDisallowedControl(c, false)) {
        Runtime.trap(field # " must not contain control or bidi characters");
      };
      if (index >= 8 and inAuthority) {
        if (c == '/' or c == '?' or c == '#') {
          inAuthority := false;
        } else {
          authorityChars.add(c);
        };
      };
      index += 1;
    };

    let authority = Text.fromIter(authorityChars.values());
    if (not isValidAuthority(authority)) {
      Runtime.trap(field # " must include a valid host without credentials");
    };
    url;
  };

  /// Product hyperlinks are external URLs, not arbitrary browser schemes.
  /// Restrict them to HTTPS and reject credentials and whitespace.
  func normalizeProductLink(value : ?Text) : ?Text {
    switch (value) {
      case null { null };
      case (?raw) {
        if (raw.encodeUtf8().size() > maxRawUrlBytes) {
          Runtime.trap("Product link must be 2048 characters or fewer");
        };
        let url = raw.trim(#predicate(Char.isWhitespace));
        if (url == "") { return null };
        ?normalizeHttpsUrl(url, "Product link");
      };
    };
  };

  /// Merge an optional external product link; null preserves the current value,
  /// while an explicit empty string clears it.
  func mergeProductLink(patch : ?Text, current : ?Text) : ?Text {
    switch (patch) {
      case null { current };
      case (?value) { normalizeProductLink(?value) };
    };
  };

  /// Validates optional public product image URLs for independent deployments.
  /// Empty strings are the explicit clear operation used by ProductPatch.
  func normalizeImageUrl(value : ?Text) : ?Text {
    switch (value) {
      case null { null };
      case (?raw) {
        if (raw.encodeUtf8().size() > maxRawUrlBytes) {
          Runtime.trap("Product image URL must be 2048 characters or fewer");
        };
        let url = raw.trim(#predicate(Char.isWhitespace));
        if (url == "") { return null };
        ?normalizeHttpsUrl(url, "Product image URL");
      };
    };
  };

  /// Merge a product image URL. An explicit empty string clears it, while
  /// an absent option leaves the previous value unchanged.
  func mergeImageUrl(patch : ?Text, current : ?Text) : ?Text {
    switch (patch) {
      case null { current };
      case (?value) { normalizeImageUrl(?value) };
    };
  };

  /// Site-copy call-to-action links are rendered as real anchors on the public
  /// site, so any scheme other than HTTPS would risk script execution.
  /// Accept an HTTPS URL or a same-origin path; `null` keeps the current value
  /// and an empty string clears it to `null`.
  func normalizeSiteHref(patch : ?Text, current : ?Text) : ?Text {
    switch (patch) {
      case null { current };
      case (?raw) {
        if (raw.encodeUtf8().size() > maxRawUrlBytes) {
          Runtime.trap("Site content link must be 2048 characters or fewer");
        };
        let value = raw.trim(#predicate(Char.isWhitespace));
        if (value == "") { return null };
        if (value.startsWith(#text "https://")) {
          return ?normalizeHttpsUrl(value, "Site content link");
        };
        if (Text.size(value) > 2048 or value.encodeUtf8().size() > maxUrlBytes) {
          Runtime.trap("Site content link must be 2048 characters or fewer");
        };
        // Same-origin paths only. A protocol-relative "//host" value would send
        // the visitor to another origin, so it is rejected like any other scheme.
        if (not value.startsWith(#text "/") or value.startsWith(#text "//")) {
          Runtime.trap("Site content link must be an https URL or an internal path");
        };
        for (c in value.chars()) {
          if (c.isWhitespace() or c == '\\' or isDisallowedControl(c, false)) {
            Runtime.trap("Site content link must not contain whitespace, backslashes, or control characters");
          };
        };
        ?value;
      };
    };
  };

  /// Bounds and validates legacy object-storage reference blobs on write.
  func normalizeImageKey(value : ?Storage.ExternalBlob) : ?Storage.ExternalBlob {
    switch (value) {
      case null { null };
      case (?blob) {
        if (blob.size() == 0) { return null };
        if (blob.size() > maxImageKeyBytes) {
          Runtime.trap("Product image key must be 256 bytes or fewer");
        };
        switch (blob.decodeUtf8()) {
          case null { Runtime.trap("Product image key must be valid UTF-8") };
          case (?decoded) {
            if (hasControlOrBidi(decoded, false)) {
              Runtime.trap("Product image key must not contain control or bidi characters");
            };
          };
        };
        ?blob;
      };
    };
  };

  /// Returns the validated patch blob when present, otherwise the stored blob.
  func mergeBlob(patch : ?Storage.ExternalBlob, current : ?Storage.ExternalBlob) : ?Storage.ExternalBlob {
    switch (patch) {
      case (?value) { normalizeImageKey(?value) };
      case null { current };
    };
  };

  func compareProducts(a : Types.Product, b : Types.Product) : { #less; #equal; #greater } {
    if (a.sortOrder < b.sortOrder) { #less }
    else if (a.sortOrder > b.sortOrder) { #greater }
    else if (a.id < b.id) { #less }
    else if (a.id > b.id) { #greater }
    else { #equal };
  };

  func compareFaqs(a : Types.Faq, b : Types.Faq) : { #less; #equal; #greater } {
    if (a.sortOrder < b.sortOrder) { #less }
    else if (a.sortOrder > b.sortOrder) { #greater }
    else if (a.id < b.id) { #less }
    else if (a.id > b.id) { #greater }
    else { #equal };
  };

  /// Returns every product, published or not, sorted by `sortOrder` then id.
  public func listProducts(products : Map.Map<Nat, Types.Product>) : [Types.Product] {
    products.values().toArray().sort(compareProducts);
  };

  /// Returns only published products, sorted by `sortOrder` then id.
  public func listPublishedProducts(products : Map.Map<Nat, Types.Product>) : [Types.Product] {
    // Filter before sorting so drafts do not consume comparison work.
    products.values().toArray().filter(func(p) { p.state == #published }).sort(compareProducts);
  };

  /// Returns a single product by id.
  public func getProduct(products : Map.Map<Nat, Types.Product>, id : Nat) : ?Types.Product {
    products.get(id);
  };

  /// Creates a product and returns it.
  public func createProduct(
    products : Map.Map<Nat, Types.Product>,
    nextId : { var value : Nat },
    input : Types.ProductInput,
    now : Nat,
  ) : Types.Product {
    if (products.size() >= maxProductCount) {
      Runtime.trap("Maximum of 100 products reached");
    };
    let name = normalizeRequiredText(input.name, 120, maxProductNameBytes, false, "Product name");
    let description = normalizeRequiredText(input.description, 5000, maxProductDescriptionBytes, true, "Product description");
    let link = normalizeProductLink(input.link);
    let imageKey = normalizeImageKey(input.imageKey);
    let imageUrl = normalizeImageUrl(input.imageUrl);
    let id = nextId.value;
    nextId.value := id + 1;
    let product : Types.Product = {
      id;
      name;
      description;
      link;
      imageKey;
      imageUrl;
      sortOrder = input.sortOrder;
      state = #draft;
      createdAt = now;
      updatedAt = now;
    };
    products.add(id, product);
    product;
  };

  /// Applies a partial update to a product. Returns `null` when absent.
  public func updateProduct(
    products : Map.Map<Nat, Types.Product>,
    id : Nat,
    patch : Types.ProductPatch,
    now : Nat,
  ) : ?Types.Product {
    switch (products.get(id)) {
      case null { null };
      case (?existing) {
        let updated : Types.Product = {
          id = existing.id;
          name = normalizeRequiredText(patch.name ?? existing.name, 120, maxProductNameBytes, false, "Product name");
          description = normalizeRequiredText(patch.description ?? existing.description, 5000, maxProductDescriptionBytes, true, "Product description");
          link = mergeProductLink(patch.link, existing.link);
          imageKey = mergeBlob(patch.imageKey, existing.imageKey);
          imageUrl = mergeImageUrl(patch.imageUrl, existing.imageUrl);
          sortOrder = patch.sortOrder ?? existing.sortOrder;
          state = existing.state;
          createdAt = existing.createdAt;
          updatedAt = now;
        };
        products.add(id, updated);
        ?updated;
      };
    };
  };

  /// Sets a product's publish state. Returns `null` when absent.
  public func setProductState(
    products : Map.Map<Nat, Types.Product>,
    id : Nat,
    state : Types.PublishState,
    now : Nat,
  ) : ?Types.Product {
    switch (products.get(id)) {
      case null { null };
      case (?existing) {
        let updated : Types.Product = {
          id = existing.id;
          name = existing.name;
          description = existing.description;
          link = existing.link;
          imageKey = existing.imageKey;
          imageUrl = existing.imageUrl;
          sortOrder = existing.sortOrder;
          state;
          createdAt = existing.createdAt;
          updatedAt = now;
        };
        products.add(id, updated);
        ?updated;
      };
    };
  };

  /// Deletes a product. Returns whether a record was removed.
  public func deleteProduct(products : Map.Map<Nat, Types.Product>, id : Nat) : Bool {
    switch (products.get(id)) {
      case null { false };
      case (?_) {
        products.remove(id);
        true;
      };
    };
  };

  /// Returns every FAQ, published or not, sorted by `sortOrder` then id.
  public func listFaqs(faqs : Map.Map<Nat, Types.Faq>) : [Types.Faq] {
    faqs.values().toArray().sort(compareFaqs);
  };

  /// Returns up to `limit` published FAQs, sorted by `sortOrder` then id.
  public func listPublishedFaqs(faqs : Map.Map<Nat, Types.Faq>, limit : Nat) : [Types.Faq] {
    // Cap the public argument before converting Nat to Int or slicing. A caller
    // cannot submit an enormous Nat to force conversion traps or oversized output.
    let safeLimit = if (limit > maxPublicFaqLimit) { maxPublicFaqLimit } else { limit };
    // Filter before sorting so drafts do not consume comparison work.
    let published = faqs.values().toArray().filter(func(f) { f.state == #published }).sort(compareFaqs);
    if (published.size() <= safeLimit) { published } else {
      published.sliceToArray(0, safeLimit.toInt());
    };
  };

  /// Returns a single FAQ by id.
  public func getFaq(faqs : Map.Map<Nat, Types.Faq>, id : Nat) : ?Types.Faq {
    faqs.get(id);
  };

  /// Creates an FAQ and returns it.
  public func createFaq(
    faqs : Map.Map<Nat, Types.Faq>,
    nextId : { var value : Nat },
    input : Types.FaqInput,
    now : Nat,
  ) : Types.Faq {
    if (faqs.size() >= maxFaqCount) {
      Runtime.trap("Maximum of 100 FAQs reached");
    };
    let question = normalizeRequiredText(input.question, 300, maxFaqQuestionBytes, false, "FAQ question");
    let answer = normalizeRequiredText(input.answer, 10000, maxFaqAnswerBytes, true, "FAQ answer");
    let id = nextId.value;
    nextId.value := id + 1;
    let faq : Types.Faq = {
      id;
      question;
      answer;
      sortOrder = input.sortOrder;
      state = #draft;
      createdAt = now;
      updatedAt = now;
    };
    faqs.add(id, faq);
    faq;
  };

  /// Applies a partial update to an FAQ. Returns `null` when absent.
  public func updateFaq(
    faqs : Map.Map<Nat, Types.Faq>,
    id : Nat,
    patch : Types.FaqPatch,
    now : Nat,
  ) : ?Types.Faq {
    switch (faqs.get(id)) {
      case null { null };
      case (?existing) {
        let updated : Types.Faq = {
          id = existing.id;
          question = normalizeRequiredText(patch.question ?? existing.question, 300, maxFaqQuestionBytes, false, "FAQ question");
          answer = normalizeRequiredText(patch.answer ?? existing.answer, 10000, maxFaqAnswerBytes, true, "FAQ answer");
          sortOrder = patch.sortOrder ?? existing.sortOrder;
          state = existing.state;
          createdAt = existing.createdAt;
          updatedAt = now;
        };
        faqs.add(id, updated);
        ?updated;
      };
    };
  };

  /// Sets an FAQ's publish state. Returns `null` when absent.
  public func setFaqState(
    faqs : Map.Map<Nat, Types.Faq>,
    id : Nat,
    state : Types.PublishState,
    now : Nat,
  ) : ?Types.Faq {
    switch (faqs.get(id)) {
      case null { null };
      case (?existing) {
        let updated : Types.Faq = {
          id = existing.id;
          question = existing.question;
          answer = existing.answer;
          sortOrder = existing.sortOrder;
          state;
          createdAt = existing.createdAt;
          updatedAt = now;
        };
        faqs.add(id, updated);
        ?updated;
      };
    };
  };

  /// Deletes an FAQ. Returns whether a record was removed.
  public func deleteFaq(faqs : Map.Map<Nat, Types.Faq>, id : Nat) : Bool {
    switch (faqs.get(id)) {
      case null { false };
      case (?_) {
        faqs.remove(id);
        true;
      };
    };
  };

  /// Returns the editable site copy.
  public func getSiteContent(content : { var value : Types.SiteContent }) : Types.SiteContent {
    content.value;
  };

  /// Merges a partial patch into the editable site copy and returns the result.
  public func updateSiteContent(
    content : { var value : Types.SiteContent },
    patch : Types.SiteContentPatch,
    now : Nat,
  ) : Types.SiteContent {
    let current = content.value;
    let updated : Types.SiteContent = {
      heroHeadline = mergeText(patch.heroHeadline, current.heroHeadline);
      heroDescription = mergeText(patch.heroDescription, current.heroDescription);
      primaryCtaLabel = mergeText(patch.primaryCtaLabel, current.primaryCtaLabel);
      primaryCtaHref = normalizeSiteHref(patch.primaryCtaHref, current.primaryCtaHref);
      secondaryCtaLabel = mergeText(patch.secondaryCtaLabel, current.secondaryCtaLabel);
      secondaryCtaHref = normalizeSiteHref(patch.secondaryCtaHref, current.secondaryCtaHref);
      philosophyTitle = mergeText(patch.philosophyTitle, current.philosophyTitle);
      philosophyBody = mergeText(patch.philosophyBody, current.philosophyBody);
      approachTitle = mergeText(patch.approachTitle, current.approachTitle);
      approachBody = mergeText(patch.approachBody, current.approachBody);
      aboutTitle = mergeText(patch.aboutTitle, current.aboutTitle);
      aboutBody = mergeText(patch.aboutBody, current.aboutBody);
      contactTitle = mergeText(patch.contactTitle, current.contactTitle);
      contactBody = mergeText(patch.contactBody, current.contactBody);
      waitlistTitle = mergeText(patch.waitlistTitle, current.waitlistTitle);
      waitlistBody = mergeText(patch.waitlistBody, current.waitlistBody);
      privacyBody = mergeText(patch.privacyBody, current.privacyBody);
      termsBody = mergeText(patch.termsBody, current.termsBody);
      footerText = mergeText(patch.footerText, current.footerText);
      updatedAt = now;
    };
    content.value := updated;
    updated;
  };
};
