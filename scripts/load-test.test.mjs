import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import test from "node:test";

import {
  createSafeLookup,
  isDisallowedIp,
  normalizeHeaders,
  validateOptions,
} from "./load-test.mjs";

const SCRIPT = "scripts/load-test.mjs";

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function withServer(handler, runTest) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await runTest(`http://127.0.0.1:${port}/health`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("importing load-test.mjs does not run CLI and exports safety helpers", () => {
  assert.equal(typeof isDisallowedIp, "function");
  assert.equal(typeof createSafeLookup, "function");
  assert.equal(typeof normalizeHeaders, "function");
  assert.equal(typeof validateOptions, "function");
});

test("rejects invalid usage, plain HTTP without opt-in, missing allowlist, and Host override", async () => {
  const missingUrl = await run([]);
  assert.equal(missingUrl.code, 1);
  assert.match(missingUrl.stderr, /--url must be an absolute/);

  const badConcurrency = await run(["--url", "http://127.0.0.1:1/", "--allow-insecure-local", "--concurrency", "0"]);
  assert.equal(badConcurrency.code, 1);

  const highConcurrency = await run(["--url", "https://example.test/", "--allowed-hosts", "example.test", "--concurrency", "101"]);
  assert.equal(highConcurrency.code, 1);
  assert.match(highConcurrency.stderr, /between 1 and 100/);

  const credentialed = await run(["--url", "https://user:pass@example.test/", "--allowed-hosts", "example.test"]);
  assert.equal(credentialed.code, 1);
  assert.match(credentialed.stderr, /must not contain credentials/);

  const insecureHttp = await run(["--url", "http://example.test/health"]);
  assert.equal(insecureHttp.code, 1);
  assert.match(insecureHttp.stderr, /https/i);

  const missingAllowlist = await run(["--url", "https://example.test/health"], {
    OVANITE_LOAD_TEST_ALLOWED_HOSTS: "",
  });
  assert.equal(missingAllowlist.code, 1);
  assert.match(missingAllowlist.stderr, /allowlist|allowed/i);

  const wrongAllowlist = await run([
    "--url",
    "https://example.test/health",
    "--allowed-hosts",
    "other.example.test",
  ]);
  assert.equal(wrongAllowlist.code, 1);
  assert.match(wrongAllowlist.stderr, /allowlist|allowed/i);

  const hostOverride = await run([
    "--url",
    "https://example.test/health",
    "--allowed-hosts",
    "example.test",
    "--header",
    "HoSt: evil.example",
  ]);
  assert.equal(hostOverride.code, 1);
  assert.match(hostOverride.stderr, /Host/i);

  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node scripts\/load-test\.mjs/);
});

test("rejects non-global IPv4 and IPv6 addresses while allowing public addresses", () => {
  const disallowed = [
    "0.0.0.0",
    "0.1.2.3",
    "10.0.0.1",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.19.255.254",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:10.0.0.1",
    "64:ff9b::127.0.0.1",
    "64:ff9b::169.254.169.254",
    "64:ff9b::7f00:1",
    "2002:7f00:0001::1",
    "2002:a9fe:a9fe::1",
    "2001:db8::1",
  ];
  for (const ip of disallowed) {
    assert.equal(isDisallowedIp(ip), true, `expected ${ip} to be rejected`);
  }
  const allowed = [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "100.128.0.1",
    "172.32.0.1",
    "198.20.0.1",
    "2606:2800:220:1:248:1893:25c8:1946",
    "2001:4860:4860::8888",
  ];
  for (const ip of allowed) {
    assert.equal(isDisallowedIp(ip), false, `expected ${ip} to be allowed`);
  }
});

test("createSafeLookup validates DNS answers at connect time against rebinding", async () => {
  const rebindLookup = createSafeLookup({
    allowInsecureLocal: false,
    resolveImpl: (_host, _opts, cb) =>
      cb(null, [{ address: "169.254.169.254", family: 4 }]),
  });
  await assert.rejects(
    () =>
      new Promise((resolve, reject) =>
        rebindLookup("portal.example.test", { all: true }, (err, addrs) =>
          err ? reject(err) : resolve(addrs),
        ),
      ),
    /non-public|disallowed/i,
  );

  const mixedLookup = createSafeLookup({
    allowInsecureLocal: false,
    resolveImpl: (_host, _opts, cb) =>
      cb(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]),
  });
  await assert.rejects(
    () =>
      new Promise((resolve, reject) =>
        mixedLookup("portal.example.test", {}, (err, addr) =>
          err ? reject(err) : resolve(addr),
        ),
      ),
    /non-public|disallowed/i,
  );

  const publicLookup = createSafeLookup({
    allowInsecureLocal: false,
    resolveImpl: (_host, _opts, cb) =>
      cb(null, [{ address: "93.184.216.34", family: 4 }]),
  });
  const single = await new Promise((resolve, reject) =>
    publicLookup("portal.example.test", {}, (err, addr, family) =>
      err ? reject(err) : resolve({ addr, family }),
    ),
  );
  assert.deepEqual(single, { addr: "93.184.216.34", family: 4 });
  const all = await new Promise((resolve, reject) =>
    publicLookup("portal.example.test", { all: true }, (err, list) =>
      err ? reject(err) : resolve(list),
    ),
  );
  assert.deepEqual(all, [{ address: "93.184.216.34", family: 4 }]);
});

test("passes against a healthy target and reports the summary", async () => {
  await withServer(
    (_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    },
    async (url) => {
      const result = await run([
        "--url",
        url,
        "--allow-insecure-local",
        "--concurrency",
        "2",
        "--duration",
        "1",
        "--p95",
        "5000",
        "--json",
      ]);
      assert.equal(result.code, 0, result.stderr);
      const summary = JSON.parse(result.stdout.trim());
      assert.ok(summary.requests > 0);
      assert.equal(summary.failed, 0);
      assert.equal(summary.passed, true);
      assert.ok(summary.latencyMs.p95 >= 0);
      assert.ok(summary.okLatencyMs.sampleCount > 0);
      assert.equal(summary.errorLatencyMs.sampleCount, 0);
    },
  );
});

test("counts 3xx redirects as non-2xx status errors rather than ok", async () => {
  await withServer(
    (_request, response) => {
      response.writeHead(302, { location: "http://169.254.169.254/latest" });
      response.end("redirect");
    },
    async (url) => {
      const result = await run([
        "--url",
        url,
        "--allow-insecure-local",
        "--concurrency",
        "1",
        "--duration",
        "1",
        "--max-error-rate",
        "0",
        "--json",
      ]);
      assert.equal(result.code, 2);
      const summary = JSON.parse(result.stdout.trim());
      assert.equal(summary.ok, 0);
      assert.ok(summary.statusErrors > 0);
      assert.equal(summary.passed, false);
    },
  );
});

test("fails with exit code 2 when the target returns server errors and splits latency buckets", async () => {
  await withServer(
    (_request, response) => {
      response.writeHead(500);
      response.end("boom");
    },
    async (url) => {
      const result = await run([
        "--url",
        url,
        "--allow-insecure-local",
        "--concurrency",
        "2",
        "--duration",
        "1",
        "--max-error-rate",
        "0",
        "--json",
      ]);
      assert.equal(result.code, 2);
      const summary = JSON.parse(result.stdout.trim());
      assert.equal(summary.passed, false);
      assert.ok(summary.statusErrors > 0);
      assert.equal(summary.okLatencyMs.sampleCount, 0);
      assert.ok(summary.errorLatencyMs.sampleCount > 0);
    },
  );
});

test("fails when the p95 objective is breached", async () => {
  await withServer(
    (_request, response) => {
      setTimeout(() => {
        response.writeHead(200);
        response.end("slow");
      }, 120);
    },
    async (url) => {
      const result = await run([
        "--url",
        url,
        "--allow-insecure-local",
        "--concurrency",
        "1",
        "--duration",
        "1",
        "--p95",
        "1",
        "--max-error-rate",
        "1",
        "--json",
      ]);
      assert.equal(result.code, 2);
      const summary = JSON.parse(result.stdout.trim());
      assert.equal(summary.passed, false);
    },
  );
});

test("measures full response time after the body has finished streaming", async () => {
  await withServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.write("headers are immediate");
    setTimeout(() => response.end("body arrives later"), 150);
  }, async (url) => {
    const result = await run([
      "--url", url, "--allow-insecure-local", "--concurrency", "1", "--duration", "1",
      "--p95", "50", "--max-error-rate", "1", "--json",
    ]);
    assert.equal(result.code, 2);
    const summary = JSON.parse(result.stdout.trim());
    assert.ok(summary.latencyMs.p95 >= 100, JSON.stringify(summary));
    assert.ok(summary.okLatencyMs.p95 >= 100, JSON.stringify(summary));
  });
});

test("bounds response-body memory and reports oversize responses as failures", async () => {
  await withServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.end(Buffer.alloc(1024));
  }, async (url) => {
    const result = await run([
      "--url", url, "--allow-insecure-local", "--concurrency", "2", "--duration", "1",
      "--max-response-bytes", "32", "--max-error-rate", "0", "--json",
    ]);
    assert.equal(result.code, 2);
    const summary = JSON.parse(result.stdout.trim());
    assert.ok(summary.responseTooLargeErrors > 0, JSON.stringify(summary));
    assert.equal(summary.maxResponseBytes, 32);
  });
});

