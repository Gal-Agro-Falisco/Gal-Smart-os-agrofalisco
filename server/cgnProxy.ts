// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Ponte verso Fatturazione CGN — SOLO LETTURA delle fatture ricevute (ciclo passivo).
// Gira sul server (Cloudflare Pages Function in produzione, dev server Vite in locale).
// Le credenziali si inseriscono nel programma (Impostazioni → Fatturazione CGN); le variabili
// d'ambiente CGN_* restano solo come ripiego facoltativo.
// Il ciclo attivo (emissione), i webhook e gli acquisti sono bloccati: qui passano solo
// le chiamate GET elencate in PERCORSI_CONSENTITI.

export interface CgnEnv {
  CGN_BASE_URL?: string;
  CGN_SUBSCRIPTION_KEY?: string;
  CGN_CLIENT_ID?: string;
  CGN_CLIENT_SECRET?: string;
  CGN_TOKEN_URL?: string;
  CGN_SCOPE?: string;
  /** Ripiego se le credenziali dell'azienda non sono salvate in Impostazioni */
  CGN_API_KEY?: string;
  CGN_CODICE_FISCALE?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
}

const PERCORSI_CONSENTITI = new Set([
  "CicloPassivo/ListaLottiAsync",
  "CicloPassivo/DettaglioAsync",
  "CicloPassivo/ScaricaAsync",
  "Azienda/VerificaCredenzialiAccesso",
  "Azienda/Dettaglio",
]);

const BASE_PREDEFINITA = "https://api-uat.cgn.it/fatturazione/v1";
const TOKEN_PREDEFINITO = "https://login.microsoftonline.com/52b05f4e-ca61-4e07-860c-6ad265cf2514/oauth2/v2.0/token";
const SCOPE_PREDEFINITO = "api://f801e992-1f50-4670-95d9-7c629d4a04f2/.default";

let tokenInCache: { valore: string; scade: number; client: string } | null = null;

interface Credenziali {
  apiKey: string; cf: string; subscriptionKey: string; clientId: string; clientSecret: string; baseUrl: string;
}

const pulisci = (v: string | undefined) => (v ?? "").replace(/\s+/g, "").replace(/\/+$/, "");

function risposta(stato: number, messaggio: string): Response {
  return new Response(JSON.stringify({ errore: messaggio }), {
    status: stato,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function tokenCgn(env: CgnEnv, c: Credenziali): Promise<string> {
  if (tokenInCache && tokenInCache.client === c.clientId && tokenInCache.scade > Date.now() + 60_000) return tokenInCache.valore;
  const corpo = new URLSearchParams({
    client_id: c.clientId,
    client_secret: c.clientSecret,
    scope: pulisci(env.CGN_SCOPE) || SCOPE_PREDEFINITO,
    grant_type: "client_credentials",
  });
  const r = await fetch(pulisci(env.CGN_TOKEN_URL) || TOKEN_PREDEFINITO, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: corpo,
  });
  if (!r.ok) throw new Error(`token ${r.status}`);
  const j = (await r.json()) as { access_token?: string; expires_in?: number };
  if (!j.access_token) throw new Error("token assente");
  tokenInCache = { valore: j.access_token, scade: Date.now() + (j.expires_in ?? 3600) * 1000, client: c.clientId };
  return j.access_token;
}

/** Controlla che chi chiama sia un admin o un operatore attivo del GAL e legge le credenziali dell'azienda. */
async function credenzialiUtente(env: CgnEnv, jwt: string): Promise<Credenziali | Response> {
  const sbUrl = pulisci(env.SUPABASE_URL || env.VITE_SUPABASE_URL);
  const sbKey = (env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || "").trim();
  if (!sbUrl || !sbKey) return risposta(500, "Configurazione Supabase mancante sul server");
  const h = { apikey: sbKey, authorization: `Bearer ${jwt}`, "content-type": "application/json" };

  const ruolo = await fetch(`${sbUrl}/rest/v1/rpc/gal_is_operatore`, { method: "POST", headers: h, body: "{}" });
  if (ruolo.status === 401 || ruolo.status === 403) return risposta(401, "Sessione scaduta: esci e rientra");
  if (!ruolo.ok) return risposta(502, "Verifica dell'utente non riuscita");
  if ((await ruolo.json()) !== true) return risposta(403, "Solo amministratori e operatori possono leggere le fatture CGN");

  type Riga = { api_key: string | null; codice_fiscale: string | null; subscription_key: string | null; client_id: string | null; client_secret: string | null; base_url: string | null };
  let r: Partial<Riga> = {};
  const imp = await fetch(`${sbUrl}/rest/v1/gal_integrazione_cgn?select=api_key,codice_fiscale,subscription_key,client_id,client_secret,base_url&limit=1`, { headers: h });
  if (imp.ok) r = ((await imp.json()) as Riga[])[0] ?? {};
  const v = (db: string | null | undefined, e: string | undefined) => (db ?? "").trim() || (e ?? "").trim();
  const c: Credenziali = {
    apiKey: v(r.api_key, env.CGN_API_KEY),
    cf: v(r.codice_fiscale, env.CGN_CODICE_FISCALE).toUpperCase(),
    subscriptionKey: v(r.subscription_key, env.CGN_SUBSCRIPTION_KEY),
    clientId: v(r.client_id, env.CGN_CLIENT_ID),
    clientSecret: v(r.client_secret, env.CGN_CLIENT_SECRET),
    baseUrl: pulisci(v(r.base_url, env.CGN_BASE_URL)) || BASE_PREDEFINITA,
  };
  if (!c.apiKey || !c.cf) return risposta(400, "Inserisci ApiKey e codice fiscale dell'azienda in Impostazioni → Fatturazione CGN");
  if (!c.subscriptionKey) return risposta(400, "Manca la Subscription-Key: CGN la richiede per ogni chiamata. Inseriscila in Impostazioni → Fatturazione CGN");
  return c;
}

/** Gestisce una richiesta /api/cgn/<percorso>?<parametri>. */
export async function gestisciCgn(request: Request, env: CgnEnv): Promise<Response> {
  if (request.method !== "GET") return risposta(405, "Operazione non consentita: il collegamento CGN è in sola lettura");
  const url = new URL(request.url);
  const percorso = url.pathname.replace(/^\/api\/cgn\/?/, "").replace(/\/+$/, "");
  if (!PERCORSI_CONSENTITI.has(percorso)) return risposta(403, "Operazione non consentita: solo lettura delle fatture ricevute");

  const jwt = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt) return risposta(401, "Accesso richiesto");

  const cred = await credenzialiUtente(env, jwt);
  if (cred instanceof Response) return cred;

  const intestazioni: Record<string, string> = {
    "Ocp-Apim-Subscription-Key": cred.subscriptionKey,
    "Azienda-Authorization": btoa(`${cred.apiKey}:${cred.cf}`),
    accept: "application/json, application/xml, */*",
  };
  // Il token si chiede solo se CGN ha fornito client id e client secret
  if (cred.clientId && cred.clientSecret) {
    try {
      intestazioni.Authorization = `Bearer ${await tokenCgn(env, cred)}`;
    } catch {
      return risposta(502, "Autenticazione presso CGN non riuscita: controlla client id e client secret");
    }
  }

  const r = await fetch(`${cred.baseUrl}/${percorso}${url.search}`, { method: "GET", headers: intestazioni });
  if (r.status === 401 || r.status === 403) {
    tokenInCache = null;
    let dettaglio = "";
    try { dettaglio = ((await r.json()) as { message?: string }).message ?? ""; } catch { /* corpo non JSON */ }
    const msg = /subscription key/i.test(dettaglio)
      ? "CGN ha rifiutato la Subscription-Key: controlla di averla copiata bene"
      : !cred.clientId || !cred.clientSecret
        ? "CGN ha rifiutato l'accesso: probabilmente servono anche client id e client secret del portale CGN"
        : "CGN ha rifiutato l'accesso: controlla le credenziali in Impostazioni → Fatturazione CGN";
    return risposta(r.status, msg);
  }
  if (r.status === 400 && percorso === "Azienda/VerificaCredenzialiAccesso") {
    return risposta(400, "CGN non riconosce ApiKey e codice fiscale dell'azienda");
  }
  return new Response(r.body, {
    status: r.status,
    headers: {
      "content-type": r.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "no-store",
    },
  });
}
