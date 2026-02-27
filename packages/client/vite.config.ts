import { defineConfig } from "vite";

export default defineConfig({
  root: ".",
  publicDir: "public",
  server: {
    port: 3002,
    host: "0.0.0.0",
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        avatar: "public/avatar.html",
        terminal: "public/terminal.html",
        overlay: "public/overlay.html",
      },
    },
  },
});
