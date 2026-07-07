import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";
import path from "node:path";
// Use 127.0.0.1 (not localhost) to avoid IPv6/IPv4 resolution issues — Node
// resolves "localhost" to ::1 first, which may not be where the API listens.
const API_URL = process.env.VITE_API_URL ?? "http://127.0.0.1:9554";
export default defineConfig({
    plugins: [
        TanStackRouterVite({ target: "react", autoCodeSplitting: true }),
        react(),
    ],
    resolve: {
        alias: { "@": path.resolve(__dirname, "./src") },
    },
    server: {
        port: 9556,
        strictPort: true,
        // Proxy API + better-auth requests to avoid CORS entirely in dev. The web
        // client uses relative URLs (VITE_API_URL="") so the browser hits the same
        // origin and Vite forwards to the API.
        proxy: {
            "/v1": { target: API_URL, changeOrigin: true },
            "/internal": { target: API_URL, changeOrigin: true },
            "/api": { target: API_URL, changeOrigin: true, ws: true },
        },
    },
});
