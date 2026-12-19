// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Lettura degli schemi di bando in Word (.docx), anche dentro archivi ZIP: estrae i dati
// principali (tipologia di intervento, azione, dotazione, de minimis, aliquota, limiti di
// spesa) e raggruppa gli allegati con il bando a cui appartengono. Nessun accesso al database.
import JSZip from "jszip";

export interface FileBando {
  nome: string;
  bytes: Uint8Array;
  /** Archivio ZIP da cui proviene (per raggruppare gli allegati) */
  gruppo: string | null;
}

export interface DatiBando {
  intervento: string;
  sottointervento: string | null;
  tipologia: string | null;
  titolo: string;
  azione: string | null;
  descrizione: string | null;
  dotazione: number;
  deMinimis: boolean;
  aliquota: number | null;
  spesaMinima: number | null;
  spesaMassima: number | null;
  versione: string | null;
  /** Frasi del bando su intensità del sostegno / premio (quando non c'è un'unica aliquota) */
  sostegno: string[];
}

export interface BandoLetto {
  chiave: string;
  file: FileBando;
  dati: DatiBando;
  allegati: FileBando[];
}

export interface RisultatoLettura {
  bandi: BandoLetto[];
  /** Allegati che non è stato possibile attribuire a un bando */
  senzaBando: FileBando[];
  scartati: string[];
}

const ESTENSIONI_ALLEGATI = /\.(docx?|pdf|xlsx?|odt|ods|rtf|p7m)$/i;

// ── Testo di un .docx ────────────────────────────────────────────────────────────
const ENTITA: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodifica = (t: string) => t
  .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITA[e]);

/** Paragrafi di testo di un documento Word (.docx). */
export async function paragrafiDocx(bytes: Uint8Array): Promise<string[]> {
  const zip = await JSZip.loadAsync(bytes);
  const doc = zip.file("word/document.xml");
  if (!doc) throw new Error("Non è un documento Word (.docx)");
  const xml = await doc.async("string");
  return xml
    .split(/<\/w:p>/)
    .map((p) => decodifica(p.replace(/<w:tab\/>/g, " ").replace(/<w:br\/>/g, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// ── Estrazione dei dati ──────────────────────────────────────────────────────────
const importo = (v: string | undefined) => {
  if (!v) return null;
  const n = Number(v.replace(/\./g, "").replace(",", "."));
  return isFinite(n) ? n : null;
};
const EURO = String.raw`€\s*([\d.]+(?:,\d{1,2})?)`;
const VIRGOLETTE = /^[“"«]+|[”"»]+$/g;

/** Paragrafi di un articolo ("ARTICOLO 6" … fino al successivo). */
function articolo(par: string[], n: number): string[] {
  const start = par.findIndex((p) => new RegExp(`^ARTICOLO\\s+${n}$`, "i").test(p));
  if (start < 0) return [];
  const fine = par.findIndex((p, i) => i > start && /^ARTICOLO\s+\d+$/i.test(p));
  return par.slice(start + 1, fine > start ? fine : start + 60);
}

export function datiDaParagrafi(par: string[], nomeFile: string): DatiBando {
  const testa = par.slice(0, 25).join("\n");
  const tutto = par.join("\n");

  const leader = /\b(SRG\d{2})\s*[“"«]?\s*LEADER/i.exec(testa);
  const sotto = /SOTTOINTERVENTO\s+([A-Z])\b/i.exec(testa);
  const iTip = par.slice(0, 25).findIndex((p) => /TIPOLOGIA DI INTERVENTO/i.test(p));
  const tip = iTip >= 0 ? /TIPOLOGIA DI INTERVENTO\s*[–—-]?\s*(SR[A-Z]\d{2})\s*(.*)$/i.exec(par[iTip]) : null;
  const tipologia = (tip?.[1] ?? /\b(SR[A-Z]\d{2})/.exec(nomeFile.replace(/_/g, " "))?.[1] ?? null)?.toUpperCase() ?? null;
  let nome = (tip?.[2] ?? "").replace(VIRGOLETTE, "").trim();
  // Sottotitolo su una riga a sé (es. SRG07 "Cooperazione per il turismo rurale…")
  const succ = iTip >= 0 ? par[iTip + 1] ?? "" : "";
  if (succ && !/^\(|^Regime|^Data |^Vers\.|^INDICE/i.test(succ) && succ.length < 200) nome = nome ? `${nome} – ${succ}` : succ;
  const titolo = [tipologia, nome].filter(Boolean).join(" – ") || nomeFile.replace(/\.docx$/i, "");

  const azione = /Azione\s+ordinaria\s+(\d+(?:\.\d+)+)/i.exec(tutto)?.[1]
    ?? /\bAzione\s+(\d+(?:\.\d+)+)/i.exec(tutto)?.[1] ?? null;

  // Dotazione: articolo 6 (o il paragrafo che parla di dotazione/stanziamento)
  const art6 = articolo(par, 6).join("\n");
  const reDot = new RegExp(String.raw`(importo complessivo|dotazione finanziaria|stanziat[oaie]|risorse (?:finanziarie )?(?:disponibili|assegnate))[^€\n]{0,120}${EURO}`, "i");
  const dotazione = importo(reDot.exec(art6)?.[2] ?? reDot.exec(tutto)?.[2]) ?? 0;

  const reAliq = /(?:intensità dell.aiuto|aliquota di sostegno)[^.\n%]{0,80}?(?:misura del|pari al|è del)\s*(\d{1,3}(?:,\d+)?)\s*%/i;
  const aliquota = importo(reAliq.exec(art6)?.[1] ?? reAliq.exec(tutto)?.[1]);

  // "compreso tra un minimo di € X e un massimo di € Y" oppure "€ X quale importo minimo"
  const tra = new RegExp(String.raw`(?:importo|spesa|costo)[^€;\n]{0,140}?minimo di ${EURO}[^€;\n]{0,40}?massimo di ${EURO}`, "i").exec(tutto);
  const minimo = tra ? [tra[0], tra[1]] : new RegExp(String.raw`${EURO}[^€.;\n]{0,40}?importo minimo|(?:importo|spesa|costo)[^€.;\n]{0,120}?minim[oa][^€.;\n]{0,30}?${EURO}`, "i").exec(tutto);
  const massimo = tra ? [tra[0], tra[2]] : new RegExp(String.raw`${EURO}[^€.;\n]{0,40}?importo massimo|(?:importo|spesa|costo)[^€.;\n]{0,120}?massim[oa][^€.;\n]{0,30}?${EURO}`, "i").exec(tutto);

  const deMinimis = /de\s*minimis/i.test(testa)
    || /(regime|concess[oa]|nell.ambito del Regolamento|ai sensi del Regolamento)[^.\n]{0,100}de\s*minimis/i.test(tutto);

  const sostegno = par
    .filter((p) => /premio forfettario|intensità della spesa pubblica \d|con le seguenti intensità|^[–-]\s*\d{1,3}\s*% della spesa ammissibile/i.test(p))
    .slice(0, 4)
    .map((p) => (p.length > 280 ? `${p.slice(0, 277)}…` : p));

  const art2 = articolo(par, 2).filter((p) => p.length > 80);
  let descrizione = art2.slice(0, 2).join("\n\n");
  if (descrizione.length > 1500) descrizione = `${descrizione.slice(0, 1497)}…`;

  return {
    intervento: leader?.[1]?.toUpperCase() ?? "SRG06",
    sottointervento: sotto?.[1]?.toUpperCase() ?? null,
    tipologia,
    titolo,
    azione,
    descrizione: descrizione || null,
    dotazione,
    deMinimis,
    aliquota: aliquota !== null && aliquota <= 100 ? aliquota : null,
    spesaMinima: importo(minimo?.[1] ?? minimo?.[2]),
    spesaMassima: importo(massimo?.[1] ?? massimo?.[2]),
    sostegno,
    versione: /Vers\.\s*[^\n]{1,30}/i.exec(testa)?.[0] ?? null,
  };
}

// ── File scelti dall'utente → bandi con i loro allegati ───────────────────────────
async function espandi(nome: string, bytes: Uint8Array, gruppo: string | null, out: FileBando[], scartati: string[], livello = 0): Promise<void> {
  if (/\.zip$/i.test(nome)) {
    if (livello > 2) { scartati.push(nome); return; }
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(bytes); } catch { scartati.push(`${nome} (archivio non leggibile)`); return; }
    for (const voce of Object.values(zip.files)) {
      const breve = voce.name.split("/").pop() ?? voce.name;
      if (voce.dir || breve.startsWith(".") || breve.startsWith("~$") || voce.name.startsWith("__MACOSX")) continue;
      await espandi(breve, await voce.async("uint8array"), gruppo ?? nome, out, scartati, livello + 1);
    }
  } else if (ESTENSIONI_ALLEGATI.test(nome)) {
    out.push({ nome, bytes, gruppo });
  } else {
    scartati.push(gruppo ? `${gruppo} › ${nome}` : nome);
  }
}

const codiceFile = (n: string) => /\b(SR[A-Z]\d{2})/i.exec(n.replace(/_/g, " "))?.[1]?.toUpperCase() ?? null;

export async function leggiFileBandi(files: File[]): Promise<RisultatoLettura> {
  const tutti: FileBando[] = [];
  const scartati: string[] = [];
  for (const f of files) await espandi(f.name, new Uint8Array(await f.arrayBuffer()), null, tutti, scartati);

  const bandi: BandoLetto[] = [];
  const altri: FileBando[] = [];
  for (const f of tutti) {
    let par: string[] | null = null;
    if (/\.docx$/i.test(f.nome) && !/allegat/i.test(f.nome)) {
      try { par = await paragrafiDocx(f.bytes); } catch { par = null; }
    }
    const eBando = !!par && par.slice(0, 25).some((p) => /TIPOLOGIA DI INTERVENTO|^BANDO PUBBLICO$/i.test(p));
    if (par && eBando) bandi.push({ chiave: `${bandi.length}:${f.nome}`, file: f, dati: datiDaParagrafi(par, f.nome), allegati: [] });
    else altri.push(f);
  }

  const senzaBando: FileBando[] = [];
  for (const a of altri) {
    const cod = codiceFile(a.nome);
    const b = (cod && bandi.find((x) => x.dati.tipologia === cod))
      || (a.gruppo && bandi.find((x) => x.file.gruppo === a.gruppo))
      || null;
    if (b) b.allegati.push(a); else senzaBando.push(a);
  }
  // Un allegato de minimis conferma il regime
  for (const b of bandi) if (b.allegati.some((a) => /minimis/i.test(a.nome))) b.dati.deMinimis = true;
  return { bandi, senzaBando, scartati };
}

/** Nome di file accettato dallo storage (niente virgolette tipografiche o caratteri speciali). */
export function nomeFileSicuro(nome: string): string {
  const punto = nome.lastIndexOf(".");
  const base = (punto > 0 ? nome.slice(0, punto) : nome).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const est = punto > 0 ? nome.slice(punto).toLowerCase() : "";
  return `${base.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "documento"}${est}`;
}
