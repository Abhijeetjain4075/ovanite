import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_PUBLIC_ORIGIN = "https://ovanite.vercel.app";
const ORIGIN_TOKEN = "__PUBLIC_ORIGIN__";
const PUBLIC_FILES = ["robots.txt", "sitemap.xml", "llms.txt"];

/**
 * Resolve the canonical public origin used in the generated robots and sitemap files.
 * Only an HTTPS origin is accepted: path segments, credentials, query strings, and
 * fragments are rejected so that generated URLs cannot silently point at the wrong host.
 */
export function resolvePublicOrigin(value) {
  const configured = value === undefined ? DEFAULT_PUBLIC_ORIGIN : value.trim();

  if (!configured) {
    throw new Error("PUBLIC_ORIGIN is empty; provide an HTTPS origin.");
  }

  let parsed;
  try {
    parsed = new URL(configured);
  } catch {
    throw new Error("PUBLIC_ORIGIN must be a valid absolute HTTPS origin.");
  }

  const normalizedInput = configured.endsWith("/") ? configured.slice(0, -1) : configured;
  if (
    parsed.protocol !== "https:" ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash ||
    parsed.origin !== normalizedInput
  ) {
    throw new Error(
      "PUBLIC_ORIGIN must be an HTTPS origin only (for example, https://ovanite.vercel.app), without a path, credentials, query, or fragment.",
    );
  }

  return parsed.origin;
}

/** Replace every deployment token and fail rather than publishing a broken URL. */
export function replacePublicOrigin(content, origin) {
  const replaced = content.replaceAll(ORIGIN_TOKEN, origin);
  if (replaced.includes(ORIGIN_TOKEN)) {
    throw new Error("An unresolved public-origin token remains in a generated asset.");
  }
  return replaced;
}

/** Fail the build if the generated files are not safe to publish as canonical metadata. */
export function validatePublicAssets(robots, sitemap, origin, llms) {
  if (
    robots.includes(ORIGIN_TOKEN) ||
    sitemap.includes(ORIGIN_TOKEN) ||
    (llms !== undefined && llms.includes(ORIGIN_TOKEN))
  ) {
    throw new Error("Generated public metadata contains an unresolved origin token.");
  }

  const sitemapDirective = robots.match(/^Sitemap:\s*(\S+)\s*$/m)?.[1];
  if (sitemapDirective !== `${origin}/sitemap.xml`) {
    throw new Error("robots.txt must point to the generated sitemap on the canonical public origin.");
  }

  if (!sitemap.includes("<urlset") || !sitemap.includes("</urlset>")) {
    throw new Error("sitemap.xml is missing a complete urlset.");
  }

  const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].trim());
  if (locations.length === 0) {
    throw new Error("sitemap.xml must contain at least one <loc> URL.");
  }

  for (const location of locations) {
    let parsed;
    try {
      parsed = new URL(location);
    } catch {
      throw new Error(`sitemap.xml contains an invalid URL: ${location}`);
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.origin !== origin ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error(`sitemap.xml contains a non-canonical URL: ${location}`);
    }
  }

  if (llms !== undefined) {
    const llmsUrls = [...llms.matchAll(/https?:\/\/[^\s)>\]]+/g)].map((match) => match[0]);
    for (const rawUrl of llmsUrls) {
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw new Error(`llms.txt contains an invalid URL: ${rawUrl}`);
      }
      if (
        parsed.protocol !== "https:" ||
        parsed.origin !== origin ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash
      ) {
        throw new Error(`llms.txt contains a non-canonical URL: ${rawUrl}`);
      }
    }
  }
}

async function readOptionalIntakeOrigin(distDir) {
  try {
    const raw = await readFile(path.join(distDir, "env.json"), "utf8");
    const parsed = JSON.parse(raw);
    const value = typeof parsed?.intake_api_origin === "string" ? parsed.intake_api_origin.trim() : "";
    if (!value || value.toLowerCase() === "undefined") return null;
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function updateDistIndexHtml(distDir, origin) {
  const indexPath = path.join(distDir, "index.html");
  let html;
  try {
    html = await readFile(indexPath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return;
    throw error;
  }

  let updated = html;
  if (origin !== DEFAULT_PUBLIC_ORIGIN) {
    updated = updated.replaceAll(DEFAULT_PUBLIC_ORIGIN, origin);
  }

  const intakeOrigin = await readOptionalIntakeOrigin(distDir);
  if (intakeOrigin) {
    const escaped = intakeOrigin.replaceAll('"', "&quot;");
    const preconnectTag = `    <link rel="preconnect" href="${escaped}" crossorigin />`;
    if (!updated.includes(`href="${escaped}"`) && updated.includes("</head>")) {
      updated = updated.replace("</head>", `${preconnectTag}\n  </head>`);
    }
  }

  const canonicalMatch = updated.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
  if (canonicalMatch && canonicalMatch[1] !== `${origin}/`) {
    throw new Error(`dist/index.html canonical URL (${canonicalMatch[1]}) does not match ${origin}/.`);
  }

  if (updated !== html) {
    await writeFile(indexPath, updated, "utf8");
  }
}

/**
 * Materialize generated assets after Vite has copied public/ into dist/.
 * PUBLIC_ORIGIN is a non-secret build setting; it defaults to the current production site.
 */
export async function preparePublicAssets({
  distDir = path.resolve(FRONTEND_DIR, "dist"),
  publicOrigin = process.env.PUBLIC_ORIGIN,
} = {}) {
  const origin = resolvePublicOrigin(publicOrigin);
  const contents = await Promise.all(
    PUBLIC_FILES.map((file) => readFile(path.join(distDir, file), "utf8")),
  );
  const generated = contents.map((content) => replacePublicOrigin(content, origin));
  validatePublicAssets(generated[0], generated[1], origin, generated[2]);
  await Promise.all(
    PUBLIC_FILES.map((file, index) => writeFile(path.join(distDir, file), generated[index], "utf8")),
  );
  await updateDistIndexHtml(distDir, origin);

  console.log(`Prepared robots.txt, sitemap.xml, and llms.txt for ${origin}`);
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  preparePublicAssets().catch((error) => {
    console.error(`Public metadata generation failed: ${error.message}`);
    process.exitCode = 1;
  });
}
