// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Importazione manuale e multipla di fatture ricevute (XML, XML firmati .p7m, archivi ZIP)
// nello scadenzario pagamenti: stesso percorso dell'importazione da CGN (XML + PDF, regole).
import { useRef, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, FileUp, Loader2, Upload, XCircle } from "lucide-react";
import Modal from "../ui/Modal";
import { formatCurrency, formatDate } from "../../lib/utils";
import { parseFatturaPA } from "../../lib/fatturaPA";
import { titoloDocumento } from "../../lib/fatturaPdf";
import {
  contestoImportazione, fileDaImportare, importaFileFattura, xmlDaBytes, ErroreImportazione,
  type EsitoImportazione, type FileFattura,
} from "../../lib/importaFatture";

interface Props {
  open: boolean;
  galId: string;
  onClose: () => void;
  onImportate: () => void;
}

interface Riga {
  chiave: string;
  file: FileFattura;
  leggibile: boolean;
  fornitore: string;
  documento: string;
  data: string;
  totale: number | null;
}

type Stato = EsitoImportazione | "errore" | "in_corso";

const ETICHETTA: Record<EsitoImportazione, string> = {
  importata: "Importata",
  collegata: "Completata una scadenza già presente",
  gia_presente: "Già nello scadenzario",
};

function anteprima(file: FileFattura, i: number): Riga {
  const base = { chiave: `${i}:${file.nome}`, file };
  try {
    const f = parseFatturaPA(xmlDaBytes(file.bytes));
    if (!f.numero_doc && !f.fornitore_denominazione) throw new Error("vuota");
    return {
      ...base, leggibile: true,
      fornitore: f.fornitore_denominazione || "—",
      documento: `${titoloDocumento(f.tipo_doc)} n. ${f.numero_doc || "—"}`,
      data: f.data_doc,
      totale: f.totale || null,
    };
  } catch {
    return { ...base, leggibile: false, fornitore: "", documento: "", data: "", totale: null };
  }
}

export default function ImportaXmlModal({ open, galId, onClose, onImportate }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [righe, setRighe] = useState<Riga[]>([]);
  const [scartati, setScartati] = useState<string[]>([]);
  const [scelte, setScelte] = useState<Set<string>>(new Set());
  const [esiti, setEsiti] = useState<Record<string, { stato: Stato; msg?: string }>>({});
  const [lettura, setLettura] = useState(false);
  const [importando, setImportando] = useState(false);
  const [trascina, setTrascina] = useState(false);

  const selezionabili = righe.filter((r) => r.leggibile && !esiti[r.chiave]);

  async function aggiungi(files: File[]) {
    if (!files.length) return;
    setLettura(true);
    try {
      const { fatture, scartati: sc } = await fileDaImportare(files);
      const nuove = fatture.map((f, i) => anteprima(f, righe.length + i));
      setRighe((r) => [...r, ...nuove]);
      setScartati((s) => [...s, ...sc]);
      setScelte((s) => { const n = new Set(s); nuove.filter((r) => r.leggibile).forEach((r) => n.add(r.chiave)); return n; });
      if (!fatture.length) toast.error("Nessun file di fattura (.xml o .p7m) tra quelli scelti");
    } catch (err) {
      console.error(err);
      toast.error("Lettura dei file non riuscita");
    } finally {
      setLettura(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function svuota() {
    setRighe([]); setScartati([]); setScelte(new Set()); setEsiti({});
  }

  async function importa() {
    const daFare = righe.filter((r) => scelte.has(r.chiave));
    if (!daFare.length) { toast.error("Seleziona almeno una fattura"); return; }
    setImportando(true);
    let ctx;
    try {
      ctx = await contestoImportazione(galId);
    } catch (err) {
      console.error(err);
      toast.error("Impossibile leggere fornitori e regole. Hai eseguito l'aggiornamento del database?");
      setImportando(false);
      return;
    }
    let ok = 0;
    for (const r of daFare) {
      setEsiti((e) => ({ ...e, [r.chiave]: { stato: "in_corso" } }));
      try {
        const esito = await importaFileFattura(r.file, ctx);
        if (esito.esito !== "gia_presente") ok++;
        setEsiti((e) => ({ ...e, [r.chiave]: { stato: esito.esito } }));
      } catch (err) {
        console.error(err);
        setEsiti((e) => ({ ...e, [r.chiave]: { stato: "errore", msg: err instanceof ErroreImportazione ? err.message : "Importazione non riuscita" } }));
      }
    }
    setImportando(false);
    setScelte(new Set());
    if (ok) {
      toast.success(`${ok} fatture inserite nello scadenzario`);
      onImportate();
    } else {
      toast.info("Nessuna nuova fattura inserita");
    }
  }

  return (
    <Modal open={open} onClose={() => { if (!importando) onClose(); }} title="Importa fatture da file XML" size="xl">
      <div className="space-y-4">
        <p className="text-sm text-gray-600">
          Scegli una o più fatture ricevute: file <strong>.xml</strong>, firmati <strong>.p7m</strong> oppure un archivio
          <strong> .zip</strong> che le contiene. Ogni fattura entra nello scadenzario con il file originale e il PDF
          (quello allegato dal fornitore oppure una copia generata dall'XML). Le fatture già presenti non vengono duplicate.
        </p>

        <div
          className={`border-2 border-dashed rounded-lg p-6 text-center transition-colors ${trascina ? "border-primary-500 bg-primary-50" : "border-gray-300"}`}
          onDragOver={(e) => { e.preventDefault(); setTrascina(true); }}
          onDragLeave={() => setTrascina(false)}
          onDrop={(e) => { e.preventDefault(); setTrascina(false); if (!importando) void aggiungi(Array.from(e.dataTransfer.files)); }}
        >
          <Upload size={28} className="mx-auto text-gray-400" />
          <p className="text-sm text-gray-600 mt-2">Trascina qui i file oppure</p>
          <button type="button" className="btn-secondary mt-2" onClick={() => inputRef.current?.click()} disabled={lettura || importando}>
            {lettura ? <Loader2 size={16} className="animate-spin" /> : <FileUp size={16} />} Scegli i file
          </button>
          <input ref={inputRef} type="file" multiple accept=".xml,.p7m,.zip" className="hidden" aria-label="File delle fatture"
            onChange={(e) => void aggiungi(Array.from(e.target.files ?? []))} />
        </div>

        {righe.length > 0 && (
          <div className="border rounded-lg max-h-[45vh] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-gray-50">
                <tr>
                  <th className="table-header w-8">
                    <input type="checkbox" aria-label="Seleziona tutte" disabled={importando || !selezionabili.length}
                      checked={selezionabili.length > 0 && selezionabili.every((r) => scelte.has(r.chiave))}
                      onChange={(e) => setScelte(e.target.checked ? new Set(selezionabili.map((r) => r.chiave)) : new Set())} />
                  </th>
                  <th className="table-header text-left">Fornitore</th>
                  <th className="table-header text-left">Documento</th>
                  <th className="table-header text-right">Totale</th>
                  <th className="table-header text-left">Esito</th>
                </tr>
              </thead>
              <tbody>
                {righe.map((r) => {
                  const esito = esiti[r.chiave];
                  return (
                    <tr key={r.chiave} className="border-t">
                      <td className="table-cell">
                        <input type="checkbox" aria-label={`Seleziona ${r.file.nome}`} disabled={!r.leggibile || !!esito || importando}
                          checked={scelte.has(r.chiave)}
                          onChange={(e) => setScelte((s) => { const n = new Set(s); if (e.target.checked) n.add(r.chiave); else n.delete(r.chiave); return n; })} />
                      </td>
                      <td className="table-cell">
                        {r.leggibile ? r.fornitore : <span className="text-red-600">File non leggibile come fattura</span>}
                        <div className="text-xs text-gray-400 break-all">{r.file.nome}</div>
                      </td>
                      <td className="table-cell whitespace-nowrap">{r.documento}{r.data ? <div className="text-xs text-gray-400">{formatDate(r.data)}</div> : null}</td>
                      <td className="table-cell text-right">{r.totale !== null ? formatCurrency(r.totale) : "—"}</td>
                      <td className="table-cell text-xs">
                        {esito?.stato === "in_corso" && <span className="flex items-center gap-1 text-gray-500"><Loader2 size={12} className="animate-spin" />Importazione…</span>}
                        {esito && esito.stato !== "in_corso" && esito.stato !== "errore" && <span className="flex items-center gap-1 text-green-700"><CheckCircle2 size={12} />{ETICHETTA[esito.stato]}</span>}
                        {esito?.stato === "errore" && <span className="flex items-center gap-1 text-red-600"><XCircle size={12} />{esito.msg}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {scartati.length > 0 && (
          <details className="text-xs text-gray-500">
            <summary>{scartati.length} file ignorati (non sono fatture .xml/.p7m o sono ricevute dello SdI)</summary>
            <ul className="mt-1 list-disc pl-5">{scartati.map((s, i) => <li key={i} className="break-all">{s}</li>)}</ul>
          </details>
        )}

        <div className="flex justify-between gap-2 pt-2 border-t">
          <button className="btn-secondary" onClick={svuota} disabled={importando || !righe.length}>Svuota elenco</button>
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onClose} disabled={importando}>Chiudi</button>
            <button className="btn-primary" onClick={importa} disabled={importando || !scelte.size}>
              {importando ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />} Importa selezionate ({scelte.size})
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
