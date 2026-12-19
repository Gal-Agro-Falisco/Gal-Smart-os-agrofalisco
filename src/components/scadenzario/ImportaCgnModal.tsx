// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Importazione delle fatture RICEVUTE da Fatturazione CGN nello scadenzario pagamenti.
// Solo lettura: nessuna fattura viene emessa o modificata presso CGN.
import { useState } from "react";
import { subDays } from "date-fns";
import { toast } from "sonner";
import { CheckCircle2, CloudDownload, Loader2, Search, XCircle } from "lucide-react";
import Modal from "../ui/Modal";
import { supabase } from "../../lib/supabase";
import { formatCurrency, formatDate } from "../../lib/utils";
import { oggiISO, toISO } from "../../lib/scadenze";
import { caricaRegole } from "../../lib/rendicontazioneAuto";
import {
  chiaviGiaImportate, elencoRicevute, ErroreCgn, importaRicevuta, type EsitoImportazione, type FatturaRicevuta,
} from "../../lib/cgn";
import type { Fornitore, RegolaFornitore } from "../../types";

interface Props {
  open: boolean;
  galId: string;
  onClose: () => void;
  onImportate: () => void;
}

type Stato = EsitoImportazione | "errore" | "in_corso";

const ETICHETTA: Record<Stato, string> = {
  importata: "Importata", collegata: "Collegata a una scadenza esistente", gia_presente: "Già presente",
  errore: "Errore", in_corso: "Importazione…",
};

export default function ImportaCgnModal({ open, galId, onClose, onImportate }: Props) {
  const [dal, setDal] = useState(toISO(subDays(new Date(), 60)));
  const [al, setAl] = useState(oggiISO());
  const [cercando, setCercando] = useState(false);
  const [elenco, setElenco] = useState<FatturaRicevuta[] | null>(null);
  const [gia, setGia] = useState<Set<string>>(new Set());
  const [scelte, setScelte] = useState<Set<string>>(new Set());
  const [esiti, setEsiti] = useState<Record<string, { stato: Stato; msg?: string }>>({});
  const [importando, setImportando] = useState(false);

  const importabili = (elenco ?? []).filter((f) => !gia.has(f.chiave));

  async function cerca() {
    if (!dal || !al || dal > al) { toast.error("Indica un periodo valido"); return; }
    setCercando(true);
    setEsiti({});
    try {
      const [lista, chiavi] = await Promise.all([elencoRicevute(dal, al), chiaviGiaImportate()]);
      setElenco(lista);
      setGia(chiavi);
      setScelte(new Set(lista.filter((f) => !chiavi.has(f.chiave)).map((f) => f.chiave)));
      if (!lista.length) toast.info("Nessuna fattura ricevuta nel periodo");
    } catch (err) {
      console.error(err);
      toast.error(err instanceof ErroreCgn ? err.message : "Lettura delle fatture da CGN non riuscita");
    } finally {
      setCercando(false);
    }
  }

  async function importa() {
    if (!elenco) return;
    const daFare = elenco.filter((f) => scelte.has(f.chiave));
    if (!daFare.length) { toast.error("Seleziona almeno una fattura"); return; }
    setImportando(true);
    let fornitori: Fornitore[] = [];
    let regole: RegolaFornitore[] = [];
    try {
      const fRes = await supabase.from("gal_fornitori").select("*");
      if (fRes.error) throw fRes.error;
      fornitori = (fRes.data ?? []) as Fornitore[];
      regole = await caricaRegole();
    } catch (err) {
      console.error(err);
      toast.error("Impossibile leggere fornitori e regole. Hai eseguito l'aggiornamento del database?");
      setImportando(false);
      return;
    }
    let ok = 0;
    for (const f of daFare) {
      setEsiti((e) => ({ ...e, [f.chiave]: { stato: "in_corso" } }));
      try {
        const r = await importaRicevuta(f, { galId, fornitori, regole });
        if (r.esito !== "gia_presente") ok++;
        setEsiti((e) => ({ ...e, [f.chiave]: { stato: r.esito } }));
      } catch (err) {
        console.error(err);
        setEsiti((e) => ({ ...e, [f.chiave]: { stato: "errore", msg: err instanceof ErroreCgn ? err.message : "Importazione non riuscita" } }));
      }
    }
    setImportando(false);
    setScelte(new Set());
    try { setGia(await chiaviGiaImportate()); } catch (err) { console.error(err); }
    if (ok) {
      toast.success(`${ok} fatture importate nello scadenzario`);
      onImportate();
    }
  }

  return (
    <Modal open={open} onClose={() => { if (!importando) onClose(); }} title="Importa fatture ricevute da CGN" size="xl">
      <div className="space-y-4">
        <p className="text-sm text-gray-600">
          Legge le fatture <strong>ricevute</strong> dal cassetto di Fatturazione CGN (sola lettura) e le inserisce nello
          scadenzario con il file XML e il PDF. Non entrano nella rendicontazione finché non premi <em>Rendiconta</em> sulla scadenza.
        </p>
        <div className="flex items-end gap-3 flex-wrap">
          <div><label className="label" htmlFor="cgn-dal">Ricevute dal</label><input id="cgn-dal" type="date" className="input" value={dal} onChange={(e) => setDal(e.target.value)} /></div>
          <div><label className="label" htmlFor="cgn-al">al</label><input id="cgn-al" type="date" className="input" value={al} onChange={(e) => setAl(e.target.value)} /></div>
          <button className="btn-secondary" onClick={cerca} disabled={cercando || importando}>
            {cercando ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />} Cerca
          </button>
        </div>

        {elenco && elenco.length > 0 && (
          <div className="border rounded-lg max-h-[50vh] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-gray-50">
                <tr>
                  <th className="table-header w-8">
                    <input type="checkbox" aria-label="Seleziona tutte" disabled={importando || !importabili.length}
                      checked={importabili.length > 0 && importabili.every((f) => scelte.has(f.chiave))}
                      onChange={(e) => setScelte(e.target.checked ? new Set(importabili.map((f) => f.chiave)) : new Set())} />
                  </th>
                  <th className="table-header text-left">Ricevuta</th>
                  <th className="table-header text-left">Fornitore</th>
                  <th className="table-header text-left">Documento</th>
                  <th className="table-header text-right">Totale</th>
                  <th className="table-header text-left">Esito</th>
                </tr>
              </thead>
              <tbody>
                {elenco.map((f) => {
                  const esito = esiti[f.chiave];
                  const presente = gia.has(f.chiave) && !esito;
                  return (
                    <tr key={f.chiave} className="border-t">
                      <td className="table-cell">
                        <input type="checkbox" aria-label={`Seleziona ${f.fornitore || f.sdi}`} disabled={presente || importando}
                          checked={scelte.has(f.chiave)}
                          onChange={(e) => setScelte((s) => { const n = new Set(s); if (e.target.checked) n.add(f.chiave); else n.delete(f.chiave); return n; })} />
                      </td>
                      <td className="table-cell whitespace-nowrap">{formatDate(f.dataRicezione || f.data)}</td>
                      <td className="table-cell">{f.fornitore || <span className="text-gray-400">(si legge dall'XML)</span>}<div className="text-xs text-gray-400">SdI {f.sdi || "—"}</div></td>
                      <td className="table-cell whitespace-nowrap">{f.numero ? `n. ${f.numero}` : "—"}{f.data ? <div className="text-xs text-gray-400">{formatDate(f.data)}</div> : null}</td>
                      <td className="table-cell text-right">{f.totale !== null ? formatCurrency(f.totale) : "—"}</td>
                      <td className="table-cell text-xs">
                        {presente && <span className="text-gray-500">Già nello scadenzario</span>}
                        {esito?.stato === "in_corso" && <span className="flex items-center gap-1 text-gray-500"><Loader2 size={12} className="animate-spin" />{ETICHETTA.in_corso}</span>}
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

        <div className="flex justify-end gap-2 pt-2 border-t">
          <button className="btn-secondary" onClick={onClose} disabled={importando}>Chiudi</button>
          <button className="btn-primary" onClick={importa} disabled={importando || !scelte.size}>
            {importando ? <Loader2 size={16} className="animate-spin" /> : <CloudDownload size={16} />} Importa selezionate ({scelte.size})
          </button>
        </div>
      </div>
    </Modal>
  );
}
