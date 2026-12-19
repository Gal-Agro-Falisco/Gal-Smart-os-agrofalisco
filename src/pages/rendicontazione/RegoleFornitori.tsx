// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Regole di rendicontazione per fornitore: nascono dal giustificativo ("Ricorda queste scelte")
// e si applicano da sole alle fatture successive dello stesso fornitore.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, Trash2, Wand2 } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useAuthStore, canWrite } from "../../stores/auth";
import { caricaRegole } from "../../lib/rendicontazioneAuto";
import ConfirmDialog from "../../components/ui/ConfirmDialog";
import type { Periodo, RegolaFornitore } from "../../types";

const ACCONTO: Record<string, string> = { i_acconto: "I Acconto", ii_acconto: "II Acconto", saldo: "Saldo" };

export default function RegoleFornitori() {
  const user = useAuthStore((s) => s.user);
  const write = canWrite(user);
  const [regole, setRegole] = useState<RegolaFornitore[]>([]);
  const [periodi, setPeriodi] = useState<Periodo[]>([]);
  const [loading, setLoading] = useState(true);
  const [errore, setErrore] = useState(false);
  const [daEliminare, setDaEliminare] = useState<RegolaFornitore | null>(null);

  async function load() {
    setLoading(true);
    try {
      setRegole(await caricaRegole());
      const { data, error } = await supabase.from("gal_periodi_ses").select("*");
      if (error) throw error;
      setPeriodi((data ?? []) as Periodo[]);
      setErrore(false);
    } catch (err) {
      console.error(err);
      setErrore(true);
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function attiva(r: RegolaFornitore, valore: boolean) {
    const { error } = await supabase.from("gal_regole_fornitore").update({ attiva: valore }).eq("id", r.id);
    if (error) { console.error(error); toast.error("Modifica non riuscita"); return; }
    toast.success(valore ? "Regola attivata" : "Regola disattivata");
    load();
  }

  async function elimina() {
    if (!daEliminare) return;
    const { error } = await supabase.from("gal_regole_fornitore").delete().eq("id", daEliminare.id);
    setDaEliminare(null);
    if (error) { console.error(error); toast.error("Eliminazione non riuscita"); return; }
    toast.success("Regola eliminata");
    load();
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2"><Wand2 size={20} className="text-violet-600" /> Regole fornitori</h1>
        <p className="text-sm text-gray-500">
          Come si imputano in automatico le fatture di ogni fornitore. Una regola si crea dal giustificativo, quando aggiungi
          una riga di imputazione con "Ricorda queste scelte": da quel momento le nuove fatture dello stesso fornitore
          vengono compilate da sole quando premi <em>Rendiconta</em> nello scadenzario.
        </p>
      </div>

      <div className="card overflow-x-auto">
        {loading ? (
          <div className="p-12 flex items-center justify-center gap-2 text-gray-400"><Loader2 className="animate-spin" size={18} /> Caricamento…</div>
        ) : errore ? (
          <div className="p-8 text-center text-amber-700">Esegui prima l'aggiornamento del database <code>2026-12-fatture-cgn.sql</code>.</div>
        ) : regole.length === 0 ? (
          <div className="p-12 text-center text-gray-400">Nessuna regola. Creane una dal dettaglio di un giustificativo.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200">
                <th className="table-header text-left">Fornitore</th>
                <th className="table-header text-left">Intervento / tipologia</th>
                <th className="table-header text-left">Capitolo / voce</th>
                <th className="table-header text-left">Categoria / misura</th>
                <th className="table-header text-left">Periodo / rata</th>
                <th className="table-header text-left">Stato</th>
                {write && <th className="table-header" />}
              </tr>
            </thead>
            <tbody>
              {regole.map((r) => (
                <tr key={r.id} className="border-b border-gray-100">
                  <td className="table-cell"><div className="font-medium">{r.denominazione || "—"}</div><div className="text-xs text-gray-400 font-mono">{r.partita_iva}</div></td>
                  <td className="table-cell">{r.intervento || "—"}<div className="text-xs text-gray-500">{r.tipologia_spesa}</div></td>
                  <td className="table-cell">{r.capitolo || "—"}<div className="text-xs text-gray-500">{r.voce}</div></td>
                  <td className="table-cell">{r.categoria_spesa?.replace(/_/g, " ") || "—"}<div className="text-xs text-gray-500">{[r.misura, r.sotto_misura].filter(Boolean).join(".")}</div></td>
                  <td className="table-cell">{periodi.find((p) => p.id === r.periodo_id)?.codice ?? "—"}<div className="text-xs text-gray-500">{r.tipo_acconto ? ACCONTO[r.tipo_acconto] ?? r.tipo_acconto : ""}</div></td>
                  <td className="table-cell">
                    {write ? (
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox" checked={r.attiva} onChange={(e) => attiva(r, e.target.checked)} /> {r.attiva ? "Attiva" : "Disattivata"}
                      </label>
                    ) : r.attiva ? "Attiva" : "Disattivata"}
                  </td>
                  {write && (
                    <td className="table-cell text-right">
                      <button className="p-1 text-red-400 hover:text-red-600" onClick={() => setDaEliminare(r)} aria-label={`Elimina la regola di ${r.denominazione ?? r.partita_iva}`}><Trash2 size={15} /></button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <ConfirmDialog open={!!daEliminare} title="Eliminare la regola?" danger confirmLabel="Elimina"
        message={`Le prossime fatture di ${daEliminare?.denominazione ?? daEliminare?.partita_iva ?? ""} non verranno più imputate in automatico. I giustificativi già compilati non cambiano.`}
        onConfirm={elimina} onCancel={() => setDaEliminare(null)} />
    </div>
  );
}
