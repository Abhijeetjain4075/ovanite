import express, { type Express } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { createServer as createViteServer } from "vite";
import viteConfig from "../../vite.config";
import { resolveStaticAssetDirectory } from "./staticPaths";

export async function setupVite(app: Express, server: Server) {
  const resolvedConfig = typeof viteConfig === "function"
    ? viteConfig({ command: "serve", mode: "development" })
    : viteConfig;
  const serverOptions = {
    ...resolvedConfig.server,
    middlewareMode: true,
    hmr: { server },
  };

  const vite = await createViteServer({
    ...resolvedConfig,
    configFile: false,
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        import.meta.dirname,
        "../..",
        "client",
        "index.html"
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

export function serveStatic(app: Express) {
  const distPath = resolveStaticAssetDirectory(import.meta.dirname, process.env.NODE_ENV);
  const indexPath = path.join(distPath, "index.html");
  if (!fs.existsSync(indexPath)) {
    // Fail during startup instead of serving a healthy-looking process with 404/500 pages.
    throw new Error(
      `Portal static entrypoint is missing at ${indexPath}; build the client before starting the production server.`
    );
  }

  app.use(express.static(distPath));

  // fall through to index.html if the file doesn't exist
  app.use("*", (_req, res) => {
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}
