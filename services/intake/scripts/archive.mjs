/**
 * Reading and packaging operator-owned submission archives.
 *
 * Attachments are stored exactly as the visitor sent them, so "seeing" one means
 * extracting it on the operator's machine. Extraction is therefore treated as an
 * untrusted-input problem: entries may not escape the destination, may not be
 * links, and are bounded in count and size. Everything here is pure and takes
 * bytes, so it is testable without a network or a filesystem.
 *
 * ZIP reading is dependency-free: the central directory is parsed directly and
 * only `store` and `deflate` entries are accepted. A format this tool does not
 * understand is refused rather than guessed at.
 *
 * TAR reading covers what real tools emit: ustar `prefix` names, GNU long names
 * (`L`/`K`), pax extended headers (`x`/`g`) and base-256 sizes. An entry the
 * reader cannot represent — a device, a fifo, a sparse file — is either reported
 * in `notices` or refused outright; none of them disappears silently, because a
 * file the operator cannot see is a file they will wrongly assume was never sent.
 */
import { gunzipSync, inflateRawSync } from "node:zlib";

export const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
});

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;

const TAR_BLOCK = 512;

/** One path segment list, or `null` when the name would escape the destination. */
export function safeEntryPath(name) {
  if (typeof name !== "string") return null;
  const normalised = name.replace(/\\/g, "/");
  if (normalised.startsWith("/")) return null;
  if (/^[A-Za-z]:/.test(normalised)) return null;
  const parts = [];
  for (const part of normalised.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  if (parts.length === 0) return null;
  return parts.join("/");
}

function assertWithinLimits(entries, limits) {
  if (entries.length > limits.maxEntries) {
    throw new Error(
      `That archive has ${entries.length} files; the limit is ${limits.maxEntries}.`,
    );
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.data.length > limits.maxEntryBytes) {
      throw new Error(`"${entry.path}" is larger than the per-file limit.`);
    }
    total += entry.data.length;
    if (total > limits.maxTotalBytes) {
      throw new Error("The archive is larger than the total extraction limit.");
    }
  }
}

/**
 * Two entries writing the same path means one of them silently replaces the
 * other on disk, so which bytes you look at depends on extraction order. Real
 * archives do not do this; an archive that does is refused.
 */
function assertUniquePaths(entries) {
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.path)) {
      throw new Error(`"${entry.path}" appears twice in the archive.`);
    }
    seen.add(entry.path);
  }
}

function readUint16(buffer, offset) {
  return buffer.readUInt16LE(offset);
}

function readUint32(buffer, offset) {
  return buffer.readUInt32LE(offset);
}

/** Locates the end-of-central-directory record by scanning backwards. */
function findEndOfCentralDirectory(buffer) {
  const earliest = Math.max(0, buffer.length - 65_557);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (readUint32(buffer, offset) === ZIP_END) return offset;
  }
  return -1;
}

function isSymlink(externalAttributes) {
  const mode = (externalAttributes >>> 16) & 0xffff;
  return (mode & 0o170000) === 0o120000;
}

export function extractZip(buffer, limits = DEFAULT_LIMITS) {
  const end = findEndOfCentralDirectory(buffer);
  if (end === -1) throw new Error("That file is not a readable zip archive.");

  const count = readUint16(buffer, end + 10);
  const directoryOffset = readUint32(buffer, end + 16);
  if (count > limits.maxEntries) {
    throw new Error(
      `That archive has ${count} files; the limit is ${limits.maxEntries}.`,
    );
  }
  if (directoryOffset >= buffer.length) {
    throw new Error("That zip archive is truncated.");
  }

  const entries = [];
  let cursor = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > buffer.length) {
      throw new Error("That zip archive is truncated.");
    }
    if (readUint32(buffer, cursor) !== ZIP_CENTRAL) {
      throw new Error("That zip archive has an unreadable directory.");
    }
    const flags = readUint16(buffer, cursor + 8);
    const method = readUint16(buffer, cursor + 10);
    const compressedSize = readUint32(buffer, cursor + 20);
    const uncompressedSize = readUint32(buffer, cursor + 24);
    const nameLength = readUint16(buffer, cursor + 28);
    const extraLength = readUint16(buffer, cursor + 30);
    const commentLength = readUint16(buffer, cursor + 32);
    const externalAttributes = readUint32(buffer, cursor + 38);
    const localOffset = readUint32(buffer, cursor + 42);
    const rawName = buffer.toString(
      "utf8",
      cursor + 46,
      cursor + 46 + nameLength,
    );
    cursor += 46 + nameLength + extraLength + commentLength;

    if (flags & 0x1) {
      throw new Error("That archive is encrypted; it cannot be opened here.");
    }
    if (rawName.endsWith("/")) continue; // directory entry
    if (isSymlink(externalAttributes)) {
      throw new Error(`"${rawName}" is a link, which is never extracted.`);
    }
    const path = safeEntryPath(rawName);
    if (!path) {
      throw new Error(`"${rawName}" would extract outside the destination.`);
    }
    if (localOffset + 30 > buffer.length) {
      throw new Error("That zip archive is truncated.");
    }
    if (readUint32(buffer, localOffset) !== ZIP_LOCAL) {
      throw new Error("That zip archive has an unreadable entry.");
    }
    const localNameLength = readUint16(buffer, localOffset + 26);
    const localExtraLength = readUint16(buffer, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) {
      throw new Error("That zip archive is truncated.");
    }
    const raw = buffer.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      data = inflateRawSync(raw, {
        maxOutputLength: Math.max(uncompressedSize, 1),
      });
    } else {
      throw new Error(
        `"${path}" uses compression method ${method}, which is not supported.`,
      );
    }
    if (uncompressedSize > 0 && data.length !== uncompressedSize) {
      throw new Error(`"${path}" did not extract to its declared size.`);
    }
    entries.push({ path, data });
  }

  assertWithinLimits(entries, limits);
  assertUniquePaths(entries);
  return entries;
}

/** A NUL-terminated tar string field, as written by every tar implementation. */
function readTarString(buffer, offset, length) {
  const raw = buffer.toString("utf8", offset, offset + length);
  const nul = raw.indexOf("\0");
  return nul === -1 ? raw : raw.slice(0, nul);
}

/**
 * Reads a tar numeric field.
 *
 * Octal is the common case, base-256 is what GNU and star use for values that do
 * not fit (large files), and anything else is `NaN` so the caller fails loudly
 * instead of accepting a size of zero and reading the wrong bytes.
 */
function parseTarNumber(buffer, offset, length) {
  if (buffer[offset] & 0x80) {
    let value = 0;
    for (let index = offset + 1; index < offset + length; index += 1) {
      value = value * 256 + buffer[index];
      if (!Number.isSafeInteger(value)) return Number.NaN;
    }
    return value;
  }
  const raw = buffer
    .toString("ascii", offset, offset + length)
    .replace(/\0.*$/, "")
    .trim();
  if (raw === "") return 0;
  if (!/^[0-7]+$/.test(raw)) return Number.NaN;
  return Number.parseInt(raw, 8);
}

/** Header checksum with the checksum field itself read as spaces, as specified. */
function tarChecksum(header) {
  let unsigned = 0;
  let signed = 0;
  for (let index = 0; index < TAR_BLOCK; index += 1) {
    const byte = index >= 148 && index < 156 ? 0x20 : header[index];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return { unsigned, signed };
}

/**
 * Parses pax extended-header records: `<length> <key>=<value>\n`, where the
 * length counts its own digits. A malformed record is refused rather than
 * guessed at, because guessing here means writing a file at the wrong path.
 */
export function parsePaxRecords(data, label = "pax header") {
  const records = new Map();
  let offset = 0;
  while (offset < data.length) {
    if (data.subarray(offset).every((byte) => byte === 0)) break; // block padding
    const space = data.indexOf(0x20, offset);
    const malformed = () => new Error(`"${label}" has an unreadable pax record.`);
    if (space <= offset) throw malformed();
    const lengthText = data.toString("utf8", offset, space);
    if (!/^\d+$/.test(lengthText)) throw malformed();
    const length = Number.parseInt(lengthText, 10);
    // The record must at least cover its own length prefix and one byte of body.
    if (length <= space - offset + 1 || offset + length > data.length) {
      throw malformed();
    }
    let record = data.toString("utf8", space + 1, offset + length);
    if (record.endsWith("\n")) record = record.slice(0, -1);
    const equals = record.indexOf("=");
    if (equals <= 0) throw malformed();
    records.set(record.slice(0, equals), record.slice(equals + 1));
    offset += length;
  }
  return records;
}

/** Entry types that carry no file of their own and are reported, not dropped. */
const SKIPPED_TAR_TYPES = new Map([
  ["3", "a character device is not a file and is never extracted"],
  ["4", "a block device is not a file and is never extracted"],
  ["6", "a fifo is not a file and is never extracted"],
  ["V", "a volume label is not a file"],
]);

/** GNU incremental entries encode deletions and dumps; they are not readable as files. */
const REFUSED_TAR_TYPES = new Set(["D", "M", "N"]);

/**
 * Extracts a tar stream.
 *
 * `notices` collects entries that were understood but could not become files
 * (`{ path, reason }`), so the caller can tell the operator what an archive
 * contained beyond the files that were written.
 */
export function extractTar(buffer, limits = DEFAULT_LIMITS, notices = []) {
  const entries = [];
  const globalPax = new Map();
  let pending = { path: null, linkPath: null, size: null };
  let offset = 0;
  let zeroBlocks = 0;

  const resetPending = () => {
    pending = { path: null, linkPath: null, size: null };
  };

  while (offset + TAR_BLOCK <= buffer.length) {
    const header = buffer.subarray(offset, offset + TAR_BLOCK);
    if (header.every((byte) => byte === 0)) {
      zeroBlocks += 1;
      offset += TAR_BLOCK;
      if (zeroBlocks >= 2) break;
      continue;
    }
    zeroBlocks = 0;

    // Without a checksum check a damaged header shifts every following block,
    // which reads as plausible-looking garbage instead of an error.
    const declaredChecksum = parseTarNumber(header, 148, 8);
    const { unsigned, signed } = tarChecksum(header);
    if (
      !Number.isFinite(declaredChecksum) ||
      (declaredChecksum !== unsigned && declaredChecksum !== signed)
    ) {
      throw new Error(
        "That tar archive has a damaged header, so it cannot be read reliably.",
      );
    }

    const headerName = readTarString(header, 0, 100);
    const magic = header.toString("latin1", 257, 263);
    const version = header.toString("latin1", 263, 265);
    // `prefix` only exists in POSIX ustar; in GNU headers those bytes hold other
    // data, so using them there would invent a path.
    const prefix =
      magic === "ustar\0" && version === "00"
        ? readTarString(header, 345, 155)
        : "";
    const typeflag = String.fromCharCode(header[156] || 0);
    const headerSize = parseTarNumber(header, 124, 12);
    if (!Number.isFinite(headerSize) || headerSize < 0) {
      throw new Error(`"${headerName}" declares a size that cannot be read.`);
    }

    const isFile = typeflag === "0" || typeflag === "\0" || typeflag === "7";
    const size = isFile && pending.size !== null ? pending.size : headerSize;
    const dataStart = offset + TAR_BLOCK;
    const dataEnd = dataStart + size;
    if (!Number.isSafeInteger(size) || dataEnd > buffer.length) {
      throw new Error(
        `"${pending.path ?? headerName}" is larger than the archive holds.`,
      );
    }
    offset = dataStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;

    const effectiveName = pending.path ?? (prefix ? `${prefix}/${headerName}` : headerName);

    if (typeflag === "L" || typeflag === "K") {
      const value = readTarString(buffer, dataStart, size);
      if (!value) {
        notices.push({
          path: effectiveName,
          reason: "an empty long-name header was ignored",
        });
        continue;
      }
      if (typeflag === "L") pending.path = value;
      else pending.linkPath = value;
      continue;
    }

    if (typeflag === "x" || typeflag === "g") {
      const records = parsePaxRecords(
        buffer.subarray(dataStart, dataEnd),
        effectiveName,
      );
      for (const key of records.keys()) {
        if (key.startsWith("GNU.sparse")) {
          throw new Error(
            `"${effectiveName}" is a sparse file, which cannot be extracted faithfully.`,
          );
        }
      }
      if (typeflag === "g") {
        for (const [key, value] of records) globalPax.set(key, value);
        continue;
      }
      const merged = new Map([...globalPax, ...records]);
      if (merged.has("path")) pending.path = merged.get("path");
      if (merged.has("linkpath")) pending.linkPath = merged.get("linkpath");
      if (merged.has("size")) {
        const overridden = Number(merged.get("size"));
        if (!Number.isSafeInteger(overridden) || overridden < 0) {
          throw new Error(`"${effectiveName}" declares a size that cannot be read.`);
        }
        pending.size = overridden;
      }
      continue;
    }

    if (typeflag === "5" || effectiveName.endsWith("/")) {
      resetPending();
      continue;
    }

    if (typeflag === "1" || typeflag === "2") {
      const kind = typeflag === "1" ? "hard link" : "symbolic link";
      const target = pending.linkPath ? ` to "${pending.linkPath}"` : "";
      throw new Error(
        `"${effectiveName}" is a link (${kind}${target}), which is never extracted.`,
      );
    }

    if (typeflag === "S") {
      throw new Error(
        `"${effectiveName}" is a sparse file, which cannot be extracted faithfully.`,
      );
    }
    if (REFUSED_TAR_TYPES.has(typeflag)) {
      throw new Error(
        `"${effectiveName}" is a GNU incremental entry, which is not supported.`,
      );
    }
    if (!isFile) {
      notices.push({
        path: effectiveName,
        reason:
          SKIPPED_TAR_TYPES.get(typeflag) ??
          `an entry of type "${typeflag}" is not a file`,
      });
      resetPending();
      continue;
    }

    const path = safeEntryPath(effectiveName);
    if (!path) {
      throw new Error(`"${effectiveName}" would extract outside the destination.`);
    }
    entries.push({
      path,
      data: Buffer.from(buffer.subarray(dataStart, dataEnd)),
    });
    if (entries.length > limits.maxEntries) {
      throw new Error(`That archive has more than ${limits.maxEntries} files.`);
    }
    resetPending();
  }

  if (pending.path !== null || pending.linkPath !== null || pending.size !== null) {
    notices.push({
      path: pending.path ?? "(unnamed)",
      reason:
        "a long-name or pax header at the end of the archive applies to no file",
    });
  }

  assertWithinLimits(entries, limits);
  assertUniquePaths(entries);
  return entries;
}

/**
 * Extracts a supported archive by name. `.zip` and the gzip tar family are the
 * formats the participant form accepts; anything else is left as a single file.
 */
export function extractArchive(name, bytes, limits = DEFAULT_LIMITS) {
  const lower = String(name ?? "").toLowerCase();
  const buffer = Buffer.from(bytes);
  const notices = [];
  if (lower.endsWith(".zip")) {
    return { format: "zip", entries: extractZip(buffer, limits), notices };
  }
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    return {
      format: "tar.gz",
      entries: extractTar(gunzipSync(buffer), limits, notices),
      notices,
    };
  }
  if (lower.endsWith(".gz")) {
    const inner = gunzipSync(buffer);
    return {
      format: "gz",
      entries: [
        {
          path: safeEntryPath(lower.replace(/\.gz$/, "")) ?? "content",
          data: inner,
        },
      ],
      notices,
    };
  }
  return { format: "file", entries: [], notices };
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value;
  }
  return table;
})();

function crc32(buffer) {
  let crc = ~0;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (~crc) >>> 0;
}

/**
 * Builds a plain (uncompressed) zip. Anyone can open it with the tools they
 * already have, which is the point: the operator may need to forward it.
 */
export function createZip(entries) {
  if (entries.length > 0xffff) throw new Error("Too many files for one zip.");

  const locals = [];
  const central = [];
  let offset = 0;
  // 1980-01-01 00:00 keeps the output reproducible.
  const dosTime = 0;
  const dosDate = 0x21;

  for (const entry of entries) {
    const path = safeEntryPath(entry.path);
    if (!path) throw new Error(`Refusing to package "${entry.path}".`);
    const name = Buffer.from(path, "utf8");
    const data = Buffer.from(entry.data);
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(ZIP_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(ZIP_CENTRAL, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(dosTime, 12);
    header.writeUInt16LE(dosDate, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    // `<<` would overflow into a negative int32; multiply to stay unsigned.
    header.writeUInt32LE(0o100644 * 0x10000, 38);
    header.writeUInt32LE(offset, 42);

    locals.push(local, name, data);
    central.push(header, name);
    offset += local.length + name.length + data.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(ZIP_END, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, directory, end]);
}
