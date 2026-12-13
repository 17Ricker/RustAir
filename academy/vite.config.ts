import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5187,
    watch: {
      usePolling: true,
      interval: 500,
    },
    fs: {
      allow: [".."],
    },
  },
});
