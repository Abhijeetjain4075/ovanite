import { jsxLocPlugin } from "@builder.io/vite-plugin-jsx-loc";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import { publicPlatformScript } from "./server/_core/publicConfig";

// Static development and static publishing use the same public-value whitelist
// as Express. Runtime-only secrets never enter the browser bundle. Express keeps
// serving this path dynamically when the application server is selected.
function vitePluginPublicPlatformConfig(): Plugin {
  return {
    name: "manus-public-platform-config",
    configureServer(server) {
      server.middlewares.use("/api/platform/config.js", (_req, res) => {
        res.setHeader("Content-Type", "application/javascript");
        res.setHeader("Cache-Control", "no-store");
        res.end(publicPlatformScript());
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "api/platform/config.js", source: publicPlatformScript() });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    vitePluginPublicPlatformConfig(),
    react(),
    tailwindcss(),
    ...(mode === "development" ? [jsxLocPlugin()] : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  envDir: path.resolve(import.meta.dirname),
  root: path.resolve(import.meta.dirname, "client"),
  publicDir: path.resolve(import.meta.dirname, "client", "public"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    host: process.env.VITE_DEV_HOST?.trim() || "127.0.0.1",
    allowedHosts: [
      "localhost",
      "127.0.0.1",
      ...(process.env.VITE_DEV_ALLOWED_HOST?.trim()
        ? [process.env.VITE_DEV_ALLOWED_HOST.trim()]
        : []),
    ],
    fs: {
      strict: true,
      deny: ["**/.*", "**/.*/**", "*.{crt,pem}", "**/.git/**", ".env", ".env.*"],
    },
  },
}));
