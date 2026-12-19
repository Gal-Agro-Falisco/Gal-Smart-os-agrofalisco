// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Automatismi tra scadenzario pagamenti e rendicontazione:
// - regole per fornitore (come si imputano le sue fatture)
// - "Rendiconta": dalla scadenza nasce il giustificativo con XML, PDF, pagamento e imputazione
// - pagamento registrato nello scadenzario → pagamento del giustificativo collegato (+ distinta)
// - allineamento: i giustificativi già caricati entrano nello scadenzario come pagati
import { supabase } from "./supabase";
import { round2 } from "./scadenze";
import type { ModalitaPagamento, RegolaFornitore, ScadenzaPagamento } from "../types";

const BUCKET = "documenti_gal";

/** Solo le cifre di una partita IVA (toglie "IT", spazi e simboli). */
export function soloCifre(v: string | null | undefined): string {
  return (v ?? "").replace(/\D/g, "");
}

// ── Regole per fornitore ─────────────────────────────────────────────────────────
export async function caricaRegole(): Promise<RegolaFornitore[]> {
  const { data, error } = await supabase.from("gal_regole_fornitore").select("*").order("denominazione");
  if (error) throw error;
  return (data ?? []) as RegolaFornitore[];
}

export function regolaPerFornitore(regole: RegolaFornitore[], piva: string | null | undefined, fornitoreId: string | null | undefined): RegolaFornitore | null {
  const p = soloCifre(piva);
  return regole.find((r) => r.attiva && p && soloCifre(r.partita_iva) === p)
    ?? regole.find((r) => r.attiva && fornitoreId && r.fornitore_id === fornitoreId)
    ?? null;
}

export async function regolaDelFornitore(piva: string | null | undefined, fornitoreId: string | null | undefined): Promise<RegolaFornitore | null> {
  if (!soloCifre(piva) && !fornitoreId) return null;
  try { return regolaPerFornitore(await caricaRegole(), piva, fornitoreId); }
  catch (err) { console.error(err); return null; }
}

export interface SceltaImputazione {
  voce_previsione_id: string | null;
  intervento: string | null;
  tipologia_spesa: string | null;
  capitolo: string | null;
  voce: string | null;
  categoria_spesa: string | null;
  misura: string | null;
  sotto_misura: string | null;
  periodo_id: string | null;
  tipo_acconto: string | null;
}

/** Crea o aggiorna la regola del fornitore con le scelte di imputazione fatte su una sua fattura. */
export async function salvaRegola(fornitore: { id: string | null; piva: string | null; denominazione: string | null }, scelta: SceltaImputazione): Promise<void> {
  const piva = (fornitore.piva ?? "").trim().toUpperCase() || null;
  if (!piva && !fornitore.id) throw new Error("Fornitore senza partita IVA");
  const regole = await caricaRegole();
  const esistente = regolaPerFornitore(regole.map((r) => ({ ...r, attiva: true })), piva, fornitore.id);
  const valori = { ...scelta, fornitore_id: fornitore.id, partita_iva: piva, denominazione: fornitore.denominazione, attiva: true };
  const { error } = esistente
    ? await supabase.from("gal_regole_fornitore").update(valori).eq("id", esistente.id)
    : await supabase.from("gal_regole_fornitore").insert(valori);
  if (error) throw error;
}

// ── Documenti e pagamenti del giustificativo ─────────────────────────────────────
const nomeSicuro = (v: string) => v.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 90) || "documento";

/** Copia un file dell'archivio tra i documenti del giustificativo (tipo: xml, fattura_cartacea, bonifico…). */
export async function copiaInGiustificativo(galId: string, giustId: string, tipo: string, sorgente: string, nome: string): Promise<void> {
  const dest = `giustificativi/${giustId}/${tipo}/${Date.now()}_${nomeSicuro(nome)}`;
  const { error: eCopia } = await supabase.storage.from(BUCKET).copy(sorgente, dest);
  if (eCopia) throw eCopia;
  const { error } = await supabase.from("gal_documenti_giustificativo").insert({
    gal_id: galId, giustificativo_id: giustId, tipo, nome_file: nome, storage_path: dest,
  });
  if (error) throw error;
}

/** Carica un file nuovo tra i documenti del giustificativo. */
export async function caricaInGiustificativo(galId: string, giustId: string, tipo: string, file: File): Promise<void> {
  const dest = `giustificativi/${giustId}/${tipo}/${Date.now()}_${nomeSicuro(file.name)}`;
  const { error: eUp } = await supabase.storage.from(BUCKET).upload(dest, file, { upsert: false });
  if (eUp) throw eUp;
  const { error } = await supabase.from("gal_documenti_giustificativo").insert({
    gal_id: galId, giustificativo_id: giustId, tipo, nome_file: file.name, storage_path: dest, dimensione: file.size,
  });
  if (error) throw error;
}

const MODALITA_GIUST: Record<ModalitaPagamento, string> = {
  bonifico: "bonifico", f24: "f24", contanti: "contante", rid: "altro", carta: "altro", altro: "altro",
};

/** Aggiunge il pagamento al giustificativo e ne aggiorna lo stato (pagata / parzialmente pagata). */
export async function aggiungiPagamentoGiustificativo(galId: string, giustId: string, p: {
  data: string; importo: number; modalita: ModalitaPagamento | null; riferimento: string | null; note?: string | null;
}): Promise<void> {
  const { error } = await supabase.from("gal_pagamenti_giust").insert({
    gal_id: galId, giustificativo_id: giustId, data_pagamento: p.data, importo: p.importo,
    modalita: p.modalita ? MODALITA_GIUST[p.modalita] : null, riferimento: p.riferimento, note: p.note ?? null,
  });
  if (error) throw error;
  await aggiornaStatoGiustificativo(giustId);
}

async function aggiornaStatoGiustificativo(giustId: string): Promise<void> {
  const [{ data: g }, { data: pag }] = await Promise.all([
    supabase.from("gal_giustificativi").select("totale, stato").eq("id", giustId).single(),
    supabase.from("gal_pagamenti_giust").select("importo").eq("giustificativo_id", giustId),
  ]);
  if (!g || (g as { stato: string }).stato === "annullata") return;
  const pagato = round2(((pag ?? []) as { importo: number }[]).reduce((s, r) => s + Number(r.importo), 0));
  const totale = Number((g as { totale: number }).totale);
  const stato = pagato <= 0 ? "da_pagare" : pagato + 0.009 >= totale ? "pagata" : "parzialmente_pagata";
  const { error } = await supabase.from("gal_giustificativi").update({ stato }).eq("id", giustId);
  if (error) throw error;
}

// ── Rendiconta: dalla scadenza al giustificativo ─────────────────────────────────
export interface EsitoRendiconta {
  giustificativoId: string;
  nuovo: boolean;
  regolaApplicata: boolean;
  avvisi: string[];
}

/**
 * Crea il giustificativo della scadenza (o la collega a quello già esistente con lo stesso
 * numero e fornitore) con XML, PDF, contabile, pagamento e — se c'è una regola — l'imputazione.
 */
export async function rendicontaScadenza(sc: ScadenzaPagamento): Promise<EsitoRendiconta> {
  if (sc.giustificativo_id) return { giustificativoId: sc.giustificativo_id, nuovo: false, regolaApplicata: false, avvisi: [] };
  const avvisi: string[] = [];
  const piva = soloCifre(sc.beneficiario_piva);

  // Giustificativo già presente (es. caricato prima a mano): si collega
  if (sc.numero_documento) {
    const { data: simili, error } = await supabase.from("gal_giustificativi")
      .select("id, fornitore_piva, data_doc").eq("numero_doc", sc.numero_documento).neq("stato", "annullata");
    if (error) throw error;
    const stesso = ((simili ?? []) as { id: string; fornitore_piva: string | null; data_doc: string }[])
      .find((g) => piva && soloCifre(g.fornitore_piva) === piva && (!sc.data_documento || g.data_doc === sc.data_documento));
    if (stesso) {
      const { error: e2 } = await supabase.from("gal_scadenze_pagamento").update({ giustificativo_id: stesso.id }).eq("id", sc.id);
      if (e2) throw e2;
      return { giustificativoId: stesso.id, nuovo: false, regolaApplicata: false, avvisi: ["Il giustificativo esisteva già: è stato collegato"] };
    }
  }

  const regola = await regolaDelFornitore(sc.beneficiario_piva, sc.fornitore_id);
  const imponibile = Number(sc.imponibile);
  const iva = Number(sc.iva);
  const { data: g, error } = await supabase.from("gal_giustificativi").insert({
    gal_id: sc.gal_id,
    fornitore_id: sc.fornitore_id,
    numero_doc: sc.numero_documento || sc.descrizione.slice(0, 60),
    data_doc: sc.data_documento || sc.data_scadenza,
    tipo_doc: sc.xml_path ? "fattura_elettronica" : sc.tipo === "f24" ? "f24" : sc.tipo === "stipendio" ? "busta_paga" : "fattura",
    fornitore_denominazione: sc.beneficiario,
    fornitore_piva: sc.beneficiario_piva,
    imponibile,
    iva,
    aliquota_iva: imponibile > 0 ? round2((iva / imponibile) * 100) : 0,
    totale: Number(sc.totale_documento) || round2(imponibile + iva),
    cig: sc.cig,
    cup: sc.cup || null,
    intervento: regola?.intervento ?? sc.intervento,
    tipologia_spesa: regola?.tipologia_spesa ?? null,
    capitolo: regola?.capitolo ?? sc.capitolo,
    stato: "da_pagare",
    note: `Da scadenzario pagamenti${sc.sdi_identificativo ? ` — SdI ${sc.sdi_identificativo}` : ""}`,
  }).select("id").single();
  if (error || !g) throw error ?? new Error("Creazione del giustificativo non riuscita");
  const giustId = (g as { id: string }).id;

  const documenti: [string | null, string | null, string][] = [
    [sc.xml_path, sc.xml_nome, "xml"],
    [sc.fattura_path, sc.fattura_nome, "fattura_cartacea"],
    [sc.bonifico_path, sc.bonifico_nome, "bonifico"],
  ];
  for (const [path, nome, tipo] of documenti) {
    if (!path) continue;
    // Una fattura caricata a mano come XML va nella sezione XML
    const tipoReale = tipo === "fattura_cartacea" && /\.(xml|p7m)$/i.test(path) ? "xml" : tipo;
    try { await copiaInGiustificativo(sc.gal_id, giustId, tipoReale, path, nome || path.split("/").pop() || tipo); }
    catch (err) { console.error(err); avvisi.push(`Documento "${nome ?? tipo}" non copiato: caricalo a mano`); }
  }

  if (sc.stato === "pagata") {
    try {
      await aggiungiPagamentoGiustificativo(sc.gal_id, giustId, {
        data: sc.data_pagamento ?? sc.data_scadenza,
        importo: Number(sc.importo_pagato ?? sc.importo_da_pagare),
        modalita: sc.modalita_pagamento,
        riferimento: [sc.mandato_numero ? `Mandato ${sc.mandato_numero}` : "", sc.cro_trn ? `CRO ${sc.cro_trn}` : ""].filter(Boolean).join(" — ") || null,
      });
    } catch (err) { console.error(err); avvisi.push("Pagamento non riportato: aggiungilo a mano"); }
  }

  let regolaApplicata = false;
  if (regola?.misura && regola.categoria_spesa) {
    const { error: eRiga } = await supabase.from("gal_righe_imputazione").insert({
      gal_id: sc.gal_id, giustificativo_id: giustId,
      voce_previsione_id: regola.voce_previsione_id, periodo_id: regola.periodo_id,
      misura: regola.misura, sotto_misura: regola.sotto_misura, categoria_spesa: regola.categoria_spesa,
      intervento: regola.intervento, tipologia_spesa: regola.tipologia_spesa, voce: regola.voce, capitolo: regola.capitolo,
      tipo_acconto: regola.tipo_acconto,
      imponibile_imputato: imponibile, iva_imputato: iva, totale_imputato: round2(imponibile + iva),
      imponibile_richiesto: imponibile, iva_richiesta: iva, totale_richiesto: round2(imponibile + iva),
      eleggibile: true, note: "Compilata dalla regola del fornitore",
    });
    if (eRiga) { console.error(eRiga); avvisi.push("Imputazione automatica non riuscita: aggiungila a mano"); }
    else regolaApplicata = true;
  }

  const { error: eLink } = await supabase.from("gal_scadenze_pagamento").update({ giustificativo_id: giustId }).eq("id", sc.id);
  if (eLink) throw eLink;
  return { giustificativoId: giustId, nuovo: true, regolaApplicata, avvisi };
}

// ── Allineamento: i giustificativi già caricati entrano nello scadenzario come pagati ──
interface GiustBase {
  id: string; numero_doc: string; data_doc: string; tipo_doc: string; fornitore_id: string | null;
  fornitore_denominazione: string | null; fornitore_piva: string | null; imponibile: number; iva: number;
  totale: number; cig: string | null; cup: string | null; intervento: string | null; capitolo: string | null;
}

export async function allineaScadenzarioDaGiustificativi(galId: string): Promise<{ create: number; collegate: number }> {
  const [gRes, sRes, pRes] = await Promise.all([
    supabase.from("gal_giustificativi").select("id, numero_doc, data_doc, tipo_doc, fornitore_id, fornitore_denominazione, fornitore_piva, imponibile, iva, totale, cig, cup, intervento, capitolo").neq("stato", "annullata"),
    supabase.from("gal_scadenze_pagamento").select("id, giustificativo_id, numero_documento, data_documento, beneficiario_piva"),
    supabase.from("gal_pagamenti_giust").select("giustificativo_id, data_pagamento, importo, modalita, riferimento").order("data_pagamento"),
  ]);
  if (gRes.error || sRes.error || pRes.error) throw gRes.error ?? sRes.error ?? pRes.error;
  const scadenze = (sRes.data ?? []) as { id: string; giustificativo_id: string | null; numero_documento: string | null; data_documento: string | null; beneficiario_piva: string | null }[];
  const collegati = new Set(scadenze.map((s) => s.giustificativo_id).filter(Boolean));
  const pagamenti = (pRes.data ?? []) as { giustificativo_id: string; data_pagamento: string | null; importo: number; modalita: string | null; riferimento: string | null }[];
  let create = 0;
  let collegate = 0;

  for (const g of (gRes.data ?? []) as GiustBase[]) {
    if (collegati.has(g.id)) continue;
    const piva = soloCifre(g.fornitore_piva);
    const gemella = scadenze.find((s) => !s.giustificativo_id && s.numero_documento === g.numero_doc
      && (!s.data_documento || s.data_documento === g.data_doc) && piva && soloCifre(s.beneficiario_piva) === piva);
    if (gemella) {
      const { error } = await supabase.from("gal_scadenze_pagamento").update({ giustificativo_id: g.id }).eq("id", gemella.id);
      if (error) throw error;
      gemella.giustificativo_id = g.id;
      collegate++;
      continue;
    }
    const pag = pagamenti.filter((p) => p.giustificativo_id === g.id);
    const ultimo = pag[pag.length - 1];
    const pagato = round2(pag.reduce((s, p) => s + Number(p.importo), 0));
    const modalita: ModalitaPagamento = ultimo?.modalita === "f24" ? "f24" : ultimo?.modalita === "contante" ? "contanti"
      : ultimo?.modalita === "bonifico" || !ultimo?.modalita ? "bonifico" : "altro";
    const tipo = g.tipo_doc === "f24" ? "f24" : g.tipo_doc === "busta_paga" ? "stipendio" : "fattura";
    const totale = Number(g.totale);
    const { error } = await supabase.from("gal_scadenze_pagamento").insert({
      gal_id: galId,
      origine: "giustificativo",
      giustificativo_id: g.id,
      tipo,
      fornitore_id: g.fornitore_id,
      beneficiario: g.fornitore_denominazione || "Fornitore",
      beneficiario_piva: g.fornitore_piva,
      descrizione: `${tipo === "stipendio" ? "Busta paga" : tipo === "f24" ? "F24" : "Fattura"} n. ${g.numero_doc}`,
      numero_documento: g.numero_doc,
      data_documento: g.data_doc,
      imponibile: Number(g.imponibile),
      iva: Number(g.iva),
      totale_documento: totale,
      importo_da_pagare: totale,
      cup: g.cup ?? "",
      cup_in_fattura: !!g.cup,
      cig: g.cig,
      cig_in_fattura: !!g.cig,
      intervento: g.intervento,
      capitolo: g.capitolo,
      data_scadenza: g.data_doc,
      stato: "pagata",
      data_pagamento: ultimo?.data_pagamento ?? g.data_doc,
      importo_pagato: pagato > 0 ? pagato : totale,
      modalita_pagamento: modalita,
      cro_trn: ultimo?.riferimento ?? null,
      note: "Ricostruita dai giustificativi già caricati (allineamento).",
    });
    if (error) throw error;
    create++;
  }
  return { create, collegate };
}
