import { defineConfig } from 'vite';

// `host: true` exposes the dev server on the local network so the iPad can open it
// via http://<LAN-IP>:5173 (the URL is printed as "Network:" when the server starts).
export default defineConfig({
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
});
