import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import {
  DEFAULT_THRESHOLDS,
  evaluatePortalAlerts,
  parsePrometheusText,
  postAlertWebhook,
  resolveWebhookUrl,
} from "./check-portal-alerts.mjs";

const scriptPath = fileURLToPath(new URL("./check-portal-alerts.mjs", import.meta.url));
const TOKEN = "t".repeat(40);

function healthyMetrics({ requests = 100, serverErrors = 0, p95Bucket = "0.25" } = {}) {
  const ok = requests - serverErrors;
  return [
    `portal_build_info{release="v1.2.3"} 1`,
    `portal_http_requests_total{method="GET",route="/api/trpc",status="200"} ${ok}`,
    `portal_http_requests_total{method="POST",route="/api/trpc",status="500"} ${serverErrors}`,
    `portal_http_request_duration_seconds_bucket{route="/api/trpc",le="0.1"} ${Math.floor(requests * 0.5)}`,
    `portal_http_request_duration_seconds_bucket{route="/api/trpc",le="${p95Bucket}"} ${Math.floor(requests * 0.99)}`,
    `portal_http_request_duration_seconds_bucket{route="/api/trpc",le="+Inf"} ${requests}`,
    `portal_http_request_duration_seconds_count{route="/api/trpc"} ${requests}`,
    `portal_readiness_checks_total{result="ready"} 10`,
    `portal_readiness_checks_total{result="not_ready"} 0`,
    `portal_errors_total{operation="server_start"} 0`,
    `portal_errors_total{operation="readiness_probe"} 0`,
  ].join("\n");
}

function evaluate(overrides = {}) {
  return evaluatePortalAlerts({
    live: { status: 200, body: { status: "ok" } },
    ready: { status: 200, body: { status: "ready" } },
    metricsText: healthyMetrics(),
    ...overrides,
  });
}

describe("parsePrometheusText", () => {
  it("parses labels with single-pass escaped characters and ignores comments", () => {
    const samples = parsePrometheusText([
      "# HELP something ignored",
      'portal_errors_total{operation="server_runtime"} 2',
      'example_total{path="a\\\\b\\"c\\nd\\\\n"} 3 1700000000000',
    ].join("\n"));
    assert.equal(samples.length, 2);
    assert.deepEqual(samples[0], { name: "portal_errors_total", labels: { operation: "server_runtime" }, value: 2 });
    assert.equal(samples[1].labels.path, 'a\\b"c\nd\\n');
    assert.equal(samples[1].value, 3);
  });
});

describe("evaluatePortalAlerts", () => {
  it("passes a healthy snapshot and extracts the release", () => {
    const result = evaluate();
    assert.equal(result.ok, true);
    assert.deepEqual(result.alerts, []);
    assert.equal(result.info.release, "v1.2.3");
    assert.equal(result.info.p95Seconds, 0.25);
  });

  it("alerts when liveness or readiness fail", () => {
    const result = evaluate({
      live: { status: 0, body: null },
      ready: { status: 503, body: { status: "not_ready" } },
    });
    const codes = result.alerts.map(alert => alert.code);
    assert.ok(codes.includes("liveness_failed"));
    assert.ok(codes.includes("readiness_failed"));
    assert.equal(result.ok, false);
  });

  it("alerts when metrics cannot be read or lack expected portal metrics", () => {
    assert.deepEqual(evaluate({ metricsError: true }).alerts.map(alert => alert.code), ["metrics_unavailable"]);
    assert.deepEqual(evaluate({ metricsText: "" }).alerts.map(alert => alert.code), ["metrics_unavailable"]);
    assert.deepEqual(evaluate({ metricsText: "<html><body>ok</body></html>" }).alerts.map(alert => alert.code), ["metrics_unavailable"]);
  });

  it("alerts when the 5xx ratio exceeds the threshold with enough traffic", () => {
    const result = evaluate({ metricsText: healthyMetrics({ requests: 100, serverErrors: 3 }) });
    assert.ok(result.alerts.some(alert => alert.code === "http_error_ratio"));
  });

  it("does not alert on a tiny sample of failures", () => {
    const result = evaluate({ metricsText: healthyMetrics({ requests: 5, serverErrors: 1 }) });
    assert.equal(result.alerts.some(alert => alert.code === "http_error_ratio"), false);
  });

  it("alerts when p95 latency exceeds the threshold", () => {
    const result = evaluate({ metricsText: healthyMetrics({ p95Bucket: "2.5" }) });
    assert.ok(result.alerts.some(alert => alert.code === "latency_p95"));
  });

  it("alerts on operational errors and any not_ready history", () => {
    const metrics = [
      healthyMetrics(),
      'portal_errors_total{operation="server_start"} 1',
      'portal_errors_total{operation="readiness_probe"} 2',
      'portal_readiness_checks_total{result="not_ready"} 1',
    ].join("\n");
    const result = evaluate({ metricsText: metrics });
    const codes = result.alerts.map(alert => alert.code);
    assert.ok(codes.includes("operational_errors"));
    assert.ok(codes.includes("readiness_history"));
    const messages = result.alerts.map(alert => alert.message).join(" ");
    assert.ok(messages.includes("server_start"));
    assert.ok(messages.includes("readiness_probe"));
    assert.ok(messages.includes("lifetime"));
  });

  it("keeps the documented default thresholds", () => {
    assert.equal(DEFAULT_THRESHOLDS.errorRatio, 0.02);
    assert.equal(DEFAULT_THRESHOLDS.p95LatencySeconds, 1);
  });
});

describe("alert webhook", () => {
  it("accepts only https webhook URLs without credentials", () => {
    assert.equal(resolveWebhookUrl("https://hooks.example.test/alert"), "https://hooks.example.test/alert");
    assert.equal(resolveWebhookUrl(""), null);
    assert.throws(() => resolveWebhookUrl("http://hooks.example.test/alert"));
    assert.throws(() => resolveWebhookUrl("https://user:pass@hooks.example.test/alert"));
    assert.throws(() => resolveWebhookUrl("https://127.0.0.1/alert"));
    assert.throws(() => resolveWebhookUrl("https://169.254.169.254/alert"));
  });

  it("posts a Slack-compatible text payload and reports delivery", async () => {
    let received = null;
    const result = await postAlertWebhook("https://hooks.example.test/alert", {
      ok: false,
      alerts: [{ code: "readiness_failed", severity: "critical", message: "not ready" }],
      info: { requests: { total: 0, serverErrors: 0 } },
    }, {
      fetchImpl: async (url, init) => {
        received = { url, body: JSON.parse(init.body), headers: init.headers };
        return { ok: true, status: 200 };
      },
    });
    assert.deepEqual(result, { delivered: true, status: 200 });
    assert.equal(received.url, "https://hooks.example.test/alert");
    assert.ok(received.body.text.includes("readiness_failed"));
    assert.equal(received.body.source, "ovanite-portal-alert-check");
    assert.equal(received.headers["content-type"], "application/json");
  });

  it("swallows delivery failures without throwing", async () => {
    const result = await postAlertWebhook("https://hooks.example.test/alert", { ok: false, alerts: [], info: {} }, {
      fetchImpl: async () => { throw new TypeError("network down"); },
    });
    assert.equal(result.delivered, false);
    assert.equal(result.error, "TypeError");
  });
});

function runCli(args, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("close", code => resolve({ code, stdout, stderr }));
  });
}

describe("check-portal-alerts CLI", () => {
  async function withServer(metricsBody, handler, contentType = "text/plain") {
    const server = createServer((req, res) => {
      if (req.url === "/api/health/live") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
      } else if (req.url === "/api/health/ready") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ready" }));
      } else if (req.url === "/api/metrics") {
        if (req.headers.authorization !== `Bearer ${TOKEN}`) {
          res.writeHead(401);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": contentType });
        res.end(metricsBody);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      await handler(`http://127.0.0.1:${port}`);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }

  it("exits 0 for a healthy local portal without printing the token", async () => {
    await withServer(healthyMetrics(), async baseUrl => {
      const result = await runCli(
        ["--base-url", baseUrl, "--allow-insecure-local"],
        { PORTAL_METRICS_TOKEN: TOKEN, ALERT_WEBHOOK_URL: "" },
      );
      assert.equal(result.code, 0, result.stderr);
      assert.ok(result.stdout.includes("OK"));
      assert.equal(`${result.stdout}${result.stderr}`.includes(TOKEN), false);
    });
  });

  it("alerts with metrics_unavailable when /api/metrics returns HTML 200", async () => {
    await withServer("<html><body>login</body></html>", async baseUrl => {
      const result = await runCli(
        ["--base-url", baseUrl, "--allow-insecure-local", "--json"],
        { PORTAL_METRICS_TOKEN: TOKEN, ALERT_WEBHOOK_URL: "" },
      );
      assert.equal(result.code, 2, result.stderr);
      const parsed = JSON.parse(result.stdout);
      assert.ok(parsed.alerts.some(alert => alert.code === "metrics_unavailable"));
    }, "text/html");
  });

  it("exits 2 when an alert fires", async () => {
    await withServer(healthyMetrics({ requests: 100, serverErrors: 25 }), async baseUrl => {
      const result = await runCli(
        ["--base-url", baseUrl, "--allow-insecure-local", "--json"],
        { PORTAL_METRICS_TOKEN: TOKEN, ALERT_WEBHOOK_URL: "" },
      );
      assert.equal(result.code, 2, result.stderr);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.ok(parsed.alerts.some(alert => alert.code === "http_error_ratio"));
    });
  });

  it("validates ALERT_WEBHOOK_URL before probing and rejects missing CLI flag values", async () => {
    let probed = false;
    const server = createServer((_req, res) => {
      probed = true;
      res.writeHead(200);
      res.end();
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      const badWebhook = await runCli(
        ["--base-url", `http://127.0.0.1:${port}`, "--allow-insecure-local"],
        { PORTAL_METRICS_TOKEN: TOKEN, ALERT_WEBHOOK_URL: "http://hooks.example.test/bad" },
      );
      assert.equal(badWebhook.code, 1);
      assert.equal(probed, false, "should fail webhook validation before probing");
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

    const missingBase = await runCli(["--base-url"], { PORTAL_METRICS_TOKEN: TOKEN });
    assert.equal(missingBase.code, 1);
    assert.match(missingBase.stderr, /--base-url/);
  });

  it("exits 1 when configuration is missing or insecure", async () => {
    const missing = await runCli([], { PORTAL_BASE_URL: "", PORTAL_METRICS_TOKEN: "" });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /PORTAL_BASE_URL/);

    const insecure = await runCli(["--base-url", "http://example.test"], { PORTAL_METRICS_TOKEN: TOKEN });
    assert.equal(insecure.code, 1);
    assert.match(insecure.stderr, /https/);

    const privateHttps = await runCli(["--base-url", "https://127.0.0.1"], { PORTAL_METRICS_TOKEN: TOKEN });
    assert.equal(privateHttps.code, 1);
  });
});
