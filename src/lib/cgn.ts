// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Fatturazione CGN — SOLO LETTURA delle fatture ricevute. Il browser parla con /api/cgn
// (ponte sul server, vedi server/cgnProxy.ts); nessuna funzione di emissione.
import { supabase } from "./supabase";
import {
  decodificaXml, importaFatturaXml, ErroreImportazione,
  type ContestoImportazione, type EsitoImportazione,
} from "./importaFatture";

export class ErroreCgn extends Error {}

type Obj = Record<string, unknown>;

async function chiama(percorso: string, params: Record<string, string> = {}): Promise<Response> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ErroreCgn("Sessione scaduta: esci e rientra");
  const qs = new URLSearchParams(params).toString();
  let r: Response;
  try {
    r = await fetch(`/api/cgn/${percorso}${qs ? `?${qs}` : ""}`, { headers: { authorization: `Bearer ${token}` } });
  } catch {
    throw new ErroreCgn("Collegamento con CGN non raggiungibile. Controlla la connessione.");
  }
  const tipo = r.headers.get("content-type") ?? "";
  if (tipo.includes("text/html")) {
    throw new ErroreCgn("Il collegamento CGN non è attivo su questo sito (manca la funzione /api/cgn).");
  }
  if (!r.ok) {
    let msg = "";
    try {
      const j = (await r.clone().json()) as Obj;
      msg = String(j.errore ?? j.detail ?? j.title ?? j.message ?? "");
    } catch {
      // risposta non JSON
    }
    if (!msg) msg = `CGN ha risposto con un errore (${r.status})`;
    throw new ErroreCgn(msg);
  }
  return r;
}

/** Verifica ApiKey e codice fiscale dell'azienda presso CGN. */
export async function verificaCredenzialiCgn(): Promise<string> {
  await chiama("Azienda/VerificaCredenzialiAccesso");
  try {
    const r = await chiama("Azienda/Dettaglio");
    const j = (await r.json()) as Obj;
    return String(campo(j, "RagioneSociale", "Denominazione", "Nome") ?? "");
  } catch {
    return "";
  }
}

// ── Lettura tollerante delle risposte (maiuscole/minuscole e nomi alternativi) ──────
function campo(o: Obj, ...nomi: string[]): unknown {
  const chiavi = Object.keys(o);
  for (const n of nomi) {
    const k = chiavi.find((c) => c.toLowerCase() === n.toLowerCase());
    if (k !== undefined && o[k] !== null && o[k] !== "") return o[k];
  }
  return undefined;
}
const testo = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "object" ? "" : String(v));

function elenco(j: unknown): Obj[] {
  if (Array.isArray(j)) return j as Obj[];
  if (j && typeof j === "object") {
    for (const v of Object.values(j as Obj)) if (Array.isArray(v)) return v as Obj[];
  }
  return [];
}

export interface FatturaRicevuta {
  /** chiave univoca usata per non importare due volte: idLotto:idDocumentale */
  chiave: string;
  idLotto: string;
  idDocumentale: string;
  sdi: string;
  data: string;
  dataRicezione: string;
  fornitore: string;
  numero: string;
  totale: number | null;
}

const ID_LOTTO = ["IdentificativoPubblicoLotto", "IdPubblicoLotto", "IdLotto"];
const ID_DOC = ["IdentificativoPubblicoDocumentale", "IdPubblicoDocumentale", "IdDocumentale"];

function inRicevuta(o: Obj, padre?: Obj): FatturaRicevuta | null {
  const idLotto = testo(campo(o, ...ID_LOTTO) ?? (padre ? campo(padre, ...ID_LOTTO) : undefined));
  const idDocumentale = testo(campo(o, ...ID_DOC));
  if (!idLotto || !idDocumentale) return null;
  const ced = campo(o, "CedentePrestatore", "Cedente", "Fornitore", "Mittente");
  const fornitore = ced && typeof ced === "object"
    ? testo(campo(ced as Obj, "Denominazione", "RagioneSociale", "Nome"))
    : testo(ced ?? campo(o, "DenominazioneCedente", "RagioneSocialeCedente", "DenominazioneFornitore"));
  const tot = campo(o, "ImportoTotaleDocumento", "ImportoTotale", "Totale", "Importo");
  const data = testo(campo(o, "Data", "DataDocumento", "DataLotto") ?? (padre ? campo(padre, "Data") : undefined));
  const dataRicezione = testo(campo(o, "DataRicezione") ?? (padre ? campo(padre, "DataRicezione") : undefined));
  return {
    chiave: `${idLotto}:${idDocumentale}`,
    idLotto,
    idDocumentale,
    sdi: testo(campo(o, "IdentificativoSdI", "IdentificativoSdi", "IdSdI") ?? (padre ? campo(padre, "IdentificativoSdI") : undefined)),
    data: data.slice(0, 10),
    dataRicezione: dataRicezione.slice(0, 10),
    fornitore,
    numero: testo(campo(o, "Numero", "NumeroDocumento", "NumeroFattura")),
    totale: tot === undefined || isNaN(Number(tot)) ? null : Number(tot),
  };
}

/** Fatture ricevute nel periodo (per data di ricezione), formato date YYYY-MM-DD. */
export async function elencoRicevute(dal: string, al: string): Promise<FatturaRicevuta[]> {
  const r = await chiama("CicloPassivo/ListaLottiAsync", {
    dataRicezioneInizio: `${dal}T00:00:00`,
    dataRicezioneFine: `${al}T23:59:59`,
  });
  const out: FatturaRicevuta[] = [];
  for (const o of elenco(await r.json())) {
    const diretta = inRicevuta(o);
    if (diretta) { out.push(diretta); continue; }
    // Lotto con più documenti annidati
    for (const v of Object.values(o)) {
      if (!Array.isArray(v)) continue;
      for (const figlio of v) {
        if (figlio && typeof figlio === "object") {
          const x = inRicevuta(figlio as Obj, o);
          if (x) out.push(x);
        }
      }
    }
  }
  return out;
}

/** XML della fattura senza firma digitale. */
export async function scaricaXmlRicevuta(f: Pick<FatturaRicevuta, "idLotto" | "idDocumentale">): Promise<string> {
  const r = await chiama("CicloPassivo/ScaricaAsync", {
    idPubblicoLotto: f.idLotto, idPubblicoDocumentale: f.idDocumentale, rimuoviFirma: "true",
  });
  const tipo = r.headers.get("content-type") ?? "";
  if (tipo.includes("json")) {
    const j = (await r.json()) as unknown;
    const s = typeof j === "string" ? j
      : j && typeof j === "object" ? testo(campo(j as Obj, "Contenuto", "File", "Xml", "Base64", "Content", "Data")) : "";
    if (!s) throw new ErroreCgn("Risposta di CGN senza il file della fattura");
    if (s.trimStart().startsWith("<")) return s;
    const bin = atob(s.replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return decodificaXml(bytes.buffer);
  }
  return decodificaXml(await r.arrayBuffer());
}

// ── Importazione nello scadenzario (motore comune in importaFatture.ts) ───────────
export type { EsitoImportazione, ContestoImportazione } from "./importaFatture";

/** Importa una fattura ricevuta da CGN come scadenza di pagamento (con XML e PDF allegati). */
export async function importaRicevuta(ric: FatturaRicevuta, ctx: ContestoImportazione): Promise<{ esito: EsitoImportazione; id: string }> {
  const { data: esiste, error: e0 } = await supabase.from("gal_scadenze_pagamento").select("id").eq("cgn_id_lotto", ric.chiave).maybeSingle();
  if (e0) throw e0;
  if (esiste) return { esito: "gia_presente", id: (esiste as { id: string }).id };
  const xml = await scaricaXmlRicevuta(ric);
  const nome = `${(ric.sdi || ric.idDocumentale).replace(/[^a-zA-Z0-9._-]+/g, "_")}.xml`;
  try {
    const r = await importaFatturaXml(xml, { blob: new Blob([xml], { type: "application/xml" }), nome }, ctx,
      { origine: "cgn", chiave: ric.chiave, sdi: ric.sdi, fornitoreRiserva: ric.fornitore });
    return { esito: r.esito, id: r.id };
  } catch (e) {
    if (e instanceof ErroreImportazione) throw new ErroreCgn(e.message);
    throw e;
  }
}

/** Chiavi delle fatture CGN già presenti nello scadenzario. */
export async function chiaviGiaImportate(): Promise<Set<string>> {
  const { data, error } = await supabase.from("gal_scadenze_pagamento").select("cgn_id_lotto").not("cgn_id_lotto", "is", null);
  if (error) throw error;
  return new Set(((data ?? []) as { cgn_id_lotto: string }[]).map((r) => r.cgn_id_lotto));
}
