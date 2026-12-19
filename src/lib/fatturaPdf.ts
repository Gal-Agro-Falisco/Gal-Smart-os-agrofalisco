// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// PDF della fattura elettronica ricevuta: se il fornitore ha allegato il PDF dentro l'XML
// (blocco <Allegati>) si usa quello; altrimenti si genera una copia leggibile dall'XML.
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { documentoFatturaPA, type FatturaParsed } from "./fatturaPA";
import { pdfDate, pdfEur } from "./pdf";

export interface PdfFattura {
  blob: Blob;
  nome: string;
  /** true = PDF allegato dal fornitore; false = copia generata dal programma */
  originale: boolean;
}

/** Nome leggibile del tipo documento SdI (TD01, TD04…). */
export function titoloDocumento(codice: string): string {
  const c = (codice ?? "").toUpperCase();
  if (c === "TD04") return "Nota di credito";
  if (c === "TD05") return "Nota di debito";
  if (c === "TD06") return "Parcella";
  if (c === "TD02" || c === "TD03") return "Acconto su fattura";
  return "Fattura";
}

const testo = (el: Element | null | undefined, tag: string): string =>
  el?.getElementsByTagName(tag)[0]?.textContent?.trim() ?? "";

const nomeSicuro = (v: string) => v.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "fattura";

function base64InBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** PDF allegati dal fornitore dentro l'XML (FatturaElettronicaBody/Allegati). */
export function pdfAllegatiXml(xml: string): { nome: string; dati: Uint8Array }[] {
  const doc = documentoFatturaPA(xml);
  const out: { nome: string; dati: Uint8Array }[] = [];
  for (const a of Array.from(doc.getElementsByTagName("Allegati"))) {
    const nome = testo(a, "NomeAttachment");
    const formato = testo(a, "FormatoAttachment").toUpperCase();
    const b64 = testo(a, "Attachment");
    if (!b64 || !(formato.includes("PDF") || /\.pdf$/i.test(nome))) continue;
    try {
      const dati = base64InBytes(b64);
      // Firma "%PDF" all'inizio del file
      if (dati[0] === 0x25 && dati[1] === 0x50 && dati[2] === 0x44 && dati[3] === 0x46) {
        out.push({ nome: /\.pdf$/i.test(nome) ? nome : `${nome || "allegato"}.pdf`, dati });
      }
    } catch {
      // allegato non decodificabile: si ignora
    }
  }
  return out;
}

/** Copia leggibile della fattura generata dai dati dell'XML. */
export function generaPdfDaXml(xml: string, f: FatturaParsed): Blob {
  const doc = documentoFatturaPA(xml);
  const cessionario = doc.getElementsByTagName("CessionarioCommittente")[0] ?? null;
  const anagCess = cessionario?.getElementsByTagName("Anagrafica")[0] ?? null;
  const cliente = testo(anagCess, "Denominazione") || `${testo(anagCess, "Nome")} ${testo(anagCess, "Cognome")}`.trim();
  const clienteCf = testo(cessionario, "CodiceFiscale") || testo(cessionario?.getElementsByTagName("IdFiscaleIVA")[0], "IdCodice");

  const righe = Array.from(doc.getElementsByTagName("DettaglioLinee")).map((l) => [
    testo(l, "NumeroLinea"),
    testo(l, "Descrizione"),
    testo(l, "Quantita") ? Number(testo(l, "Quantita")).toLocaleString("it-IT") : "",
    testo(l, "PrezzoUnitario") ? pdfEur(Number(testo(l, "PrezzoUnitario"))) : "",
    testo(l, "AliquotaIVA") ? `${Number(testo(l, "AliquotaIVA"))}%` : "",
    testo(l, "PrezzoTotale") ? pdfEur(Number(testo(l, "PrezzoTotale"))) : "",
  ]);

  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  pdf.setFont("helvetica", "bold").setFontSize(14);
  pdf.text(`${titoloDocumento(f.tipo_doc)} n. ${f.numero_doc} del ${pdfDate(f.data_doc)}`, 14, 18);
  pdf.setFont("helvetica", "normal").setFontSize(8).setTextColor(110);
  pdf.text("Copia di cortesia generata dal file XML ricevuto tramite SdI: il documento fiscale valido è l'XML.", 14, 24);
  pdf.setTextColor(0).setFontSize(10);

  const blocco = (x: number, titolo: string, linee: string[]) => {
    pdf.setFont("helvetica", "bold").text(titolo, x, 34);
    pdf.setFont("helvetica", "normal");
    linee.filter(Boolean).forEach((t, i) => pdf.text((pdf.splitTextToSize(t, 85) as string[])[0] ?? "", x, 40 + i * 5));
  };
  blocco(14, "Fornitore", [
    f.fornitore_denominazione,
    f.fornitore_piva ? `P.IVA ${f.fornitore_piva}` : "",
    f.fornitore_cf ? `C.F. ${f.fornitore_cf}` : "",
    [f.fornitore_indirizzo, f.fornitore_comune, f.fornitore_provincia ? `(${f.fornitore_provincia})` : ""].filter(Boolean).join(" "),
  ]);
  blocco(110, "Cliente", [cliente, clienteCf ? `C.F./P.IVA ${clienteCf}` : ""]);

  autoTable(pdf, {
    startY: 64,
    head: [["#", "Descrizione", "Q.tà", "Prezzo", "IVA", "Totale"]],
    body: righe.length ? righe : [["", f.causale || "—", "", "", "", pdfEur(f.imponibile)]],
    styles: { fontSize: 8, cellPadding: 1.5 },
    headStyles: { fillColor: [0, 51, 153] },
    columnStyles: { 0: { cellWidth: 8 }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
  });

  const y0 = (pdf as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120;
  const riepilogo: [string, string][] = [
    ["Imponibile", pdfEur(f.imponibile)],
    [`IVA${f.split_payment ? " (scissione dei pagamenti)" : ""}`, pdfEur(f.iva)],
    ["Totale documento", pdfEur(f.totale)],
  ];
  if (f.ritenuta > 0) riepilogo.push(["Ritenuta d'acconto", pdfEur(f.ritenuta)]);
  autoTable(pdf, {
    startY: y0 + 6,
    margin: { left: 110 },
    body: riepilogo,
    styles: { fontSize: 9, cellPadding: 1.5 },
    columnStyles: { 1: { halign: "right", fontStyle: "bold" } },
    theme: "plain",
  });

  const y1 = (pdf as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y0 + 30;
  const note = [
    f.causale ? `Causale: ${f.causale}` : "",
    f.cig ? `CIG: ${f.cig}` : "",
    f.cup ? `CUP: ${f.cup}` : "",
    f.iban ? `IBAN: ${f.iban}` : "",
    f.data_scadenza_pagamento ? `Scadenza pagamento: ${pdfDate(f.data_scadenza_pagamento)}` : "",
  ].filter(Boolean);
  pdf.setFontSize(9);
  let y = y1 + 8;
  for (const n of note) {
    for (const riga of pdf.splitTextToSize(n, 180) as string[]) {
      if (y > 285) { pdf.addPage(); y = 18; }
      pdf.text(riga, 14, y);
      y += 4.5;
    }
  }
  return pdf.output("blob");
}

/** PDF da associare alla fattura: l'allegato del fornitore se c'è, altrimenti la copia generata. */
export function pdfFattura(xml: string, f: FatturaParsed): PdfFattura {
  const base = nomeSicuro(`${f.fornitore_denominazione}_${f.numero_doc}`).slice(0, 80);
  const allegato = pdfAllegatiXml(xml)[0];
  if (allegato) {
    const copia = new Uint8Array(allegato.dati.length);
    copia.set(allegato.dati);
    return { blob: new Blob([copia.buffer], { type: "application/pdf" }), nome: nomeSicuro(allegato.nome), originale: true };
  }
  return { blob: generaPdfDaXml(xml, f), nome: `${base}.pdf`, originale: false };
}
