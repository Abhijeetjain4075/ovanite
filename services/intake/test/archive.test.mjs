import assert from "node:assert/strict";
import { deflateRawSync, gzipSync } from "node:zlib";
import { describe, it } from "node:test";

import {
  createZip,
  extractArchive,
  extractTar,
  extractZip,
  safeEntryPath,
} from "../scripts/archive.mjs";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal zip writer for fixtures: lets a test choose `store` or `deflate`. */
function buildZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.path, "utf8");
    const method = entry.method ?? 0;
    const body = method === 8 ? deflateRawSync(entry.data) : Buffer.from(entry.data);
    const checksum = entry.crc ?? crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(method, 10);
    header.writeUInt32LE(checksum, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(entry.data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(entry.externalAttributes ?? 0o100644 * 0x10000, 38);
    header.writeUInt32LE(offset, 42);

    locals.push(local, name, body);
    central.push(header, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function tarHeader(name, size, typeflag = "0", { prefix = "", base256Size = false } = {}) {
  const header = Buffer.alloc(512);
  header.write(name, 0, "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  if (base256Size) {
    header[124] = 0x80;
    header.writeUInt32BE(size, 124 + 8);
  } else {
    header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  }
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write(typeflag, 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  if (prefix) header.write(prefix, 345, "utf8");
  // Real tar writes a checksum; the reader verifies it, so the fixture must too.
  let sum = 0;
  for (let index = 0; index < 512; index += 1) sum += header[index];
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

function tarBlocks(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? "");
    blocks.push(
      entry.header ??
        tarHeader(entry.path, data.length, entry.typeflag ?? "0", entry.options),
      data,
    );
    const padding = (512 - (data.length % 512)) % 512;
    if (padding > 0) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

function buildTar(entries) {
  return tarBlocks(entries);
}

/** The placeholder name GNU tar gives a long-name entry. */
const LONG_NAME_ENTRY = "././@LongLink";

/** A pax record: `<length> <key>=<value>\n`, with the length counting itself. */
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (String(length).length + body.length !== length) {
    length = String(length).length + body.length;
  }
  return `${length}${body}`;
}

describe("safeEntryPath", () => {
  it("accepts ordinary nested names", () => {
    assert.equal(safeEntryPath("src/app.ts"), "src/app.ts");
    assert.equal(safeEntryPath("./src/./app.ts"), "src/app.ts");
    assert.equal(safeEntryPath("dir\\file.txt"), "dir/file.txt");
  });

  it("refuses anything that would escape the destination", () => {
    for (const name of ["../evil", "a/../../evil", "/etc/passwd", "C:\\Windows\\x", "", "."]) {
      assert.equal(safeEntryPath(name), null, name);
    }
  });
});

describe("extractZip", () => {
  it("reads stored and deflated entries", () => {
    const zip = buildZip([
      { path: "README.md", data: Buffer.from("# hello\n") },
      { path: "src/app.ts", data: Buffer.from("export const a = 1;\n"), method: 8 },
    ]);
    const entries = extractZip(zip);
    assert.deepEqual(
      entries.map((entry) => entry.path),
      ["README.md", "src/app.ts"],
    );
    assert.equal(entries[1].data.toString(), "export const a = 1;\n");
  });

  it("skips directory entries", () => {
    const zip = buildZip([
      { path: "src/", data: Buffer.alloc(0) },
      { path: "src/app.ts", data: Buffer.from("x") },
    ]);
    assert.deepEqual(
      extractZip(zip).map((entry) => entry.path),
      ["src/app.ts"],
    );
  });

  it("refuses a traversal entry, an absolute entry and a symlink", () => {
    assert.throws(
      () => extractZip(buildZip([{ path: "../evil.txt", data: Buffer.from("x") }])),
      /outside the destination/,
    );
    assert.throws(
      () => extractZip(buildZip([{ path: "/etc/passwd", data: Buffer.from("x") }])),
      /outside the destination/,
    );
    assert.throws(
      () =>
        extractZip(
          buildZip([
            {
              path: "link",
              data: Buffer.from("/etc/passwd"),
              externalAttributes: 0o120777 * 0x10000,
            },
          ]),
        ),
      /is a link/,
    );
  });

  it("refuses an entry count above the limit", () => {
    const zip = buildZip([
      { path: "a", data: Buffer.from("1") },
      { path: "b", data: Buffer.from("2") },
    ]);
    assert.throws(
      () => extractZip(zip, { maxEntries: 1, maxEntryBytes: 10, maxTotalBytes: 10 }),
      /limit is 1/,
    );
  });

  it("refuses a file that is not a zip", () => {
    assert.throws(() => extractZip(Buffer.from("not a zip at all")), /not a readable zip/);
  });
});

describe("extractTar", () => {
  it("reads regular files and skips directories", () => {
    const tar = buildTar([
      { path: "src/", typeflag: "5" },
      { path: "src/app.ts", data: "const a = 1;\n" },
    ]);
    const entries = extractTar(tar);
    assert.deepEqual(entries.map((entry) => entry.path), ["src/app.ts"]);
    assert.equal(entries[0].data.toString(), "const a = 1;\n");
  });

  it("refuses links and traversal", () => {
    assert.throws(
      () => extractTar(buildTar([{ path: "link", typeflag: "2" }])),
      /is a link/,
    );
    assert.throws(
      () => extractTar(buildTar([{ path: "../evil", data: "x" }])),
      /outside the destination/,
    );
  });

  it("follows a GNU long-name header instead of truncating the path", () => {
    const long = `deep/${"nested/".repeat(20)}final.ts`;
    assert.ok(long.length > 100);
    const tar = tarBlocks([
      { path: LONG_NAME_ENTRY, typeflag: "L", data: long },
      { path: long.slice(0, 100), data: "export const x = 1;\n" },
    ]);
    const entries = extractTar(tar);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].path, long);
    assert.equal(entries[0].data.toString(), "export const x = 1;\n");
  });

  it("applies pax path and size to the file that follows", () => {
    const long = `pax/${"x".repeat(120)}.txt`;
    const body = "hello from pax\n";
    const pax = paxRecord("path", long) + paxRecord("size", String(body.length));
    const tar = tarBlocks([
      { path: "PaxHeader/entry", typeflag: "x", data: pax },
      // The header itself carries a zero size; the pax record governs.
      { path: "entry", data: body, header: tarHeader("entry", 0, "0") },
    ]);
    const entries = extractTar(tar);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].path, long);
    assert.equal(entries[0].data.toString(), body);
  });

  it("applies a pax linkpath and refuses the link it describes", () => {
    const pax = paxRecord("linkpath", "/etc/passwd");
    const tar = tarBlocks([
      { path: "PaxHeader/link", typeflag: "x", data: pax },
      { path: "link", typeflag: "2" },
    ]);
    assert.throws(() => extractTar(tar), /is a link \(symbolic link to "\/etc\/passwd"\)/);
  });

  it("reports an entry it cannot represent instead of dropping it", () => {
    const notices = [];
    const tar = buildTar([
      { path: "fifo", typeflag: "6" },
      { path: "keep.txt", data: "kept\n" },
    ]);
    const entries = extractTar(tar, undefined, notices);
    assert.deepEqual(entries.map((entry) => entry.path), ["keep.txt"]);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].path, "fifo");
    assert.match(notices[0].reason, /fifo/);
  });

  it("refuses a sparse file rather than writing a file with holes lost", () => {
    assert.throws(
      () => extractTar(buildTar([{ path: "sparse", typeflag: "S" }])),
      /sparse file/,
    );
    const pax = paxRecord("GNU.sparse.major", "1");
    assert.throws(
      () =>
        extractTar(
          tarBlocks([
            { path: "PaxHeader/sparse", typeflag: "x", data: pax },
            { path: "sparse", data: "x" },
          ]),
        ),
      /sparse file/,
    );
  });

  it("refuses a damaged header instead of misreading every block after it", () => {
    const tar = buildTar([{ path: "a.txt", data: "x" }]);
    tar[0] = 0x41; // break the name, not the checksum
    assert.throws(() => extractTar(tar), /damaged header/);
  });

  it("reads a base-256 size", () => {
    const body = "base256\n";
    const tar = tarBlocks([
      {
        path: "big.txt",
        data: body,
        header: tarHeader("big.txt", body.length, "0", { base256Size: true }),
      },
    ]);
    const entries = extractTar(tar);
    assert.equal(entries[0].data.toString(), body);
  });

  it("uses a ustar prefix, and refuses a name that escapes through it", () => {
    const tar = tarBlocks([
      {
        path: "app.ts",
        data: "x",
        options: { prefix: "src/lib" },
      },
    ]);
    assert.equal(extractTar(tar)[0].path, "src/lib/app.ts");

    const escaping = tarBlocks([
      { path: "passwd", data: "x", options: { prefix: "../.." } },
    ]);
    assert.throws(() => extractTar(escaping), /outside the destination/);
  });

  it("refuses two entries that write the same path", () => {
    const tar = buildTar([
      { path: "same.txt", data: "a" },
      { path: "same.txt", data: "b" },
    ]);
    assert.throws(() => extractTar(tar), /appears twice/);
  });

  it("reports a long-name header that applies to no file", () => {
    const notices = [];
    const tar = tarBlocks([
      { path: LONG_NAME_ENTRY, typeflag: "L", data: "orphan-name" },
    ]);
    extractTar(tar, undefined, notices);
    assert.equal(notices.length, 1);
    assert.match(notices[0].reason, /applies to no file/);
  });
});

describe("extractArchive", () => {
  it("routes by extension and leaves other files alone", () => {
    const zip = extractArchive("bundle.zip", buildZip([{ path: "a.txt", data: Buffer.from("a") }]));
    assert.equal(zip.format, "zip");
    assert.equal(zip.entries.length, 1);

    const tarball = extractArchive(
      "bundle.tar.gz",
      gzipSync(buildTar([{ path: "b.txt", data: "b" }])),
    );
    assert.equal(tarball.format, "tar.gz");
    assert.equal(tarball.entries[0].path, "b.txt");

    assert.deepEqual(extractArchive("notes.pdf", Buffer.from("%PDF-1.7")), {
      format: "file",
      entries: [],
      notices: [],
    });
  });
});

describe("createZip", () => {
  it("round-trips through the extractor", () => {
    const zip = createZip([
      { path: "submission.json", data: Buffer.from('{"id":"x"}\n') },
      { path: "attachments/a.txt", data: Buffer.from("hello") },
    ]);
    const entries = extractZip(zip);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].data.toString(), '{"id":"x"}\n');
    assert.equal(entries[1].data.toString(), "hello");
  });

  it("refuses to package a path outside the destination", () => {
    assert.throws(
      () => createZip([{ path: "../escape.txt", data: Buffer.from("x") }]),
      /Refusing to package/,
    );
  });
});

describe("archive integrity and decompression bounds", () => {
  it("refuses a zip entry with a tampered CRC-32 checksum", () => {
    const zip = buildZip([
      { path: "notes.txt", data: Buffer.from("hello world"), crc: 0xdeadbeef },
    ]);
    assert.throws(() => extractZip(zip), /failed checksum verification/);
  });

  it("refuses a gzip bomb that exceeds the maxTotalBytes cap", () => {
    const bomb = gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x41));
    assert.throws(
      () => extractArchive("bomb.tar.gz", bomb, { maxTotalBytes: 50 * 1024 }),
      /exceeds|limit|too large|size|max/i,
    );
  });
});
