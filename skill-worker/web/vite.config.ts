import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      "/admin": "http://127.0.0.1:8792",
      "/v1": "http://127.0.0.1:8792",
      "/health": "http://127.0.0.1:8792",
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
