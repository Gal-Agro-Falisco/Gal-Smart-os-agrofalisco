// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Strategia di Sviluppo Locale (SSL): piano finanziario approvato e monitoraggio dell'avanzamento
// (programmato → messo a bando → concesso → pagato; per il sottointervento B le spese rendicontate).
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import clsx from "clsx";
import * as XLSX from "xlsx";
import {
  Loader2, FileUp, Download, CheckCircle2, Plus, Pencil, Trash2, Target, AlertTriangle, ChevronDown, ChevronRight,
} from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useAuthStore, canWrite, isAdmin } from "../../stores/auth";
import { useGalStore } from "../../stores/gal";
import { formatCurrency, formatDate, logAudit, messaggioErrore } from "../../lib/utils";
import Modal from "../../components/ui/Modal";
import {
  TIPI_AZIONE, calcolaMonitoraggio, excelStrategia, leggiExcelStrategia, perc, speso,
  type BandoMon, type DomandaMon, type MonitoraggioAzione, type PagamentoMon, type PianoLetto, type RigaPiano,
  type RigaRendMon, type SchemaMon,
} from "../../lib/strategia";
import type { AzioneSsl, TipoAzioneSsl, VersioneSsl } from "../../types";

const STATO_VERSIONE: Record<VersioneSsl["stato"], { label: string; cls: string }> = {
  bozza: { label: "Bozza", cls: "bg-amber-100 text-amber-700" },
  approvata: { label: "Approvata", cls: "bg-green-100 text-green-700" },
  superata: { label: "Superata", cls: "bg-gray-100 text-gray-600" },
};

const RIGA_VUOTA: RigaPiano = {
  ordine: 0, sottointervento: "A", tipo_azione: "ordinaria", codice_azione: "", etichetta: "", codice_intervento: "",
  descrizione: "", costo_totale: 0, spesa_pubblica: 0, quota_feasr: 0, misura_rendicontazione: "", note: "",
};

const GRUPPI: { titolo: string; filtro: (a: AzioneSsl) => boolean }[] = [
  { titolo: "Azioni ordinarie", filtro: (a) => a.sottointervento === "A" && a.tipo_azione === "ordinaria" },
  { titolo: "Azioni specifiche", filtro: (a) => a.sottointervento === "A" && a.tipo_azione === "specifica" },
  { titolo: "Cooperazione", filtro: (a) => a.sottointervento === "A" && a.tipo_azione === "cooperazione" },
  { titolo: "Sottointervento B – Gestione e animazione", filtro: (a) => a.sottointervento === "B" },
];

const somma = <T,>(xs: T[], f: (x: T) => number) => Math.round(xs.reduce((t, x) => t + Number(f(x) || 0), 0) * 100) / 100;
const fmtPerc = (n: number) => `${n.toLocaleString("it-IT", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

function Barra({ valore, totale, colore }: { valore: number; totale: number; colore: string }) {
  const p = Math.min(100, perc(valore, totale));
  return (
    <div className="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
      <div className={clsx("h-full rounded-full", colore)} style={{ width: `${p}%` }} />
    </div>
  );
}

function Cella({ valore, totale, colore }: { valore: number; totale: number; colore: string }) {
  return (
    <td className="px-3 py-2 align-top min-w-[130px]">
      <div className="text-right font-medium tabular-nums">{formatCurrency(valore)}</div>
      <div className="flex items-center gap-2 mt-1">
        <Barra valore={valore} totale={totale} colore={colore} />
        <span className="text-[11px] text-gray-500 w-12 text-right tabular-nums">{fmtPerc(perc(valore, totale))}</span>
      </div>
    </td>
  );
}

export default function StrategiaPage() {
  const user = useAuthStore((s) => s.user);
  const currentGal = useGalStore((s) => s.currentGal);
  const write = canWrite(user);
  const admin = isAdmin(user);

  const [loading, setLoading] = useState(true);
  const [versioni, setVersioni] = useState<VersioneSsl[]>([]);
  const [versioneId, setVersioneId] = useState<string>("");
  const [azioni, setAzioni] = useState<AzioneSsl[]>([]);
  const [bandi, setBandi] = useState<BandoMon[]>([]);
  const [schemi, setSchemi] = useState<SchemaMon[]>([]);
  const [domande, setDomande] = useState<DomandaMon[]>([]);
  const [pagamenti, setPagamenti] = useState<PagamentoMon[]>([]);
  const [righeRend, setRigheRend] = useState<RigaRendMon[]>([]);
  const [misure, setMisure] = useState<string[]>([]);
  const [vista, setVista] = useState<"monitoraggio" | "piano">("monitoraggio");
  const [aperte, setAperte] = useState<Set<string>>(new Set());

  const [showImporta, setShowImporta] = useState(false);
  const [rigaModal, setRigaModal] = useState<{ id: string | null; riga: RigaPiano } | null>(null);
  const [approva, setApprova] = useState<{ data: string; atto: string } | null>(null);
  const [conferma, setConferma] = useState<{ tipo: "riga"; azione: AzioneSsl } | { tipo: "versione" } | null>(null);
  const [saving, setSaving] = useState(false);

  const versione = versioni.find((v) => v.id === versioneId) ?? null;

  async function caricaVersioni(preferita?: string) {
    const { data, error } = await supabase.from("gal_ssl_versioni").select("*").order("created_at", { ascending: false });
    if (error) { toast.error(messaggioErrore(error, "Impossibile caricare la strategia")); return; }
    const vs = (data ?? []) as VersioneSsl[];
    setVersioni(vs);
    const scelta = (preferita && vs.find((v) => v.id === preferita)) || vs.find((v) => v.id === versioneId) || vs.find((v) => v.stato === "approvata") || vs[0];
    setVersioneId(scelta?.id ?? "");
  }

  async function caricaMonitoraggio() {
    const [rb, rs, rd, rp, rr, rper] = await Promise.all([
      supabase.from("gal_bandi").select("id, titolo, numero, stato, dotazione_finanziaria, azione_ssl, tipologia_intervento"),
      supabase.from("gal_schemi_bando").select("id, titolo, stato, dotazione_finanziaria, azione_ssl, tipologia_intervento, bando_id"),
      supabase.from("gal_domande_sostegno").select("id, bando_id, stato, spesa_pubblica_ammissibile, contributo_concesso"),
      supabase.from("gal_pagamenti_bando").select("domanda_id, importo"),
      supabase.from("gal_righe_imputazione").select("misura, sotto_misura, totale_imputato, eleggibile, gal_giustificativi(stato)"),
      supabase.from("gal_periodi_ses").select("misura, sotto_misura"),
    ]);
    const err = [rb, rs, rd, rp, rr, rper].find((r) => r.error)?.error;
    if (err) { toast.error(messaggioErrore(err, "Impossibile caricare i dati del monitoraggio")); return; }
    setBandi((rb.data ?? []) as BandoMon[]);
    setSchemi((rs.data ?? []) as SchemaMon[]);
    setDomande((rd.data ?? []) as DomandaMon[]);
    setPagamenti((rp.data ?? []) as PagamentoMon[]);
    type RigaConGiust = RigaRendMon & { gal_giustificativi: { stato: string } | { stato: string }[] | null };
    setRigheRend(((rr.data ?? []) as RigaConGiust[]).filter((r) => {
      const g = Array.isArray(r.gal_giustificativi) ? r.gal_giustificativi[0] : r.gal_giustificativi;
      return g?.stato !== "annullata";
    }));
    const codici = new Set<string>();
    for (const p of (rper.data ?? []) as { misura: string | null; sotto_misura: string | null }[]) {
      if (p.misura) { codici.add(p.misura); if (p.sotto_misura) codici.add(`${p.misura}.${p.sotto_misura}`); }
    }
    setMisure([...codici].sort());
  }

  async function caricaAzioni(id: string) {
    if (!id) { setAzioni([]); return; }
    const { data, error } = await supabase.from("gal_ssl_azioni").select("*").eq("versione_id", id).order("ordine");
    if (error) { toast.error(messaggioErrore(error, "Impossibile caricare il piano finanziario")); return; }
    setAzioni((data ?? []) as AzioneSsl[]);
  }

  useEffect(() => {
    (async () => {
      setLoading(true);
      await Promise.all([caricaVersioni(), caricaMonitoraggio()]);
      setLoading(false);
    })();
  }, [currentGal?.id]);

  useEffect(() => { caricaAzioni(versioneId); }, [versioneId]);

  const mon = useMemo(() => calcolaMonitoraggio(azioni, bandi, schemi, domande, pagamenti, righeRend), [azioni, bandi, schemi, domande, pagamenti, righeRend]);
  const monA = mon.righe.filter((m) => m.azione.sottointervento === "A");
  const monB = mon.righe.filter((m) => m.azione.sottointervento === "B");

  const tot = {
    programmato: somma(mon.righe, (m) => m.programmato),
    programmatoA: somma(monA, (m) => m.programmato),
    programmatoB: somma(monB, (m) => m.programmato),
    messoABando: somma(monA, (m) => m.messoABando),
    concesso: somma(monA, (m) => m.concesso),
    pagato: somma(monA, (m) => m.pagato),
    rendicontato: somma(monB, (m) => m.rendicontato),
    daBandire: somma(monA, (m) => m.daBandire),
    economie: somma(monA, (m) => m.economie),
  };
  const spesoTotale = tot.pagato + tot.rendicontato;

  // ── Azioni ───────────────────────────────────────────────────────────────────
  async function audit(azione: string, descrizione: string, entitaId?: string) {
    if (!user) return;
    await logAudit({ galId: currentGal?.id, userId: user.id, username: user.nome_completo, azione, entita: "strategia_ssl", entitaId, descrizione });
  }

  async function salvaRiga(e: React.FormEvent) {
    e.preventDefault();
    if (!rigaModal || !versione) return;
    const r = rigaModal.riga;
    if (!r.codice_azione.trim()) { toast.error("Indica il codice dell'azione (es. A.O1, B1)"); return; }
    if (Number(r.spesa_pubblica) > Number(r.costo_totale) + 0.01) { toast.error("La spesa pubblica non può superare il costo totale"); return; }
    const payload = {
      sottointervento: r.sottointervento, tipo_azione: r.tipo_azione, codice_azione: r.codice_azione.trim(),
      etichetta: r.etichetta?.trim() || null, codice_intervento: r.codice_intervento?.trim().toUpperCase() || null,
      descrizione: r.descrizione?.trim() || null, costo_totale: Number(r.costo_totale) || 0, spesa_pubblica: Number(r.spesa_pubblica) || 0,
      quota_feasr: Number(r.quota_feasr) || 0, misura_rendicontazione: r.misura_rendicontazione?.trim() || null, note: r.note?.trim() || null,
    };
    setSaving(true);
    const { error } = rigaModal.id
      ? await supabase.from("gal_ssl_azioni").update(payload).eq("id", rigaModal.id)
      : await supabase.from("gal_ssl_azioni").insert({ ...payload, versione_id: versione.id, ordine: (azioni.at(-1)?.ordine ?? 0) + 1 });
    setSaving(false);
    if (error) {
      toast.error(error.code === "23505" ? `Il codice azione ${payload.codice_azione} è già usato in questa strategia` : messaggioErrore(error, "Impossibile salvare l'azione"));
      return;
    }
    await audit(rigaModal.id ? "UPDATE" : "CREATE", `${rigaModal.id ? "Modificata" : "Aggiunta"} azione ${payload.codice_azione} della strategia «${versione.titolo}»`, versione.id);
    toast.success("Azione salvata");
    setRigaModal(null);
    caricaAzioni(versione.id);
  }

  async function eliminaConfermato() {
    if (!conferma || !versione) return;
    setSaving(true);
    if (conferma.tipo === "riga") {
      const { error } = await supabase.from("gal_ssl_azioni").delete().eq("id", conferma.azione.id);
      setSaving(false);
      if (error) { toast.error(messaggioErrore(error, "Impossibile eliminare l'azione")); return; }
      await audit("DELETE", `Eliminata azione ${conferma.azione.codice_azione} della strategia «${versione.titolo}»`, versione.id);
      toast.success("Azione eliminata");
      caricaAzioni(versione.id);
    } else {
      const { data, error } = await supabase.from("gal_ssl_versioni").delete().eq("id", versione.id).select("id");
      setSaving(false);
      if (error || !data?.length) { toast.error(messaggioErrore(error, "Solo un amministratore può eliminare una versione della strategia")); return; }
      await audit("DELETE", `Eliminata la versione della strategia «${versione.titolo}»`, versione.id);
      toast.success("Versione eliminata");
      await caricaVersioni();
    }
    setConferma(null);
  }

  async function approvaVersione(e: React.FormEvent) {
    e.preventDefault();
    if (!versione || !approva) return;
    setSaving(true);
    const { error } = await supabase.rpc("gal_approva_strategia", { p_versione: versione.id, p_data: approva.data || null, p_atto: approva.atto });
    setSaving(false);
    if (error) { toast.error(messaggioErrore(error, "Impossibile approvare la strategia")); return; }
    await audit("UPDATE", `Approvata la strategia «${versione.titolo}»${approva.atto ? ` (${approva.atto})` : ""}`, versione.id);
    toast.success("Strategia approvata: il monitoraggio si basa ora su questa versione");
    setApprova(null);
    caricaVersioni(versione.id);
  }

  function esportaPiano() {
    if (!versione) return;
    const wb = excelStrategia(
      { titolo: versione.titolo, gal: currentGal?.nome ?? "", percFeasr: versione.perc_feasr, atto: versione.atto_approvazione, data: versione.data_approvazione, note: versione.note },
      azioni,
    );
    XLSX.writeFile(wb, `Strategia_SSL_${versione.titolo.replace(/[^\w-]+/g, "_").slice(0, 40)}.xlsx`);
  }

  function esportaMonitoraggio() {
    if (!versione) return;
    const righe = mon.righe.map((m) => ({
      "Sottointervento": m.azione.sottointervento,
      "Codice azione": m.azione.codice_azione,
      "Intervento": m.azione.codice_intervento ?? "",
      "Descrizione": m.azione.descrizione ?? "",
      "Programmato (spesa pubblica)": m.programmato,
      "In preparazione (schemi)": m.inPreparazione,
      "Messo a bando": m.messoABando,
      "% a bando": perc(m.messoABando, m.programmato),
      "Domande ammissibili (spesa pubblica)": m.richiesto,
      "Concesso": m.concesso,
      "% concesso": perc(m.concesso, m.programmato),
      "Pagato ai beneficiari": m.pagato,
      "Rendicontato (gestione/animazione)": m.rendicontato,
      "% speso": perc(speso(m), m.programmato),
      "Ancora da mettere a bando": m.daBandire,
      "Economie su bandi chiusi": m.economie,
      "Bandi": m.bandi.map((b) => b.numero || b.titolo).join("; "),
    }));
    const ws = XLSX.utils.json_to_sheet(righe);
    ws["!cols"] = [8, 10, 14, 50, ...Array(13).fill(16)].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Monitoraggio");
    XLSX.writeFile(wb, `Monitoraggio_SSL_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  if (loading) return <div className="flex justify-center py-20"><Loader2 className="animate-spin text-primary-500" size={32} /></div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><Target size={24} className="text-primary-600" /> Strategia di Sviluppo Locale</h1>
          <p className="text-sm text-gray-500 mt-1">Piano finanziario approvato e avanzamento con bandi, concessioni, pagamenti e spese di gestione.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {write && <button className="btn-secondary flex items-center gap-2" onClick={() => setShowImporta(true)}><FileUp size={16} /> Importa da Excel</button>}
          {versione && <button className="btn-secondary flex items-center gap-2" onClick={esportaPiano}><Download size={16} /> Piano in Excel</button>}
          {versione && <button className="btn-secondary flex items-center gap-2" onClick={esportaMonitoraggio}><Download size={16} /> Monitoraggio in Excel</button>}
        </div>
      </div>

      {!versione ? (
        <div className="card p-10 text-center space-y-3">
          <Target size={40} className="mx-auto text-gray-300" />
          <p className="text-gray-700 font-medium">Nessuna strategia inserita</p>
          <p className="text-sm text-gray-500 max-w-xl mx-auto">Importa il piano finanziario della SSL dal file Excel (fogli «Strategia» e «Dati»). Dopo l'importazione puoi correggere ogni riga e approvare la versione.</p>
          {write && <button className="btn-primary inline-flex items-center gap-2" onClick={() => setShowImporta(true)}><FileUp size={16} /> Importa da Excel</button>}
        </div>
      ) : (
        <>
          {/* Versione */}
          <div className="card p-4 flex flex-wrap items-center gap-3">
            <select className="input max-w-md" value={versioneId} onChange={(e) => setVersioneId(e.target.value)}>
              {versioni.map((v) => <option key={v.id} value={v.id}>{v.titolo} — {STATO_VERSIONE[v.stato].label}{v.data_approvazione ? ` (${formatDate(v.data_approvazione)})` : ""}</option>)}
            </select>
            <span className={clsx("badge", STATO_VERSIONE[versione.stato].cls)}>{STATO_VERSIONE[versione.stato].label}</span>
            <span className="text-sm text-gray-600">
              {versione.atto_approvazione ? versione.atto_approvazione : "Atto di approvazione non indicato"}
              {versione.data_approvazione && ` · ${formatDate(versione.data_approvazione)}`} · FEASR {fmtPerc(Number(versione.perc_feasr))}
            </span>
            <div className="ml-auto flex gap-2">
              {write && versione.stato !== "approvata" && (
                <button className="btn-primary flex items-center gap-2" onClick={() => setApprova({ data: versione.data_approvazione ?? new Date().toISOString().slice(0, 10), atto: versione.atto_approvazione ?? "" })}>
                  <CheckCircle2 size={16} /> Approva questa versione
                </button>
              )}
              {admin && versione.stato !== "approvata" && (
                <button className="btn-secondary text-red-600 flex items-center gap-2" onClick={() => setConferma({ tipo: "versione" })}><Trash2 size={16} /> Elimina</button>
              )}
            </div>
            {versione.stato !== "approvata" && versioni.some((v) => v.stato === "approvata") && (
              <p className="w-full text-xs text-amber-700">Stai guardando una versione non in vigore: il monitoraggio è calcolato su questa versione solo a titolo di confronto.</p>
            )}
          </div>

          {/* Indicatori */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            {[
              { t: "Spesa pubblica programmata", v: tot.programmato, s: `A ${formatCurrency(tot.programmatoA)} · B ${formatCurrency(tot.programmatoB)}`, c: "bg-gray-400", base: tot.programmato },
              { t: "Messo a bando (A)", v: tot.messoABando, s: `da bandire ${formatCurrency(tot.daBandire)}`, c: "bg-blue-500", base: tot.programmatoA },
              { t: "Concesso (A)", v: tot.concesso, s: tot.economie ? `economie ${formatCurrency(tot.economie)}` : "contributi concessi", c: "bg-indigo-500", base: tot.programmatoA },
              { t: "Pagato ai beneficiari (A)", v: tot.pagato, s: "anticipi, SAL e saldi", c: "bg-green-500", base: tot.programmatoA },
              { t: "Speso in totale", v: spesoTotale, s: `di cui gestione/animazione ${formatCurrency(tot.rendicontato)}`, c: "bg-emerald-600", base: tot.programmato },
            ].map((k) => (
              <div key={k.t} className="card p-4">
                <p className="text-xs text-gray-500">{k.t}</p>
                <p className="text-xl font-bold text-gray-900 mt-1 tabular-nums">{formatCurrency(k.v)}</p>
                <div className="flex items-center gap-2 mt-2"><Barra valore={k.v} totale={k.base} colore={k.c} /><span className="text-xs text-gray-500 tabular-nums">{fmtPerc(perc(k.v, k.base))}</span></div>
                <p className="text-[11px] text-gray-500 mt-1">{k.s}</p>
              </div>
            ))}
          </div>

          {(mon.bandiNonCollegati.length > 0 || mon.schemiNonCollegati.length > 0) && (
            <div className="card p-4 border-amber-200 bg-amber-50 text-sm text-amber-800 flex gap-3">
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Ci sono bandi o schemi non collegati a nessuna azione della strategia: non entrano nel monitoraggio.</p>
                <p className="mt-1">
                  {mon.bandiNonCollegati.map((b) => <Link key={b.id} className="underline mr-3" to={`/bandi/${b.id}`}>Bando {b.numero || b.titolo}</Link>)}
                  {mon.schemiNonCollegati.map((s) => <Link key={s.id} className="underline mr-3" to={`/schemi-bando/${s.id}`}>Schema {s.titolo}</Link>)}
                </p>
                <p className="mt-1 text-xs">Apri il bando o lo schema e scegli l'azione della strategia, oppure indica la tipologia di intervento (es. SRD01).</p>
              </div>
            </div>
          )}

          <div className="flex gap-1 border-b border-gray-200">
            {(["monitoraggio", "piano"] as const).map((v) => (
              <button key={v} onClick={() => setVista(v)} className={clsx("px-4 py-2 text-sm font-medium border-b-2 -mb-px", vista === v ? "border-primary-600 text-primary-700" : "border-transparent text-gray-500 hover:text-gray-700")}>
                {v === "monitoraggio" ? "Monitoraggio avanzamento" : "Piano finanziario"}
              </button>
            ))}
          </div>

          {vista === "monitoraggio" ? (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-xs text-gray-600">
                  <tr>
                    <th className="px-3 py-2 text-left">Azione</th>
                    <th className="px-3 py-2 text-right">Programmato</th>
                    <th className="px-3 py-2 text-right">Messo a bando</th>
                    <th className="px-3 py-2 text-right">Concesso</th>
                    <th className="px-3 py-2 text-right">Pagato / rendicontato</th>
                    <th className="px-3 py-2 text-right">Da bandire</th>
                    <th className="px-3 py-2 text-right">Economie</th>
                  </tr>
                </thead>
                <tbody>
                  {GRUPPI.map((g) => {
                    const righe = mon.righe.filter((m) => g.filtro(m.azione));
                    if (!righe.length) return null;
                    const isB = righe[0].azione.sottointervento === "B";
                    return (
                      <Fragment key={g.titolo}>
                        <tr className="bg-primary-50/60"><td colSpan={7} className="px-3 py-1.5 text-xs font-semibold text-primary-800 uppercase tracking-wide">{g.titolo}</td></tr>
                        {righe.map((m) => <RigaMonitoraggio key={m.azione.id} m={m} aperta={aperte.has(m.azione.id)} onToggle={() => setAperte((s) => { const n = new Set(s); n.has(m.azione.id) ? n.delete(m.azione.id) : n.add(m.azione.id); return n; })} />)}
                        <tr className="border-t border-gray-200 bg-gray-50 font-semibold">
                          <td className="px-3 py-2">Subtotale {g.titolo.toLowerCase()}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(somma(righe, (m) => m.programmato))}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{isB ? "—" : formatCurrency(somma(righe, (m) => m.messoABando))}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{isB ? "—" : formatCurrency(somma(righe, (m) => m.concesso))}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(somma(righe, speso))}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{isB ? "—" : formatCurrency(somma(righe, (m) => m.daBandire))}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{isB ? "—" : formatCurrency(somma(righe, (m) => m.economie))}</td>
                        </tr>
                      </Fragment>
                    );
                  })}
                  <tr className="border-t-2 border-gray-300 bg-gray-100 font-bold">
                    <td className="px-3 py-2">Totale SSL</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(tot.programmato)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(tot.messoABando)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(tot.concesso)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(spesoTotale)} <span className="text-xs font-normal text-gray-500">({fmtPerc(perc(spesoTotale, tot.programmato))})</span></td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(tot.daBandire)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(tot.economie)}</td>
                  </tr>
                </tbody>
              </table>
              <p className="text-xs text-gray-500 p-3 border-t border-gray-100">
                Messo a bando: dotazione dei bandi non in bozza. Concesso: contributo delle domande ammesse, finanziate o liquidate. Pagato: anticipi, SAL e saldi registrati sulle domande.
                Per il sottointervento B si sommano le spese eleggibili imputate in rendicontazione sulla misura indicata nell'azione (giustificativi annullati esclusi).
              </p>
            </div>
          ) : (
            <PianoFinanziario
              azioni={azioni} write={write}
              onNuova={() => setRigaModal({ id: null, riga: { ...RIGA_VUOTA } })}
              onModifica={(a) => setRigaModal({ id: a.id, riga: { ...a } })}
              onElimina={(a) => setConferma({ tipo: "riga", azione: a })}
            />
          )}
        </>
      )}

      {showImporta && currentGal && (
        <ImportaStrategiaModal
          onClose={() => setShowImporta(false)}
          onImportata={async (id) => { setShowImporta(false); await caricaVersioni(id); }}
          audit={audit}
        />
      )}

      <Modal open={!!rigaModal} onClose={() => setRigaModal(null)} title={rigaModal?.id ? "Modifica azione della strategia" : "Nuova azione della strategia"} size="lg">
        {rigaModal && (
          <form onSubmit={salvaRiga} className="space-y-4">
            <div className="grid grid-cols-3 gap-4">
              <div><label className="label">Sottointervento</label>
                <select className="input" value={rigaModal.riga.sottointervento} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, sottointervento: e.target.value as "A" | "B" } })}>
                  <option value="A">A</option><option value="B">B</option>
                </select></div>
              <div><label className="label">Tipo di azione</label>
                <select className="input" value={rigaModal.riga.tipo_azione} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, tipo_azione: e.target.value as TipoAzioneSsl } })}>
                  {Object.entries(TIPI_AZIONE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select></div>
              <div><label className="label">Codice azione *</label>
                <input className="input" required placeholder="A.O1, A.S1, B1…" value={rigaModal.riga.codice_azione} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, codice_azione: e.target.value } })} /></div>
              <div><label className="label">Nome azione</label>
                <input className="input" placeholder="Azione ordinaria n. 1" value={rigaModal.riga.etichetta ?? ""} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, etichetta: e.target.value } })} /></div>
              <div><label className="label">Codice intervento</label>
                <input className="input" placeholder="SRD01" value={rigaModal.riga.codice_intervento ?? ""} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, codice_intervento: e.target.value } })} /></div>
              {rigaModal.riga.sottointervento === "B" && (
                <div><label className="label">Misura in rendicontazione</label>
                  <input className="input" list="misure-rend" placeholder="es. 19.4.1" value={rigaModal.riga.misura_rendicontazione ?? ""} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, misura_rendicontazione: e.target.value } })} />
                  <datalist id="misure-rend">{misure.map((m) => <option key={m} value={m} />)}</datalist></div>
              )}
            </div>
            <div><label className="label">Descrizione</label>
              <textarea className="input" rows={2} value={rigaModal.riga.descrizione ?? ""} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, descrizione: e.target.value } })} /></div>
            <div className="grid grid-cols-3 gap-4">
              <div><label className="label">Costo totale (€)</label>
                <input type="number" step="0.01" min="0" className="input" value={rigaModal.riga.costo_totale} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, costo_totale: Number(e.target.value) } })} /></div>
              <div><label className="label">Spesa pubblica (€)</label>
                <input type="number" step="0.01" min="0" className="input" value={rigaModal.riga.spesa_pubblica} onChange={(e) => {
                  const sp = Number(e.target.value);
                  setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, spesa_pubblica: sp, quota_feasr: Math.round(sp * Number(versione?.perc_feasr ?? 40.7)) / 100 } });
                }} /></div>
              <div><label className="label">Quota FEASR (€)</label>
                <input type="number" step="0.01" min="0" className="input" value={rigaModal.riga.quota_feasr} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, quota_feasr: Number(e.target.value) } })} /></div>
            </div>
            <div><label className="label">Note</label>
              <input className="input" value={rigaModal.riga.note ?? ""} onChange={(e) => setRigaModal({ ...rigaModal, riga: { ...rigaModal.riga, note: e.target.value } })} /></div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-secondary" onClick={() => setRigaModal(null)}>Annulla</button>
              <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>{saving && <Loader2 size={16} className="animate-spin" />} Salva</button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={!!approva} onClose={() => setApprova(null)} title="Approva la versione della strategia" size="md">
        {approva && (
          <form onSubmit={approvaVersione} className="space-y-4">
            <p className="text-sm text-gray-600">La versione diventa quella in vigore e il monitoraggio si baserà su di essa. L'eventuale versione approvata in precedenza diventa «superata» e resta consultabile.</p>
            <div><label className="label">Data di approvazione</label><input type="date" className="input" value={approva.data} onChange={(e) => setApprova({ ...approva, data: e.target.value })} /></div>
            <div><label className="label">Atto di approvazione</label><input className="input" placeholder="Determinazione regionale n. … del …" value={approva.atto} onChange={(e) => setApprova({ ...approva, atto: e.target.value })} /></div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setApprova(null)}>Annulla</button>
              <button type="submit" className="btn-primary flex items-center gap-2" disabled={saving}>{saving && <Loader2 size={16} className="animate-spin" />} Approva</button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={!!conferma} onClose={() => setConferma(null)} title="Conferma eliminazione" size="sm">
        <p className="text-sm text-gray-700">
          {conferma?.tipo === "riga"
            ? `Eliminare l'azione ${conferma.azione.codice_azione} dal piano? I bandi collegati non vengono toccati ma usciranno dal monitoraggio.`
            : `Eliminare la versione «${versione?.titolo}» con tutte le sue righe? L'operazione non si può annullare.`}
        </p>
        <div className="flex justify-end gap-2 mt-5">
          <button className="btn-secondary" onClick={() => setConferma(null)}>Annulla</button>
          <button className="btn-danger flex items-center gap-2" disabled={saving} onClick={eliminaConfermato}>{saving && <Loader2 size={16} className="animate-spin" />} Elimina</button>
        </div>
      </Modal>
    </div>
  );
}

function RigaMonitoraggio({ m, aperta, onToggle }: { m: MonitoraggioAzione; aperta: boolean; onToggle: () => void }) {
  const a = m.azione;
  const isB = a.sottointervento === "B";
  const haDettaglio = m.bandi.length > 0 || m.schemi.length > 0;
  return (
    <>
      <tr className="border-t border-gray-100 hover:bg-gray-50">
        <td className="px-3 py-2 align-top">
          <button type="button" className="flex items-start gap-1.5 text-left" onClick={onToggle} disabled={!haDettaglio}>
            {haDettaglio ? (aperta ? <ChevronDown size={14} className="mt-0.5 text-gray-400" /> : <ChevronRight size={14} className="mt-0.5 text-gray-400" />) : <span className="w-[14px]" />}
            <span>
              <span className="font-medium text-gray-900">{a.codice_azione}{a.codice_intervento ? ` · ${a.codice_intervento}` : ""}</span>
              <span className="block text-xs text-gray-500 max-w-xs">{a.descrizione}</span>
              {!isB && <span className="block text-[11px] text-gray-400">{m.bandi.length} band{m.bandi.length === 1 ? "o" : "i"} · {m.nDomande} domand{m.nDomande === 1 ? "a" : "e"}{m.inPreparazione ? ` · ${formatCurrency(m.inPreparazione)} in preparazione` : ""}</span>}
              {isB && !a.misura_rendicontazione && <span className="block text-[11px] text-amber-600">Indica la misura in rendicontazione nel piano finanziario</span>}
            </span>
          </button>
        </td>
        <td className="px-3 py-2 text-right align-top font-medium tabular-nums">{formatCurrency(m.programmato)}</td>
        {isB ? <td className="px-3 py-2 text-center text-gray-400 align-top">—</td> : <Cella valore={m.messoABando} totale={m.programmato} colore="bg-blue-500" />}
        {isB ? <td className="px-3 py-2 text-center text-gray-400 align-top">—</td> : <Cella valore={m.concesso} totale={m.programmato} colore="bg-indigo-500" />}
        <Cella valore={speso(m)} totale={m.programmato} colore="bg-green-500" />
        <td className={clsx("px-3 py-2 text-right align-top tabular-nums", m.daBandire > 0 && "text-blue-700")}>{isB ? "—" : formatCurrency(m.daBandire)}</td>
        <td className={clsx("px-3 py-2 text-right align-top tabular-nums", m.economie > 0 && "text-amber-700")}>{isB ? "—" : formatCurrency(m.economie)}</td>
      </tr>
      {aperta && (
        <tr className="bg-gray-50/70">
          <td colSpan={7} className="px-10 py-2 text-xs text-gray-600 space-y-1">
            {m.schemi.map((s) => (
              <div key={s.id}>Schema: <Link className="text-primary-700 underline" to={`/schemi-bando/${s.id}`}>{s.titolo}</Link> — {formatCurrency(s.dotazione_finanziaria)} {s.bando_id ? "(diventato bando)" : "(iter in corso)"}</div>
            ))}
            {m.bandi.map((b) => (
              <div key={b.id}>Bando: <Link className="text-primary-700 underline" to={`/bandi/${b.id}`}>{b.numero ? `${b.numero} – ` : ""}{b.titolo}</Link> — {formatCurrency(b.dotazione_finanziaria)} · {b.stato}</div>
            ))}
          </td>
        </tr>
      )}
    </>
  );
}

function PianoFinanziario({ azioni, write, onNuova, onModifica, onElimina }: {
  azioni: AzioneSsl[]; write: boolean; onNuova: () => void; onModifica: (a: AzioneSsl) => void; onElimina: (a: AzioneSsl) => void;
}) {
  const totSpesa = somma(azioni, (a) => a.spesa_pubblica);
  const totSpesaA = somma(azioni.filter((a) => a.sottointervento === "A"), (a) => a.spesa_pubblica);
  const subtot = (titolo: string, xs: AzioneSsl[], conA: boolean) => (
    <tr className="bg-gray-50 font-semibold border-t border-gray-200">
      <td colSpan={3} className="px-3 py-2 italic">{titolo}</td>
      <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(somma(xs, (a) => a.costo_totale))}</td>
      <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(somma(xs, (a) => a.spesa_pubblica))}</td>
      <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(somma(xs, (a) => a.quota_feasr))}</td>
      <td className="px-3 py-2 text-right tabular-nums">{fmtPerc(perc(somma(xs, (a) => a.spesa_pubblica), totSpesa))}</td>
      <td className="px-3 py-2 text-right tabular-nums">{conA ? fmtPerc(perc(somma(xs, (a) => a.spesa_pubblica), totSpesaA)) : ""}</td>
      {write && <td />}
    </tr>
  );
  const A = azioni.filter((a) => a.sottointervento === "A");
  const B = azioni.filter((a) => a.sottointervento === "B");
  return (
    <div className="card overflow-x-auto">
      {write && <div className="p-3 border-b border-gray-100 flex justify-end"><button className="btn-secondary flex items-center gap-2" onClick={onNuova}><Plus size={16} /> Aggiungi azione</button></div>}
      <table className="w-full text-sm">
        <thead className="bg-gray-50 text-xs text-gray-600">
          <tr>
            <th className="px-3 py-2 text-left">Tipo di azione</th>
            <th className="px-3 py-2 text-left">Codice intervento</th>
            <th className="px-3 py-2 text-left">Descrizione</th>
            <th className="px-3 py-2 text-right">Costo totale</th>
            <th className="px-3 py-2 text-right">Spesa pubblica</th>
            <th className="px-3 py-2 text-right">di cui FEASR</th>
            <th className="px-3 py-2 text-right">% su totale SSL</th>
            <th className="px-3 py-2 text-right">% su sott. A</th>
            {write && <th className="px-3 py-2" />}
          </tr>
        </thead>
        <tbody>
          {GRUPPI.map((g, i) => {
            const xs = azioni.filter(g.filtro);
            if (!xs.length) return null;
            const isB = i === 3;
            return (
              <Fragment key={g.titolo}>
                {isB && subtot("Subtotale sottointervento A", A, true)}
                <tr className="bg-primary-50/60"><td colSpan={write ? 9 : 8} className="px-3 py-1.5 text-xs font-semibold text-primary-800 uppercase tracking-wide">{g.titolo}</td></tr>
                {xs.map((a) => (
                  <tr key={a.id} className="border-t border-gray-100 hover:bg-gray-50">
                    <td className="px-3 py-2"><span className="font-medium">{a.etichetta || TIPI_AZIONE[a.tipo_azione]}</span><span className="block text-[11px] text-gray-400">{a.codice_azione}{a.misura_rendicontazione ? ` · misura ${a.misura_rendicontazione}` : ""}</span></td>
                    <td className="px-3 py-2">{a.codice_intervento ?? ""}</td>
                    <td className="px-3 py-2 text-gray-600 max-w-sm">{a.descrizione}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(a.costo_totale)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(a.spesa_pubblica)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(a.quota_feasr)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtPerc(perc(a.spesa_pubblica, totSpesa))}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{a.sottointervento === "A" ? fmtPerc(perc(a.spesa_pubblica, totSpesaA)) : ""}</td>
                    {write && (
                      <td className="px-3 py-2 whitespace-nowrap text-right">
                        <button className="p-1 text-gray-400 hover:text-primary-600" title="Modifica" onClick={() => onModifica(a)}><Pencil size={15} /></button>
                        <button className="p-1 text-gray-400 hover:text-red-600" title="Elimina" onClick={() => onElimina(a)}><Trash2 size={15} /></button>
                      </td>
                    )}
                  </tr>
                ))}
                {xs.length > 1 && subtot(`Subtotale ${g.titolo.toLowerCase()}`, xs, !isB)}
              </Fragment>
            );
          })}
          {B.length === 0 && A.length > 0 && subtot("Subtotale sottointervento A", A, true)}
          <tr className="border-t-2 border-gray-300 bg-gray-100 font-bold">
            <td colSpan={3} className="px-3 py-2">TOTALE SSL</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(somma(azioni, (a) => a.costo_totale))}</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(totSpesa)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(somma(azioni, (a) => a.quota_feasr))}</td>
            <td className="px-3 py-2 text-right">100,0%</td>
            <td />
            {write && <td />}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function ImportaStrategiaModal({ onClose, onImportata, audit }: {
  onClose: () => void; onImportata: (id: string) => void; audit: (azione: string, descrizione: string, id?: string) => Promise<void>;
}) {
  const [piano, setPiano] = useState<PianoLetto | null>(null);
  const [leggendo, setLeggendo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [approvaSubito, setApprovaSubito] = useState(true);
  const [titolo, setTitolo] = useState("");
  const [atto, setAtto] = useState("");
  const [data, setData] = useState("");

  async function scegli(file: File | undefined) {
    if (!file) return;
    setLeggendo(true);
    try {
      const p = await leggiExcelStrategia(file);
      setPiano(p); setTitolo(p.titolo); setAtto(p.atto); setData(p.dataApprovazione);
    } catch (e) {
      toast.error(messaggioErrore(e, "Il file non è un Excel leggibile"));
    } finally {
      setLeggendo(false);
    }
  }

  async function importa() {
    if (!piano || piano.errori.length) return;
    setSaving(true);
    const { data: v, error } = await supabase.from("gal_ssl_versioni")
      .insert({ titolo: titolo.trim() || piano.titolo, perc_feasr: piano.percFeasr, atto_approvazione: atto.trim() || null, data_approvazione: data || null, note: piano.note || null })
      .select("id").single();
    if (error || !v) { setSaving(false); toast.error(messaggioErrore(error, "Impossibile creare la strategia")); return; }
    const { error: e2 } = await supabase.from("gal_ssl_azioni").insert(piano.righe.map((r) => ({ ...r, versione_id: v.id })));
    if (e2) {
      await supabase.from("gal_ssl_versioni").delete().eq("id", v.id);
      setSaving(false);
      toast.error(messaggioErrore(e2, "Impossibile salvare le righe del piano"));
      return;
    }
    if (approvaSubito) {
      const { error: e3 } = await supabase.rpc("gal_approva_strategia", { p_versione: v.id, p_data: data || null, p_atto: atto });
      if (e3) toast.error(messaggioErrore(e3, "Strategia importata ma non approvata: approvala dalla pagina"));
    }
    setSaving(false);
    await audit("CREATE", `Importata la strategia «${titolo || piano.titolo}» (${piano.righe.length} azioni)`, v.id);
    toast.success(`Strategia importata con ${piano.righe.length} azioni`);
    onImportata(v.id);
  }

  const totSpesa = piano ? somma(piano.righe, (r) => r.spesa_pubblica) : 0;
  return (
    <Modal open onClose={onClose} title="Importa la strategia da Excel" size="xl">
      <div className="space-y-4">
        <label className="block border-2 border-dashed border-gray-300 rounded-xl p-6 text-center cursor-pointer hover:border-primary-400">
          <FileUp className="mx-auto text-gray-400" size={28} />
          <span className="block text-sm text-gray-600 mt-2">Scegli il file Excel della strategia (fogli «Strategia» e «Dati»)</span>
          <input type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => scegli(e.target.files?.[0])} />
        </label>
        {leggendo && <div className="flex justify-center"><Loader2 className="animate-spin text-primary-500" /></div>}
        {piano && (
          <>
            {piano.errori.length > 0 && (
              <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700">
                <p className="font-medium">Il file contiene errori, correggili e riprova:</p>
                <ul className="list-disc ml-5 mt-1">{piano.errori.map((e) => <li key={e}>{e}</li>)}</ul>
              </div>
            )}
            {piano.gal && <p className="text-sm text-gray-600">GAL indicato nel file: <strong>{piano.gal}</strong></p>}
            <div className="grid grid-cols-3 gap-3">
              <div><label className="label">Titolo della versione</label><input className="input" value={titolo} onChange={(e) => setTitolo(e.target.value)} /></div>
              <div><label className="label">Atto di approvazione</label><input className="input" value={atto} onChange={(e) => setAtto(e.target.value)} /></div>
              <div><label className="label">Data di approvazione</label><input type="date" className="input" value={data} onChange={(e) => setData(e.target.value)} /></div>
            </div>
            <div className="max-h-72 overflow-auto border rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 sticky top-0"><tr>
                  <th className="px-2 py-1.5 text-left">Sott.</th><th className="px-2 py-1.5 text-left">Codice</th><th className="px-2 py-1.5 text-left">Intervento</th>
                  <th className="px-2 py-1.5 text-left">Descrizione</th><th className="px-2 py-1.5 text-right">Costo totale</th><th className="px-2 py-1.5 text-right">Spesa pubblica</th><th className="px-2 py-1.5 text-right">FEASR</th>
                </tr></thead>
                <tbody>
                  {piano.righe.map((r) => (
                    <tr key={r.ordine} className="border-t">
                      <td className="px-2 py-1">{r.sottointervento}</td><td className="px-2 py-1">{r.codice_azione}</td><td className="px-2 py-1">{r.codice_intervento}</td>
                      <td className="px-2 py-1 max-w-xs truncate" title={r.descrizione ?? ""}>{r.descrizione}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{formatCurrency(r.costo_totale)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{formatCurrency(r.spesa_pubblica)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{formatCurrency(r.quota_feasr)}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 font-semibold bg-gray-50">
                    <td colSpan={4} className="px-2 py-1">Totale SSL</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCurrency(somma(piano.righe, (r) => r.costo_totale))}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCurrency(totSpesa)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCurrency(somma(piano.righe, (r) => r.quota_feasr))}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={approvaSubito} onChange={(e) => setApprovaSubito(e.target.checked)} /> Imposta subito come strategia approvata (in vigore)</label>
          </>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>Annulla</button>
          <button className="btn-primary flex items-center gap-2" disabled={!piano || piano.errori.length > 0 || saving} onClick={importa}>
            {saving && <Loader2 size={16} className="animate-spin" />} Importa
          </button>
        </div>
      </div>
    </Modal>
  );
}
