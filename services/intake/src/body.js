/**
 * Bounded request-body readers.
 *
 * A request can arrive without `Content-Length` (chunked transfer) or with a
 * value that understates the real length. Reading `request.text()` or
 * `request.formData()` directly would buffer the whole body in memory. These
 * helpers stream the body, stop as soon as the cap is crossed, and report why
 * the body was refused so every caller answers with the same status codes.
 */

/** Reads at most `maxBytes` bytes from the request body. */
export async function readBoundedBytes(request, maxBytes) {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, reason: "too_large" };
  }
  if (!request.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  let reader;
  try {
    reader = request.body.getReader();
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        return { ok: false, reason: "unreadable" };
      }
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The body is already abandoned; a cancel error changes nothing.
        }
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

/** Decodes bytes as UTF-8. */
export function decodeUtf8(bytes) {
  return new TextDecoder().decode(bytes);
}

/** Reads a bounded JSON body. Returns `{ ok: true, value }` or `{ ok: false, reason }`. */
export async function readBoundedJson(request, maxBytes) {
  const bounded = await readBoundedBytes(request, maxBytes);
  if (!bounded.ok) return bounded;
  try {
    return { ok: true, value: JSON.parse(decodeUtf8(bounded.bytes)) };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}

/**
 * Parses a bounded multipart body without reading the request stream again.
 * Returns `null` when the bytes are not valid form data.
 */
export async function parseBoundedFormData(bytes, contentType) {
  try {
    return await new Response(bytes, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    return null;
  }
}

/** Extracts and lowercases only the MIME media-type token before `;`. */
export function mediaTypeOf(contentType) {
  return String(contentType ?? "").split(";", 1)[0].trim().toLowerCase();
}

const UTF8_ENCODER = new TextEncoder();

/** Returns the UTF-8 byte length of a string. */
export function utf8ByteLength(value) {
  return UTF8_ENCODER.encode(String(value ?? "")).byteLength;
}

/** Returns actual byte length when available, never blindly trusting DB metadata. */
export function actualContentLength(body, object) {
  if (body instanceof Uint8Array) return String(body.byteLength);
  if (body instanceof ArrayBuffer) return String(body.byteLength);
  if (typeof object?.size === "number" && Number.isFinite(object.size) && object.size >= 0) {
    return String(object.size);
  }
  return null;
}
