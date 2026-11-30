import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";
import compiler from "./scripts/vue-compiler.mjs";

// Keep unit tests independent of the Electron build/start plugins.
export default defineConfig({
  plugins: [vue({ compiler })],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["{src,main,shared}/**/*.spec.ts"],
  },
});
