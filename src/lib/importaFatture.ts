// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Motore comune di importazione delle fatture ricevute nello scadenzario pagamenti:
// lo usano sia il collegamento con Fatturazione CGN sia il caricamento manuale di file
// XML / XML firmati (.p7m) / archivi ZIP. Ogni fattura entra con il file originale e il PDF.
import { addDays, format, parseISO } from "date-fns";
import JSZip from "jszip";
import { supabase } from "./supabase";
import { parseFatturaPA, type FatturaParsed } from "./fatturaPA";
import { testoXmlFattura } from "./mandati/fatturaPA";
import { pdfFattura, titoloDocumento } from "./fatturaPdf";
import { calcolaNettoDaPagare, normalizzaCodice, oggiISO } from "./scadenze";
import { regolaPerFornitore, soloCifre } from "./rendicontazioneAuto";
import type { Fornitore, RegolaFornitore } from "../types";

export type EsitoImportazione = "importata" | "collegata" | "gia_presente";

export interface ContestoImportazione {
  galId: string;
  fornitori: Fornitore[];
  regole: RegolaFornitore[];
}

export interface OpzioniImportazione {
  /** cgn = letta dalle API CGN; xml = file caricato a mano */
  origine: "cgn" | "xml";
  /** Identificativo CGN (lotto:documento), solo per origine cgn */
  chiave?: string;
  sdi?: string;
  /** Nome del fornitore da usare se l'XML non lo riporta */
  fornitoreRiserva?: string;
}

export interface RisultatoImportazione {
  esito: EsitoImportazione;
  id: string;
  /** Es. "Fornitore Srl — Fattura n. 12 del 30/11/2026" */
  descrizione: string;
}

export class ErroreImportazione extends Error {}

const nomeSicuro = (v: string) => v.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 90) || "fattura";

async function salvaFile(path: string, dati: Blob): Promise<void> {
  const { error } = await supabase.storage.from("documenti_gal").upload(path, dati, { upsert: true, contentType: dati.type || undefined });
  if (error) throw error;
}

/** Testo da un file XML rispettando la codifica dichiarata (UTF-8, ISO-8859-1, windows-1252…). */
export function decodificaXml(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const testa = new TextDecoder("latin1").decode(bytes.slice(0, 200));
  const enc = /encoding=["']([\w-]+)["']/i.exec(testa)?.[1]?.toLowerCase() ?? "utf-8";
  try { return new TextDecoder(enc).decode(bytes); } catch { return new TextDecoder("utf-8").decode(bytes); }
}

/** Testo XML della fattura da un file semplice o firmato (.p7m, binario o Base64). */
export function xmlDaBytes(bytes: Uint8Array): string {
  const inizio = new TextDecoder("latin1").decode(bytes.slice(0, 400)).replace(/^\uFEFF/, "").replace(/^ï»¿/, "").trimStart();
  if (inizio.startsWith("<")) return decodificaXml(bytes);
  return testoXmlFattura(bytes);
}

/**
 * Importa una fattura nello scadenzario. Se la stessa fattura (numero, data, P.IVA) c'è già,
 * la completa con i file mancanti invece di duplicarla.
 */
export async function importaFatturaXml(
  xml: string, originale: { blob: Blob; nome: string }, ctx: ContestoImportazione, opz: OpzioniImportazione,
): Promise<RisultatoImportazione> {
  let f: FatturaParsed;
  try { f = parseFatturaPA(xml); } catch { throw new ErroreImportazione("File XML della fattura non leggibile"); }
  if (!f.numero_doc && !f.fornitore_denominazione) throw new ErroreImportazione("Non sembra una fattura elettronica");

  const titolo = titoloDocumento(f.tipo_doc);
  const nomeFornitore = f.fornitore_denominazione || opz.fornitoreRiserva || "Fornitore";
  const descrizione = `${nomeFornitore} — ${titolo} n. ${f.numero_doc}${f.data_doc ? ` del ${f.data_doc.split("-").reverse().join("/")}` : ""}`;
  const piva = soloCifre(f.fornitore_piva);
  const pdf = pdfFattura(xml, f);
  const nomeOriginale = nomeSicuro(originale.nome);

  // Stessa fattura già presente (inserita a mano, da CGN o da un altro file): si completa
  if (f.numero_doc && f.data_doc) {
    const { data: doppi, error: e1 } = await supabase.from("gal_scadenze_pagamento")
      .select("id, beneficiario_piva, fattura_path, xml_path, cgn_id_lotto")
      .eq("numero_documento", f.numero_doc).eq("data_documento", f.data_doc);
    if (e1) throw e1;
    type Doppio = { id: string; beneficiario_piva: string | null; fattura_path: string | null; xml_path: string | null; cgn_id_lotto: string | null };
    const doppio = ((doppi ?? []) as Doppio[]).find((d) => piva && soloCifre(d.beneficiario_piva) === piva);
    if (doppio) {
      const patch: Record<string, unknown> = {};
      if (opz.chiave && !doppio.cgn_id_lotto) Object.assign(patch, { cgn_id_lotto: opz.chiave, sdi_identificativo: opz.sdi || null });
      if (!doppio.xml_path) {
        const p = `scadenzario/${ctx.galId}/${doppio.id}/xml_${Date.now()}_${nomeOriginale}`;
        await salvaFile(p, originale.blob);
        Object.assign(patch, { xml_path: p, xml_nome: originale.nome });
      }
      if (!doppio.fattura_path) {
        const p = `scadenzario/${ctx.galId}/${doppio.id}/fattura_${Date.now()}_${pdf.nome}`;
        await salvaFile(p, pdf.blob);
        Object.assign(patch, { fattura_path: p, fattura_nome: pdf.nome });
      }
      if (!Object.keys(patch).length) return { esito: "gia_presente", id: doppio.id, descrizione };
      const { error } = await supabase.from("gal_scadenze_pagamento").update(patch).eq("id", doppio.id);
      if (error) throw error;
      return { esito: "collegata", id: doppio.id, descrizione };
    }
  }

  const fornitore = ctx.fornitori.find((x) => piva && soloCifre(x.partita_iva) === piva)
    ?? ctx.fornitori.find((x) => f.fornitore_cf && (x.codice_fiscale ?? "").toUpperCase() === f.fornitore_cf.toUpperCase());
  const regola = regolaPerFornitore(ctx.regole, f.fornitore_piva, fornitore?.id ?? null);
  const notaCredito = f.tipo_doc === "TD04";
  const { totale, netto } = calcolaNettoDaPagare({ imponibile: f.imponibile, iva: f.iva, split_payment: f.split_payment, ritenuta: f.ritenuta });
  const dataScadenza = f.data_scadenza_pagamento
    || (f.data_doc ? format(addDays(parseISO(f.data_doc), 30), "yyyy-MM-dd") : oggiISO());

  const { data: nuova, error } = await supabase.from("gal_scadenze_pagamento").insert({
    gal_id: ctx.galId,
    origine: opz.origine,
    cgn_id_lotto: opz.chiave ?? null,
    sdi_identificativo: opz.sdi || null,
    tipo: f.ritenuta > 0 ? "parcella" : "fattura",
    fornitore_id: fornitore?.id ?? null,
    beneficiario: nomeFornitore,
    beneficiario_piva: f.fornitore_piva || null,
    beneficiario_cf: f.fornitore_cf || null,
    beneficiario_iban: f.iban || fornitore?.iban || null,
    descrizione: `${notaCredito ? "Nota di credito — " : ""}${f.causale || `${titolo} n. ${f.numero_doc}`}`.slice(0, 500),
    numero_documento: f.numero_doc || null,
    data_documento: f.data_doc || null,
    imponibile: f.imponibile,
    iva: f.iva,
    split_payment: f.split_payment,
    ritenuta: f.ritenuta,
    ritenuta_codice_tributo: f.ritenuta > 0 ? "1040" : null,
    totale_documento: f.totale || totale,
    importo_da_pagare: netto,
    cup: normalizzaCodice(f.cup),
    cup_in_fattura: !!f.cup,
    cig: normalizzaCodice(f.cig) || null,
    cig_in_fattura: !!f.cig,
    intervento: regola?.intervento ?? null,
    capitolo: regola?.capitolo ?? null,
    data_scadenza: dataScadenza,
    stato: notaCredito ? "annullata" : "da_pagare",
    note: notaCredito ? "Nota di credito ricevuta: non è un pagamento da effettuare." : null,
  }).select("id").single();
  if (error || !nuova) throw error ?? new Error("Inserimento non riuscito");
  const id = (nuova as { id: string }).id;

  try {
    const pXml = `scadenzario/${ctx.galId}/${id}/xml_${Date.now()}_${nomeOriginale}`;
    const pPdf = `scadenzario/${ctx.galId}/${id}/fattura_${Date.now()}_${pdf.nome}`;
    await salvaFile(pXml, originale.blob);
    await salvaFile(pPdf, pdf.blob);
    const { error: eUp } = await supabase.from("gal_scadenze_pagamento")
      .update({ xml_path: pXml, xml_nome: originale.nome, fattura_path: pPdf, fattura_nome: pdf.nome }).eq("id", id);
    if (eUp) throw eUp;
  } catch (err) {
    console.error(err); // la scadenza resta: i file si possono ricaricare dal dettaglio
  }
  return { esito: "importata", id, descrizione };
}

// ── Caricamento manuale: file scelti dall'utente ─────────────────────────────────
export interface FileFattura {
  nome: string;
  bytes: Uint8Array;
}

/** File delle fatture da importare: XML e P7M, anche dentro archivi ZIP (le ricevute SdI _MT_ si scartano). */
export async function fileDaImportare(files: File[]): Promise<{ fatture: FileFattura[]; scartati: string[] }> {
  const fatture: FileFattura[] = [];
  const scartati: string[] = [];
  const valido = (n: string) => /\.(xml|p7m)$/i.test(n);
  const metadati = (n: string) => /_MT_\d+\.xml$/i.test(n);
  for (const file of files) {
    if (/\.zip$/i.test(file.name)) {
      let zip: JSZip;
      try { zip = await JSZip.loadAsync(await file.arrayBuffer()); } catch { scartati.push(`${file.name} (archivio non leggibile)`); continue; }
      for (const voce of Object.values(zip.files)) {
        if (voce.dir) continue;
        const nome = voce.name.split("/").pop() ?? voce.name;
        if (!valido(nome) || metadati(nome) || nome.startsWith(".")) { scartati.push(`${file.name} › ${nome}`); continue; }
        fatture.push({ nome, bytes: await voce.async("uint8array") });
      }
    } else if (valido(file.name) && !metadati(file.name)) {
      fatture.push({ nome: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
    } else {
      scartati.push(file.name);
    }
  }
  return { fatture, scartati };
}

/** Importa nello scadenzario un file scelto a mano (XML o P7M). */
export async function importaFileFattura(file: FileFattura, ctx: ContestoImportazione): Promise<RisultatoImportazione> {
  let xml: string;
  try { xml = xmlDaBytes(file.bytes); } catch { throw new ErroreImportazione("File firmato non leggibile"); }
  if (!/FatturaElettronica/i.test(xml)) throw new ErroreImportazione("Non è una fattura elettronica");
  const copia = new Uint8Array(file.bytes.length);
  copia.set(file.bytes);
  const tipo = /\.p7m$/i.test(file.nome) ? "application/pkcs7-mime" : "application/xml";
  return importaFatturaXml(xml, { blob: new Blob([copia.buffer], { type: tipo }), nome: file.nome }, ctx, { origine: "xml" });
}

/** Fornitori e regole necessari per l'importazione. */
export async function contestoImportazione(galId: string): Promise<ContestoImportazione> {
  const [fRes, rRes] = await Promise.all([
    supabase.from("gal_fornitori").select("*"),
    supabase.from("gal_regole_fornitore").select("*"),
  ]);
  if (fRes.error) throw fRes.error;
  if (rRes.error) throw rRes.error;
  return { galId, fornitori: (fRes.data ?? []) as Fornitore[], regole: (rRes.data ?? []) as RegolaFornitore[] };
}
