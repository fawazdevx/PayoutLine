import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Forge serves Custom UI from a relative path, so assets must be relative.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 900 },
  server: { fs: { allow: ["../.."] }, proxy: { "/api": "http://localhost:4317" } },
});
