#!/usr/bin/env node
/**
 * Prints the current admin sign-in code.
 *
 * Run this locally on the owner's machine. It reads the operator token from
 * the same secret store the Worker uses (or from INTAKE_ADMIN_TOKEN /
 * ADMIN_TOTP_SECRET) and derives the same RFC 6238 code the Worker expects.
 * The token is never sent to the service; only the short-lived 6-digit code is
 * typed into the admin page.
 *
 * Usage:
 *   node services/intake/scripts/admin-code.mjs \
 *     --token-file ~/.config/ovanite/intake-admin-token
 *
 * With a dedicated authenticator secret file (recommended):
 *   node services/intake/scripts/admin-code.mjs \
 *     --totp-secret-file ~/.config/ovanite/intake-totp-secret
 */
import { readFile } from "node:fs/promises";

import { resolveTotpSecret, stepFor, totp } from "../src/totp.js";

function argument(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Option ${name} requires a value.`);
  }
  return value;
}

const argv = process.argv.slice(2);
const tokenFile = argument(argv, "--token-file");
const totpSecretFile = argument(argv, "--totp-secret-file");
const token = tokenFile
  ? (await readFile(tokenFile, "utf8")).trim()
  : (process.env.INTAKE_ADMIN_TOKEN ?? "").trim();
const totpSecret = totpSecretFile
  ? (await readFile(totpSecretFile, "utf8")).trim()
  : process.env.ADMIN_TOTP_SECRET;

try {
  const secret = await resolveTotpSecret({
    totpSecret,
    token,
    allowTokenDerived: process.env.ALLOW_TOKEN_DERIVED_TOTP === "1",
  });
  const now = Date.now();
  const code = await totp(secret, now);
  const step = 30;
  const remaining = step - (Math.floor(now / 1000) % step);
  console.log(code);
  console.log(`valid for ${remaining} more second(s)`);
  console.error(
    `step ${stepFor(now, step)} — enter only the code in the admin page; never share the token or secret.`,
  );
  if (argv.includes("--watch")) {
    let lastStep = stepFor(now, step);
    setInterval(() => {
      void (async () => {
        const current = Date.now();
        const currentStep = stepFor(current, step);
        if (currentStep === lastStep) return;
        lastStep = currentStep;
        const next = await totp(secret, current);
        console.log(next);
      })().catch((error) => {
        console.error(
          error instanceof Error ? error.message : "Could not derive next code.",
        );
      });
    }, 1000).unref();
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Could not derive a code.",
  );
  process.exitCode = 1;
}
