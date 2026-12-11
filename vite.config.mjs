import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  base: "./",
  esbuild: { jsx: "automatic" },
  build: { outDir: "../dist/web", emptyOutDir: true },
});
