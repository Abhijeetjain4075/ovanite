import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("deploy manifest", () => {
  it("lists every src module and every local import target", async () => {
    const manifest = JSON.parse(
      await readFile(resolve(ROOT, "sites.deploy.json"), "utf8"),
    );
    const listed = new Map(manifest.modules.map((entry) => [entry.name, entry.path]));
    const files = (await readdir(resolve(ROOT, "src"))).filter((name) =>
      name.endsWith(".js"),
    );
    for (const name of files) {
      assert.ok(listed.has(name), `manifest is missing module ${name}`);
      assert.equal(listed.get(name), `./src/${name}`);
    }
    assert.ok(listed.has(manifest.entrypoint), "entrypoint is not a listed module");
    for (const name of files) {
      const source = await readFile(resolve(ROOT, "src", name), "utf8");
      for (const match of source.matchAll(/from\s+["']\.\/([^"']+)["']/g)) {
        assert.ok(
          listed.has(match[1]),
          `${name} imports ${match[1]}, which is not in sites.deploy.json`,
        );
      }
    }
  });
});
