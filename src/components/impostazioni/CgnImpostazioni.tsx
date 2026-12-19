// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Impostazioni → Fatturazione CGN: tutte le credenziali fornite da CGN (solo amministratore).
// I campi segreti non vengono mai riletti nella pagina: si vede solo se sono già salvati.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CloudDownload, Loader2, Save, ShieldCheck } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { ErroreCgn, verificaCredenzialiCgn } from "../../lib/cgn";

type Segreto = "api_key" | "subscription_key" | "client_secret";
const URL_PROVA = "https://api-uat.cgn.it/fatturazione/v1";

export default function CgnImpostazioni() {
  const [rigaId, setRigaId] = useState<string | null>(null);
  const [salvati, setSalvati] = useState<Record<Segreto, boolean>>({ api_key: false, subscription_key: false, client_secret: false });
  const [segreti, setSegreti] = useState<Record<Segreto, string>>({ api_key: "", subscription_key: "", client_secret: "" });
  const [cf, setCf] = useState("");
  const [clientId, setClientId] = useState("");
  const [ambiente, setAmbiente] = useState<"prova" | "produzione">("prova");
  const [urlProduzione, setUrlProduzione] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [verificando, setVerificando] = useState(false);
  const [nonInstallato, setNonInstallato] = useState(false);

  useEffect(() => {
    supabase.from("gal_integrazione_cgn").select("id, api_key, codice_fiscale, subscription_key, client_id, client_secret, base_url").limit(1).maybeSingle()
      .then(({ data, error }) => {
        if (error) { console.error(error); setNonInstallato(true); return; }
        const r = data as Record<string, string | null> | null;
        setRigaId(r?.id ?? null);
        setSalvati({ api_key: !!r?.api_key, subscription_key: !!r?.subscription_key, client_secret: !!r?.client_secret });
        setCf(r?.codice_fiscale ?? "");
        setClientId(r?.client_id ?? "");
        const url = (r?.base_url ?? "").trim();
        if (url && url !== URL_PROVA) { setAmbiente("produzione"); setUrlProduzione(url); }
      });
  }, []);

  async function salva(e: React.FormEvent) {
    e.preventDefault();
    if (!rigaId) return;
    if (ambiente === "produzione" && !/^https:\/\//.test(urlProduzione.trim())) { toast.error("Indica l'indirizzo di produzione comunicato da CGN (https://…)"); return; }
    const patch: Record<string, string | null> = {
      codice_fiscale: cf.trim().toUpperCase() || null,
      client_id: clientId.trim() || null,
      base_url: ambiente === "produzione" ? urlProduzione.trim() : URL_PROVA,
    };
    (Object.keys(segreti) as Segreto[]).forEach((k) => { if (segreti[k].trim()) patch[k] = segreti[k].trim(); });
    setSalvando(true);
    const { error } = await supabase.from("gal_integrazione_cgn").update(patch).eq("id", rigaId);
    setSalvando(false);
    if (error) { console.error(error); toast.error("Salvataggio non riuscito"); return; }
    setSalvati((p) => ({ api_key: p.api_key || !!segreti.api_key.trim(), subscription_key: p.subscription_key || !!segreti.subscription_key.trim(), client_secret: p.client_secret || !!segreti.client_secret.trim() }));
    setSegreti({ api_key: "", subscription_key: "", client_secret: "" });
    toast.success("Credenziali CGN salvate");
  }

  async function verifica() {
    setVerificando(true);
    try {
      const nome = await verificaCredenzialiCgn();
      toast.success(nome ? `Collegamento riuscito: ${nome}` : "Collegamento con CGN riuscito");
    } catch (err) {
      console.error(err);
      toast.error(err instanceof ErroreCgn ? err.message : "Verifica non riuscita");
    } finally {
      setVerificando(false);
    }
  }

  return (
    <div className="card p-6 space-y-4">
      <h2 className="font-semibold flex items-center gap-2"><CloudDownload size={16} className="text-green-700" /> Fatturazione CGN — fatture ricevute</h2>
      <p className="text-sm text-gray-600">
        Collegamento in <strong>sola lettura</strong>: il programma legge e importa le fatture ricevute nello scadenzario.
        Non emette fatture e non modifica nulla presso CGN.
      </p>
      {nonInstallato ? (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
          Esegui prima l'aggiornamento del database <code>supabase/aggiornamenti/2026-12-fatture-cgn.sql</code>.
        </p>
      ) : (
        <form onSubmit={salva} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <CampoSegreto id="cgn-apikey" label="ApiKey dell'azienda *" salvato={salvati.api_key} valore={segreti.api_key}
              onChange={(v) => setSegreti({ ...segreti, api_key: v })} />
            <div>
              <label className="label" htmlFor="cgn-cf">Codice fiscale dell'azienda *</label>
              <input id="cgn-cf" className="input font-mono uppercase" value={cf} onChange={(e) => setCf(e.target.value)} placeholder="Codice fiscale del GAL" />
            </div>
            <CampoSegreto id="cgn-sub" label="Subscription-Key *" salvato={salvati.subscription_key} valore={segreti.subscription_key}
              onChange={(v) => setSegreti({ ...segreti, subscription_key: v })} />
            <div>
              <label className="label" htmlFor="cgn-amb">Ambiente</label>
              <select id="cgn-amb" className="input" value={ambiente} onChange={(e) => setAmbiente(e.target.value as "prova" | "produzione")}>
                <option value="prova">Prova (UAT) — api-uat.cgn.it</option>
                <option value="produzione">Produzione</option>
              </select>
              {ambiente === "produzione" && (
                <input className="input font-mono mt-2" value={urlProduzione} onChange={(e) => setUrlProduzione(e.target.value)} placeholder="Indirizzo API di produzione comunicato da CGN" aria-label="Indirizzo API di produzione" />
              )}
            </div>
            <div>
              <label className="label" htmlFor="cgn-cid">Client ID (se fornito da CGN)</label>
              <input id="cgn-cid" className="input font-mono" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
            </div>
            <CampoSegreto id="cgn-sec" label="Client secret (se fornito da CGN)" salvato={salvati.client_secret} valore={segreti.client_secret}
              onChange={(v) => setSegreti({ ...segreti, client_secret: v })} />
          </div>
          <p className="text-xs text-gray-500">
            CGN richiede in ogni chiamata la <strong>Subscription-Key</strong> insieme ad ApiKey e codice fiscale. Client ID e client
            secret servono solo se CGN te li ha comunicati. I dati restano nel database del GAL: li leggono solo amministratori e operatori.
          </p>
          <div className="flex gap-2 justify-end">
            <button type="button" className="btn-secondary" onClick={verifica} disabled={verificando}>
              {verificando ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />} Verifica credenziali
            </button>
            <button type="submit" className="btn-primary" disabled={salvando || !rigaId}>
              {salvando ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Salva
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function CampoSegreto({ id, label, salvato, valore, onChange }: {
  id: string; label: string; salvato: boolean; valore: string; onChange: (v: string) => void;
}) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} type="password" autoComplete="off" className="input font-mono" value={valore}
        onChange={(e) => onChange(e.target.value)} placeholder={salvato ? "•••••••• salvata (scrivi per sostituirla)" : "Incolla il valore fornito da CGN"} />
    </div>
  );
}
