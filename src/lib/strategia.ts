// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Strategia di Sviluppo Locale (SSL): lettura/scrittura del piano finanziario in Excel e
// calcolo del monitoraggio (programmato → messo a bando → concesso → pagato / rendicontato).
import * as XLSX from "xlsx";
import type { AzioneSsl, TipoAzioneSsl } from "../types";

// ── Formato del file Excel ───────────────────────────────────────────────────────
export const COLONNE_EXCEL = [
  "Sottointervento", "Tipo azione", "Codice azione", "Azione", "Codice intervento", "Descrizione",
  "Costo totale", "Spesa pubblica", "Quota FEASR", "Misura rendicontazione", "Note",
] as const;

export const TIPI_AZIONE: Record<TipoAzioneSsl, string> = {
  ordinaria: "Azione ordinaria",
  specifica: "Azione specifica",
  cooperazione: "Cooperazione",
  gestione: "Gestione",
  animazione: "Animazione",
};

export type RigaPiano = Pick<AzioneSsl,
  "ordine" | "sottointervento" | "tipo_azione" | "codice_azione" | "etichetta" | "codice_intervento"
  | "descrizione" | "costo_totale" | "spesa_pubblica" | "quota_feasr" | "misura_rendicontazione" | "note">;

export interface PianoLetto {
  titolo: string;
  gal: string;
  percFeasr: number;
  atto: string;
  dataApprovazione: string;
  note: string;
  righe: RigaPiano[];
  errori: string[];
}

function numero(v: unknown): number {
  if (typeof v === "number") return Math.round(v * 100) / 100;
  const t = String(v ?? "").replace(/[€\s%]/g, "");
  if (!t) return 0;
  // 1.234.567,89 (italiano) oppure 1234567.89
  const n = /,\d{1,2}$/.test(t) || (t.includes(".") && t.includes(",")) ? Number(t.replace(/\./g, "").replace(",", ".")) : Number(t.replace(/,/g, ""));
  return isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

function tipoDa(v: string): TipoAzioneSsl | null {
  const t = v.trim().toLowerCase();
  if (!t) return null;
  if (t.startsWith("ordin") || t.includes("ordinaria")) return "ordinaria";
  if (t.includes("specific")) return "specifica";
  if (t.includes("cooperaz")) return "cooperazione";
  if (t.includes("gestion")) return "gestione";
  if (t.includes("animaz")) return "animazione";
  return null;
}

function dataIso(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const t = String(v ?? "").trim();
  const it = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (it) return `${it[3]}-${it[2].padStart(2, "0")}-${it[1].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : "";
}

/** Legge il piano finanziario della SSL da un file Excel nel formato del programma. */
export async function leggiExcelStrategia(file: File): Promise<PianoLetto> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  const errori: string[] = [];
  const foglio = wb.Sheets["Strategia"] ?? wb.Sheets[wb.SheetNames[0]];
  const righeGrezze = XLSX.utils.sheet_to_json<Record<string, unknown>>(foglio, { defval: "" });

  const info: Record<string, unknown> = {};
  const fInfo = wb.Sheets["Dati"];
  if (fInfo) {
    for (const r of XLSX.utils.sheet_to_json<unknown[]>(fInfo, { header: 1, defval: "" })) {
      if (Array.isArray(r) && r[0]) info[String(r[0]).trim().toLowerCase()] = r[1];
    }
  }
  const percFeasr = numero(info["quota feasr %"] ?? 40.7);

  const righe: RigaPiano[] = [];
  const codici = new Set<string>();
  righeGrezze.forEach((r, i) => {
    const n = i + 2; // riga del foglio (1 = intestazione)
    const codice = String(r["Codice azione"] ?? "").trim();
    const sotto = String(r["Sottointervento"] ?? "").trim().toUpperCase();
    if (!codice && !sotto && !r["Descrizione"]) return; // riga vuota
    const tipo = tipoDa(String(r["Tipo azione"] ?? ""));
    const costo = numero(r["Costo totale"]);
    const spesa = numero(r["Spesa pubblica"]);
    let feasr = numero(r["Quota FEASR"]);
    if (!codice) errori.push(`Riga ${n}: manca il codice azione`);
    if (sotto !== "A" && sotto !== "B") errori.push(`Riga ${n}: il sottointervento deve essere A o B`);
    if (!tipo) errori.push(`Riga ${n}: tipo azione non riconosciuto (ordinaria, specifica, cooperazione, gestione, animazione)`);
    if ([costo, spesa, feasr].some((x) => isNaN(x))) errori.push(`Riga ${n}: importi non validi`);
    if (spesa > costo + 0.01) errori.push(`Riga ${n}: la spesa pubblica supera il costo totale`);
    if (codice && codici.has(codice.toUpperCase())) errori.push(`Riga ${n}: codice azione ${codice} ripetuto`);
    codici.add(codice.toUpperCase());
    if (!feasr && spesa) feasr = Math.round(spesa * percFeasr) / 100;
    righe.push({
      ordine: righe.length + 1,
      sottointervento: (sotto === "B" ? "B" : "A"),
      tipo_azione: tipo ?? "ordinaria",
      codice_azione: codice,
      etichetta: String(r["Azione"] ?? "").trim() || null,
      codice_intervento: String(r["Codice intervento"] ?? "").trim().toUpperCase() || null,
      descrizione: String(r["Descrizione"] ?? "").trim() || null,
      costo_totale: costo || 0,
      spesa_pubblica: spesa || 0,
      quota_feasr: feasr || 0,
      misura_rendicontazione: String(r["Misura rendicontazione"] ?? "").trim() || null,
      note: String(r["Note"] ?? "").trim() || null,
    });
  });
  if (!righe.length) errori.push("Il foglio «Strategia» non contiene righe");

  return {
    titolo: String(info["titolo"] ?? "").trim() || file.name.replace(/\.xlsx?$/i, ""),
    gal: String(info["gal"] ?? "").trim(),
    percFeasr: isNaN(percFeasr) ? 40.7 : percFeasr,
    atto: String(info["atto di approvazione"] ?? "").trim(),
    dataApprovazione: dataIso(info["data di approvazione"]),
    note: String(info["note"] ?? "").trim(),
    righe,
    errori,
  };
}

/** File Excel del piano (stesso formato dell'importazione). */
export function excelStrategia(dati: { titolo: string; gal: string; percFeasr: number; atto?: string | null; data?: string | null; note?: string | null }, righe: RigaPiano[]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const foglio = XLSX.utils.aoa_to_sheet([
    [...COLONNE_EXCEL],
    ...righe.map((r) => [
      r.sottointervento, TIPI_AZIONE[r.tipo_azione], r.codice_azione, r.etichetta ?? "", r.codice_intervento ?? "",
      r.descrizione ?? "", r.costo_totale, r.spesa_pubblica, r.quota_feasr, r.misura_rendicontazione ?? "", r.note ?? "",
    ]),
  ]);
  foglio["!cols"] = [8, 18, 12, 26, 16, 60, 14, 14, 14, 18, 30].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, foglio, "Strategia");
  const info = XLSX.utils.aoa_to_sheet([
    ["Titolo", dati.titolo],
    ["GAL", dati.gal],
    ["Quota FEASR %", dati.percFeasr],
    ["Atto di approvazione", dati.atto ?? ""],
    ["Data di approvazione", dati.data ?? ""],
    ["Note", dati.note ?? ""],
  ]);
  info["!cols"] = [{ wch: 22 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(wb, info, "Dati");
  return wb;
}

// ── Monitoraggio ─────────────────────────────────────────────────────────────────
export interface BandoMon { id: string; titolo: string; numero: string | null; stato: string; dotazione_finanziaria: number; azione_ssl: string | null; tipologia_intervento: string | null }
export interface SchemaMon { id: string; titolo: string; stato: string; dotazione_finanziaria: number; azione_ssl: string | null; tipologia_intervento: string | null; bando_id: string | null }
export interface DomandaMon { id: string; bando_id: string | null; stato: string; spesa_pubblica_ammissibile: number; contributo_concesso: number }
export interface PagamentoMon { domanda_id: string | null; importo: number }
export interface RigaRendMon { misura: string | null; sotto_misura: string | null; totale_imputato: number; eleggibile: boolean | null }

export interface MonitoraggioAzione {
  azione: AzioneSsl;
  programmato: number;
  /** Schemi di bando in iter non ancora diventati bandi */
  inPreparazione: number;
  messoABando: number;
  richiesto: number;
  concesso: number;
  pagato: number;
  /** Sottointervento B: spese imputate nella rendicontazione */
  rendicontato: number;
  daBandire: number;
  economie: number;
  bandi: BandoMon[];
  schemi: SchemaMon[];
  nDomande: number;
}

const STATI_CONCESSI = new Set(["ammessa", "finanziata", "liquidata"]);
const STATI_ESCLUSI = new Set(["rinunciata", "non_ammessa"]);
const arrotonda = (n: number) => Math.round(n * 100) / 100;

/** Azione a cui appartiene un bando o uno schema: collegamento esplicito, altrimenti per codice intervento. */
export function azionePer(azioni: AzioneSsl[], azioneSsl: string | null, tipologia: string | null): AzioneSsl | null {
  if (azioneSsl) {
    const a = azioni.find((x) => x.codice_azione.toUpperCase() === azioneSsl.toUpperCase());
    if (a) return a;
  }
  if (tipologia) {
    const t = tipologia.toUpperCase();
    const esatte = azioni.filter((x) => (x.codice_intervento ?? "").toUpperCase() === t);
    if (esatte.length === 1) return esatte[0];
  }
  return null;
}

function codiceMisura(r: RigaRendMon): string {
  return `${r.misura ?? ""}${r.sotto_misura ? `.${r.sotto_misura}` : ""}`;
}

export function calcolaMonitoraggio(
  azioni: AzioneSsl[], bandi: BandoMon[], schemi: SchemaMon[], domande: DomandaMon[], pagamenti: PagamentoMon[], righe: RigaRendMon[],
): { righe: MonitoraggioAzione[]; bandiNonCollegati: BandoMon[]; schemiNonCollegati: SchemaMon[] } {
  const schemaDelBando = new Map(schemi.filter((s) => s.bando_id).map((s) => [s.bando_id as string, s]));
  const pagatoPerDomanda = new Map<string, number>();
  for (const p of pagamenti) if (p.domanda_id) pagatoPerDomanda.set(p.domanda_id, (pagatoPerDomanda.get(p.domanda_id) ?? 0) + Number(p.importo || 0));

  const out = new Map<string, MonitoraggioAzione>(azioni.map((a) => [a.id, {
    azione: a, programmato: Number(a.spesa_pubblica || 0), inPreparazione: 0, messoABando: 0, richiesto: 0, concesso: 0,
    pagato: 0, rendicontato: 0, daBandire: 0, economie: 0, bandi: [], schemi: [], nDomande: 0,
  }]));
  const bandiNonCollegati: BandoMon[] = [];
  const schemiNonCollegati: SchemaMon[] = [];

  for (const b of bandi) {
    const sc = schemaDelBando.get(b.id);
    const a = azionePer(azioni, b.azione_ssl ?? sc?.azione_ssl ?? null, b.tipologia_intervento ?? sc?.tipologia_intervento ?? null);
    if (!a) { bandiNonCollegati.push(b); continue; }
    const m = out.get(a.id)!;
    m.bandi.push(b);
    if (b.stato === "bozza") continue;
    m.messoABando += Number(b.dotazione_finanziaria || 0);
    let concessoBando = 0;
    for (const d of domande.filter((x) => x.bando_id === b.id)) {
      if (STATI_ESCLUSI.has(d.stato)) continue;
      m.nDomande++;
      m.richiesto += Number(d.spesa_pubblica_ammissibile || 0);
      if (STATI_CONCESSI.has(d.stato)) {
        const c = Number(d.contributo_concesso || 0) || Number(d.spesa_pubblica_ammissibile || 0);
        m.concesso += c;
        concessoBando += c;
      }
      m.pagato += pagatoPerDomanda.get(d.id) ?? 0;
    }
    // Economie: bandi chiusi, quanto della dotazione non è stato concesso
    if (b.stato === "chiuso" || b.stato === "archiviato") m.economie += Math.max(0, Number(b.dotazione_finanziaria || 0) - concessoBando);
  }

  for (const s of schemi) {
    if (s.stato === "annullato") continue;
    const a = azionePer(azioni, s.azione_ssl, s.tipologia_intervento);
    if (!a) { if (!s.bando_id) schemiNonCollegati.push(s); continue; }
    const m = out.get(a.id)!;
    m.schemi.push(s);
    if (!s.bando_id) m.inPreparazione += Number(s.dotazione_finanziaria || 0);
  }

  // Sottointervento B: spese rendicontate sulla misura indicata (anche più misure separate da virgola)
  for (const a of azioni) {
    if (!a.misura_rendicontazione) continue;
    const codici = a.misura_rendicontazione.split(/[,;]/).map((c) => c.trim()).filter(Boolean);
    const m = out.get(a.id)!;
    for (const r of righe) {
      if (r.eleggibile === false) continue;
      const c = codiceMisura(r);
      if (codici.some((k) => c === k || c.startsWith(`${k}.`))) m.rendicontato += Number(r.totale_imputato || 0);
    }
  }

  const risultato = [...out.values()].map((m) => ({
    ...m,
    messoABando: arrotonda(m.messoABando), richiesto: arrotonda(m.richiesto), concesso: arrotonda(m.concesso),
    pagato: arrotonda(m.pagato), rendicontato: arrotonda(m.rendicontato), economie: arrotonda(m.economie),
    inPreparazione: arrotonda(m.inPreparazione),
    daBandire: m.azione.sottointervento === "A" ? arrotonda(Math.max(0, m.programmato - m.messoABando)) : 0,
  }));
  risultato.sort((x, y) => x.azione.ordine - y.azione.ordine);
  return { righe: risultato, bandiNonCollegati, schemiNonCollegati };
}

/** Avanzamento "speso" dell'azione: pagato ai beneficiari (A) o rendicontato (B). */
export const speso = (m: MonitoraggioAzione) => (m.azione.sottointervento === "B" ? m.rendicontato : m.pagato);
export const perc = (v: number, tot: number) => (tot > 0 ? Math.round((v / tot) * 1000) / 10 : 0);
