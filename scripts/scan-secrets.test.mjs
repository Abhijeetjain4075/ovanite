import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import {
  findCredentialShapes,
  isForbiddenPath,
  scanRepository,
} from "./scan-secrets.mjs";

describe("isForbiddenPath", () => {
  it("refuses secrets, exports, key material, credential stores and dotenv files case-insensitively", () => {
    for (const path of [
      ".secrets/intake-admin-token",
      "intake-export/submissions.json",
      "nested/.env",
      "config/.ENV.PRODUCTION",
      "ops/.dev.vars",
      "credentials.json",
      "certs/server.PEM",
      "id_rsa",
      "id_ecdsa",
      "id_dsa",
      "keys/ID_ED25519",
      ".npmrc",
      "home/.pgpass",
      ".netrc",
      ".dfx/identity/default/identity.pem",
      "keys/deploy.ppk",
      "keys/store.jks",
      "vault/secrets.kdbx",
    ]) {
      assert.ok(isForbiddenPath(path), path);
    }
  });

  it("allows documented templates, public keys, and ordinary source", () => {
    for (const path of [
      ".env.example",
      ".env.sample",
      ".env.template",
      "id_rsa.pub",
      "keys/id_ed25519.pub",
      "id_ecdsa.PUB",
      "src/frontend/src/lib/intake.ts",
      "services/intake/src/core.js",
      "docs/operations/backup-and-retention.md",
    ]) {
      assert.equal(isForbiddenPath(path), null, path);
    }
  });
});

describe("findCredentialShapes", () => {
  it("recognises expanded credential shapes built dynamically", () => {
    assert.ok(findCredentialShapes("a ghp_" + "a".repeat(30)).includes("github-token"));
    assert.ok(findCredentialShapes("github_pat_" + "A".repeat(24)).includes("github-token"));
    assert.ok(findCredentialShapes("AKIA" + "A".repeat(16)).includes("aws-access-key"));
    assert.ok(findCredentialShapes("ASIA" + "B".repeat(16)).includes("aws-access-key"));
    assert.ok(findCredentialShapes("sk-proj-" + "a".repeat(28)).includes("openai-key"));
    assert.ok(findCredentialShapes("sk-svcacct-" + "a".repeat(28)).includes("openai-key"));
    assert.ok(findCredentialShapes("sk-admin-" + "a".repeat(28)).includes("openai-key"));
    assert.ok(findCredentialShapes("sk-ant-" + "a".repeat(24)).includes("anthropic-key"));
    assert.ok(findCredentialShapes("re_" + "a".repeat(28)).includes("resend-key"));
    assert.ok(findCredentialShapes("sk_live_" + "a".repeat(24)).includes("stripe-key"));
    assert.ok(findCredentialShapes("rk_live_" + "a".repeat(24)).includes("stripe-key"));
    assert.ok(findCredentialShapes("whsec_" + "a".repeat(24)).includes("stripe-key"));
    assert.ok(findCredentialShapes("AIza" + "0".repeat(35)).includes("google-api-key"));
    assert.ok(findCredentialShapes("sbp_" + "a".repeat(24)).includes("supabase-key"));
    assert.ok(findCredentialShapes("sb_secret_" + "a".repeat(24)).includes("supabase-key"));
    assert.ok(findCredentialShapes("cfut_" + "a".repeat(24)).includes("cloudflare-token"));
    assert.ok(findCredentialShapes("cfoa_" + "a".repeat(24)).includes("cloudflare-token"));
    assert.ok(findCredentialShapes("cfat_" + "a".repeat(24)).includes("cloudflare-token"));
    assert.ok(findCredentialShapes("xoxe." + "a".repeat(20)).includes("slack-token"));
    assert.ok(findCredentialShapes("xapp-" + "1-A123-456-" + "a".repeat(12)).includes("slack-token"));
    assert.ok(
      findCredentialShapes("https://hooks.slack.com/services/T12345/B12345/" + "A".repeat(20)).includes("slack-webhook"),
    );
    assert.ok(
      findCredentialShapes("https://discord.com/api/webhooks/1234567890/" + "a".repeat(24)).includes("discord-webhook"),
    );
    assert.ok(findCredentialShapes("Authorization: Basic " + "dXNlcjpwYXNzMTIz").includes("basic-auth-header"));
    assert.ok(findCredentialShapes("Authorization: Bearer " + "a+b/c=".repeat(6)).includes("bearer-literal"));
    assert.ok(
      findCredentialShapes(["postgres://app", "realpass@prod-db.mycompany.io:5432/app"].join(":")).includes("database-url-password"),
    );
    assert.ok(
      findCredentialShapes(["mongodb+srv://app", "realpass@cluster0.mycompany.io/app"].join(":")).includes("database-url-password"),
    );
    assert.ok(
      findCredentialShapes(["postgres://app", "realpass@[2001:db8::1]:5432/app"].join(":")).includes("database-url-password"),
    );
    assert.ok(
      findCredentialShapes("sk-proj-" + "a_b-c1234".repeat(4)).includes("openai-key"),
    );
    const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    assert.deepEqual(findCredentialShapes(header), []);
    assert.ok(
      findCredentialShapes(`${header}\n${" ".repeat(100)}${"MIIE".repeat(12)}\n`).includes("private-key-block"),
    );
    const pgpHeader = ["-----BEGIN PGP", "PRIVATE KEY BLOCK-----"].join(" ");
    assert.ok(
      findCredentialShapes(`${pgpHeader}\nVersion: Test\n\n${"mQIN".repeat(12)}\n`).includes("pgp-private-key"),
    );
  });

  it("does not flag documentation placeholders, variable interpolation, or synthetic test DB URLs", () => {
    assert.deepEqual(
      findCredentialShapes('-H "Authorization: Bearer $INTAKE_ADMIN_TOKEN"'),
      [],
    );
    assert.deepEqual(
      findCredentialShapes("mysql://portal:test@db.example.invalid/portal"),
      [],
    );
    assert.deepEqual(
      findCredentialShapes("mysql://portal:s3cr3t@127.0.0.1:3306/ovanite_portal"),
      [],
    );
    assert.deepEqual(findCredentialShapes("failure_reason erasure_incomplete explore_products"), []);
    assert.deepEqual(findCredentialShapes(""), []);
  });
});

async function seedRepository(files) {
  const cwd = await mkdtemp(join(tmpdir(), "secret-scan-"));
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["config", "user.email", "scan@example.test"], { cwd });
  execFileSync("git", ["config", "user.name", "scan"], { cwd });
  for (const [path, content] of Object.entries(files)) {
    const target = join(cwd, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  execFileSync("git", ["add", "-A"], { cwd });
  execFileSync("git", ["commit", "-qm", "seed"], { cwd });
  return cwd;
}

describe("scanRepository", () => {
  it("reports nothing for a clean repository", async () => {
    const cwd = await seedRepository({ "notes.txt": "harmless\n" });
    const { findings } = scanRepository({ cwd, needles: ["supersecretvalue"] });
    assert.deepEqual(findings, []);
  });

  it("catches a committed token, a forbidden path and a credential shape", async () => {
    const cwd = await seedRepository({
      "leak.txt": "token=supersecretvalue\n",
      ".secrets/token": "supersecretvalue\n",
      "deploy.sh": "curl -H 'Authorization: Bearer " + "b".repeat(40) + "'\n",
    });
    const { findings } = scanRepository({ cwd, needles: ["supersecretvalue"] });

    const kinds = findings.map((finding) => finding.kind);
    assert.ok(kinds.includes("tracked-path"), "tracked forbidden path");
    assert.ok(kinds.includes("historical-path"), "historical forbidden path");
    assert.ok(kinds.includes("known-value"), "known value in history");
    assert.ok(kinds.includes("credential-shape"), "credential shape");
  });

  it("reports all paths sharing the same blob SHA and finds needles in binary blobs", async () => {
    const duplicate = "curl -H 'Authorization: Bearer " + "z".repeat(40) + "'\n";
    const binaryPayload = Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from("needlebinvalue"), Buffer.from([0x00, 0xff])]);
    const cwd = await seedRepository({
      "copy-a.sh": duplicate,
      "copy-b.sh": duplicate,
      "blob.bin": binaryPayload,
    });
    const { findings } = scanRepository({ cwd, needles: ["needlebinvalue"] });
    const bearerPaths = findings
      .filter((f) => f.kind === "credential-shape" && f.label === "bearer-literal")
      .map((f) => f.path);
    assert.ok(bearerPaths.includes("copy-a.sh"), JSON.stringify(findings));
    assert.ok(bearerPaths.includes("copy-b.sh"), JSON.stringify(findings));
    assert.ok(
      findings.some((f) => f.kind === "known-value" && f.path === "blob.bin"),
      JSON.stringify(findings),
    );
  });

  it("searches short needles too, above the noise floor", async () => {
    const cwd = await seedRepository({ "notes.txt": "brand: Ovanite\n" });
    const { findings } = scanRepository({ cwd, needles: ["Ovanite"] });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].kind, "known-value");
  });

  it("finds a credential shape in a file that was later deleted", async () => {
    const cwd = await seedRepository({
      "gone.sh": "curl -H 'Authorization: Bearer " + "c".repeat(40) + "'\n",
    });
    execFileSync("git", ["rm", "-q", "gone.sh"], { cwd });
    execFileSync("git", ["commit", "-qm", "remove"], { cwd });

    const { findings } = scanRepository({ cwd });
    assert.ok(
      findings.some(
        (finding) =>
          finding.kind === "credential-shape" && finding.path === "gone.sh",
      ),
      JSON.stringify(findings),
    );
  });

  it("never prints the secret value in its findings", async () => {
    const cwd = await seedRepository({
      "leak.txt": "token=supersecretvalue\n",
    });
    const { findings } = scanRepository({ cwd, needles: ["supersecretvalue"] });
    assert.ok(findings.length > 0);
    assert.equal(JSON.stringify(findings).includes("supersecretvalue"), false);
  });

  it("rejects unknown flags and missing flag values", () => {
    const unknown = spawnSync(process.execPath, ["scripts/scan-secrets.mjs", "--bogus"], { encoding: "utf8" });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown argument/i);

    const missingNeedle = spawnSync(process.execPath, ["scripts/scan-secrets.mjs", "--needle"], { encoding: "utf8" });
    assert.equal(missingNeedle.status, 1);
    assert.match(missingNeedle.stderr, /--needle/);

    const missingFile = spawnSync(process.execPath, ["scripts/scan-secrets.mjs", "--needles-file"], { encoding: "utf8" });
    assert.equal(missingFile.status, 1);
    assert.match(missingFile.stderr, /--needles-file/);
  });
});
