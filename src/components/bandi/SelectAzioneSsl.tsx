// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Scelta dell'azione della strategia (SSL approvata) a cui imputare un bando o uno schema di bando.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import type { AzioneSsl } from "../../types";

type Voce = Pick<AzioneSsl, "codice_azione" | "codice_intervento" | "descrizione" | "sottointervento">;

/** Azioni del sottointervento A della strategia approvata (lista vuota se non c'è). */
export function useAzioniSsl(): Voce[] {
  const [azioni, setAzioni] = useState<Voce[]>([]);
  useEffect(() => {
    let attivo = true;
    (async () => {
      const { data: v, error } = await supabase.from("gal_ssl_versioni").select("id").eq("stato", "approvata").maybeSingle();
      if (error || !v) { if (error) console.error(error); return; }
      const { data, error: e2 } = await supabase.from("gal_ssl_azioni")
        .select("codice_azione, codice_intervento, descrizione, sottointervento").eq("versione_id", v.id).eq("sottointervento", "A").order("ordine");
      if (e2) { console.error(e2); return; }
      if (attivo) setAzioni((data ?? []) as Voce[]);
    })();
    return () => { attivo = false; };
  }, []);
  return azioni;
}

export default function SelectAzioneSsl({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const azioni = useAzioniSsl();
  return (
    <div>
      <label className="label">Azione della strategia (SSL)</label>
      <select className="input" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">— Automatica dal codice intervento —</option>
        {azioni.map((a) => (
          <option key={a.codice_azione} value={a.codice_azione}>
            {a.codice_azione}{a.codice_intervento ? ` · ${a.codice_intervento}` : ""} — {(a.descrizione ?? "").slice(0, 60)}
          </option>
        ))}
        {value && !azioni.some((a) => a.codice_azione === value) && <option value={value}>{value} (non presente nella strategia approvata)</option>}
      </select>
    </div>
  );
}
