import { fileURLToPath, URL } from "url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import environment from "vite-plugin-environment";
import { configureBackendCanisterId } from "./scripts/backend-canister-env.mjs";
import { configurePublicFormsActivation } from "./scripts/public-forms-env.mjs";

// Keep the generated Caffeine actor hook and public env.json on one backend ID.
configureBackendCanisterId(process.env);
configurePublicFormsActivation(process.env);

const ii_url =
  process.env.DFX_NETWORK === "local"
    ? `http://uqzsh-gqaaa-aaaaq-qaada-cai.localhost:8081/authorize`
    : `https://id.ai/authorize`;

process.env.II_URL = process.env.II_URL || ii_url;
if (!process.env.VITE_PUBLIC_ORIGIN && process.env.PUBLIC_ORIGIN) {
  process.env.VITE_PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN;
}

export default defineConfig({
  logLevel: "error",
  build: {
    emptyOutDir: true,
    sourcemap: false,
    // Production bundles are minified. Source maps stay disabled so deploy
    // artefacts do not disclose original source.
    minify: "esbuild",
  },
  css: {
    postcss: "./postcss.config.js",
  },
  optimizeDeps: {
    esbuildOptions: {
      define: {
        global: "globalThis",
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4943",
        changeOrigin: true,
      },
    },
  },
  plugins: [
    environment("all", { prefix: "CANISTER_" }),
    environment("all", { prefix: "DFX_" }),
    environment(["II_URL"]),
    react(),
  ],
  resolve: {
    alias: [
      {
        find: "declarations",
        replacement: fileURLToPath(new URL("../declarations", import.meta.url)),
      },
      {
        find: "@",
        replacement: fileURLToPath(new URL("./src", import.meta.url)),
      },
    ],
    dedupe: ["@icp-sdk/core"]
  },
});
