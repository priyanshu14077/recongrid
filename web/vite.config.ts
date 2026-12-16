import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Localhost only: the dev server binds to 127.0.0.1 and forwards /api to the
// gateway, so the browser talks to one origin and no CORS is needed.
const gateway = process.env.GATEWAY_URL ?? "http://127.0.0.1:8080";
const proxy = { "/api": gateway, "/healthz": gateway };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy },
  preview: { host: "127.0.0.1", port: 4173, proxy },
});
