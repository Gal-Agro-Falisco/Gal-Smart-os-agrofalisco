// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { readFileSync } from "fs";
import { gestisciCgn, type CgnEnv } from "./server/cgnProxy";

// Versione mostrata a piè di pagina, così l'utente sa quale versione del codice è in esecuzione
const { version } = JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf8")) as { version: string };

// In locale /api/cgn/* è servito dal dev server con le variabili del file .env
// (in produzione lo stesso codice gira come Cloudflare Pages Function).
function ponteCgnLocale(env: CgnEnv): Plugin {
  return {
    name: "ponte-cgn-locale",
    configureServer(server) {
      server.middlewares.use("/api/cgn", async (req, res) => {
        try {
          const headers = new Headers();
          if (req.headers.authorization) headers.set("authorization", req.headers.authorization);
          const r = await gestisciCgn(new Request(`http://localhost${req.originalUrl ?? req.url}`, { method: req.method, headers }), env);
          res.statusCode = r.status;
          r.headers.forEach((v, k) => res.setHeader(k, v));
          res.end(Buffer.from(await r.arrayBuffer()));
        } catch {
          res.statusCode = 502;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ errore: "CGN non raggiungibile" }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ponteCgnLocale(loadEnv(mode, __dirname, "") as CgnEnv)],
  define: {
    __VERSIONE_APP__: JSON.stringify(version),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    // Librerie grandi in file separati: il browser le scarica una volta e le tiene in cache
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          supabase: ["@supabase/supabase-js"],
          grafici: ["recharts"],
          pdf: ["jspdf", "jspdf-autotable"],
          excel: ["xlsx", "jszip"],
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
  },
}));
