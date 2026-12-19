// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Importazione degli schemi di bando da Word (.docx) o archivi ZIP: per ogni bando si crea lo
// schema con i 9 passaggi dell'iter, i dati letti dal testo e i documenti allegati.
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, FileText, FileUp, Loader2, Paperclip, Upload, XCircle } from "lucide-react";
import Modal from "../ui/Modal";
import { supabase } from "../../lib/supabase";
import { formatCurrency, logAudit, messaggioErrore } from "../../lib/utils";
import { oggiISO } from "../../lib/scadenze";
import { BUCKET_DOCUMENTI } from "../../constants";
import { leggiFileBandi, nomeFileSicuro, type BandoLetto, type FileBando } from "../../lib/bandoWord";
import { useAuthStore } from "../../stores/auth";
import { useGalStore } from "../../stores/gal";

interface Props {
  open: boolean;
  onClose: () => void;
  onImportati: () => void;
}

interface Esistente { id: string; titolo: string; tipologia_intervento: string | null; file_origine: string | null }

type Esito = { stato: "in_corso" | "ok" | "errore"; msg?: string; id?: string };

const TIPI: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  odt: "application/vnd.oasis.opendocument.text",
};

function blobDi(f: FileBando): Blob {
  const copia = new Uint8Array(f.bytes.length);
  copia.set(f.bytes);
  const est = f.nome.split(".").pop()?.toLowerCase() ?? "";
  return new Blob([copia.buffer], { type: TIPI[est] ?? "application/octet-stream" });
}

async function carica(cartella: string, f: FileBando): Promise<void> {
  const { error } = await supabase.storage.from(BUCKET_DOCUMENTI)
    .upload(`${cartella}/${nomeFileSicuro(f.nome)}`, blobDi(f), { upsert: true });
  if (error) throw error;
}

const duplicato = (elenco: Esistente[], b: BandoLetto) => elenco.find((e) =>
  (e.file_origine && e.file_origine === b.file.nome)
  || (e.tipologia_intervento && e.tipologia_intervento === b.dati.tipologia && e.titolo === b.dati.titolo));

export default function ImportaBandiModal({ open, onClose, onImportati }: Props) {
  const user = useAuthStore((s) => s.user);
  const currentGal = useGalStore((s) => s.currentGal);
  const inputRef = useRef<HTMLInputElement>(null);
  const [bandi, setBandi] = useState<BandoLetto[]>([]);
  const [senzaBando, setSenzaBando] = useState<{ file: FileBando; destinazione: string }[]>([]);
  const [scartati, setScartati] = useState<string[]>([]);
  const [scelti, setScelti] = useState<Set<string>>(new Set());
  const [esistenti, setEsistenti] = useState<Esistente[]>([]);
  const [esiti, setEsiti] = useState<Record<string, Esito>>({});
  const [lettura, setLettura] = useState(false);
  const [importando, setImportando] = useState(false);
  const [trascina, setTrascina] = useState(false);

  async function aggiungi(files: File[]) {
    if (!files.length) return;
    setLettura(true);
    try {
      const [r, ex] = await Promise.all([
        leggiFileBandi(files),
        supabase.from("gal_schemi_bando").select("id, titolo, tipologia_intervento, file_origine"),
      ]);
      if (ex.error) throw ex.error;
      const elenco = (ex.data ?? []) as Esistente[];
      setEsistenti(elenco);
      const base = bandi.length;
      const nuovi = r.bandi.map((b, i) => ({ ...b, chiave: `${base + i}:${b.file.nome}` }));
      setBandi((x) => [...x, ...nuovi]);
      setSenzaBando((x) => [...x, ...r.senzaBando.map((file) => ({ file, destinazione: "" }))]);
      setScartati((x) => [...x, ...r.scartati]);
      setScelti((s) => {
        const n = new Set(s);
        nuovi.forEach((b) => { if (!duplicato(elenco, b)) n.add(b.chiave); });
        return n;
      });
      if (!r.bandi.length) toast.error("Nessun bando riconosciuto: serve il documento Word del bando (con «Tipologia di intervento» nell'intestazione)");
    } catch (err) {
      console.error(err);
      toast.error(messaggioErrore(err, "Lettura dei file non riuscita"));
    } finally {
      setLettura(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function modifica(chiave: string, patch: Partial<BandoLetto["dati"]>) {
    setBandi((x) => x.map((b) => (b.chiave === chiave ? { ...b, dati: { ...b.dati, ...patch } } : b)));
  }

  function svuota() {
    setBandi([]); setSenzaBando([]); setScartati([]); setScelti(new Set()); setEsiti({});
  }

  async function importaUno(b: BandoLetto): Promise<string> {
    const d = b.dati;
    const { data, error } = await supabase.rpc("gal_crea_schema_bando", {
      p_titolo: d.titolo.trim(),
      p_intervento: d.intervento,
      p_sottointervento: d.sottointervento ?? "",
      p_azione: d.azione ?? "",
      p_descrizione: d.descrizione ?? "",
      p_dotazione: d.dotazione || 0,
      p_de_minimis: d.deMinimis,
    });
    if (error || !data) throw error ?? new Error("Schema non creato");
    const id = String(data);

    const note = [
      `Importato da «${b.file.nome}»${d.versione ? ` (${d.versione})` : ""} il ${oggiISO().split("-").reverse().join("/")}.`,
      ...(d.sostegno.length ? ["", "Sostegno previsto dal bando:", ...d.sostegno] : []),
    ].join("\n");
    const { error: eUp } = await supabase.from("gal_schemi_bando").update({
      tipologia_intervento: d.tipologia,
      aliquota_sostegno: d.aliquota,
      spesa_minima: d.spesaMinima,
      spesa_massima: d.spesaMassima,
      file_origine: b.file.nome,
      note,
    }).eq("id", id);
    if (eUp) throw eUp;

    // Documenti: bando e allegati tra i documenti generali; il testo anche nel passaggio 1 (bozza)
    const extra = senzaBando.filter((s) => s.destinazione === b.chiave).map((s) => s.file);
    await carica(`schemi_bando/${id}/generale`, b.file);
    await carica(`schemi_bando/${id}/fase-1`, b.file);
    for (const a of [...b.allegati, ...extra]) await carica(`schemi_bando/${id}/generale`, a);

    // Passaggio 1 avviato: la bozza del bando è già predisposta
    const { error: eF } = await supabase.from("gal_schemi_bando_fasi").update({
      stato: "in_corso",
      data_avvio: oggiISO(),
      checklist: { bozza: { fatto: true, da: user?.nome_completo ?? null, il: oggiISO() } },
    }).eq("schema_id", id).eq("numero", 1);
    if (eF) throw eF;

    if (currentGal && user) {
      await logAudit({ galId: currentGal.id, userId: user.id, username: user.nome_completo, azione: "CREATE", entita: "schema_bando", entitaId: id, descrizione: `Importato schema di bando: ${d.titolo}` });
    }
    return id;
  }

  async function importa() {
    const daFare = bandi.filter((b) => scelti.has(b.chiave) && esiti[b.chiave]?.stato !== "ok");
    if (!daFare.length) { toast.error("Seleziona almeno un bando"); return; }
    if (daFare.some((b) => !b.dati.titolo.trim())) { toast.error("Ogni bando deve avere un titolo"); return; }
    setImportando(true);
    let ok = 0;
    for (const b of daFare) {
      setEsiti((e) => ({ ...e, [b.chiave]: { stato: "in_corso" } }));
      try {
        const id = await importaUno(b);
        ok++;
        setEsiti((e) => ({ ...e, [b.chiave]: { stato: "ok", id } }));
      } catch (err) {
        console.error(err);
        setEsiti((e) => ({ ...e, [b.chiave]: { stato: "errore", msg: messaggioErrore(err, "Importazione non riuscita") } }));
      }
    }
    setImportando(false);
    setScelti(new Set());
    if (ok) {
      toast.success(ok === 1 ? "1 schema di bando importato" : `${ok} schemi di bando importati`);
      onImportati();
    }
  }

  const nScelti = bandi.filter((b) => scelti.has(b.chiave) && esiti[b.chiave]?.stato !== "ok").length;

  return (
    <Modal open={open} onClose={() => { if (!importando) onClose(); }} title="Importa schemi di bando da Word" size="xl">
      <div className="space-y-4">
        <p className="text-sm text-gray-600">
          Scegli i documenti Word dei bandi (<strong>.docx</strong>) o gli archivi <strong>.zip</strong> che li contengono, anche
          insieme agli allegati. Per ogni bando viene creato lo schema con i 9 passaggi dell'iter: tipologia, azione, dotazione,
          regime de minimis, aliquota e limiti di spesa sono letti dal testo e puoi correggerli prima di importare.
          Il bando e i suoi allegati finiscono tra i documenti dello schema.
        </p>

        <div
          className={`border-2 border-dashed rounded-lg p-5 text-center transition-colors ${trascina ? "border-primary-500 bg-primary-50" : "border-gray-300"}`}
          onDragOver={(e) => { e.preventDefault(); setTrascina(true); }}
          onDragLeave={() => setTrascina(false)}
          onDrop={(e) => { e.preventDefault(); setTrascina(false); if (!importando) void aggiungi(Array.from(e.dataTransfer.files)); }}
        >
          <Upload size={26} className="mx-auto text-gray-400" aria-hidden="true" />
          <p className="text-sm text-gray-600 mt-2">Trascina qui i file oppure</p>
          <button type="button" className="btn-secondary mt-2" onClick={() => inputRef.current?.click()} disabled={lettura || importando}>
            {lettura ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <FileUp size={16} aria-hidden="true" />} Scegli i file
          </button>
          <input ref={inputRef} type="file" multiple accept=".docx,.zip,.doc,.pdf,.xlsx,.odt" className="hidden" aria-label="Documenti dei bandi"
            onChange={(e) => void aggiungi(Array.from(e.target.files ?? []))} />
        </div>

        {bandi.length > 0 && (
          <ul className="space-y-3 max-h-[50vh] overflow-auto pr-1">
            {bandi.map((b) => {
              const d = b.dati;
              const esito = esiti[b.chiave];
              const dup = duplicato(esistenti, b);
              const bloccato = importando || esito?.stato === "ok";
              return (
                <li key={b.chiave} className="border rounded-lg p-3 space-y-2">
                  <div className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" aria-label={`Importa ${d.titolo}`} disabled={bloccato}
                      checked={scelti.has(b.chiave)}
                      onChange={(e) => setScelti((s) => { const n = new Set(s); if (e.target.checked) n.add(b.chiave); else n.delete(b.chiave); return n; })} />
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="text-xs text-gray-500 flex items-center gap-1 break-all"><FileText size={12} aria-hidden="true" />{b.file.nome}</div>
                      <input className="input font-medium" value={d.titolo} disabled={bloccato} aria-label="Titolo dello schema"
                        onChange={(e) => modifica(b.chiave, { titolo: e.target.value })} />
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-sm">
                        <label className="space-y-0.5"><span className="text-xs text-gray-500">Intervento</span>
                          <input className="input" value={`${d.intervento}${d.sottointervento ? ` – ${d.sottointervento}` : ""}`} disabled /></label>
                        <label className="space-y-0.5"><span className="text-xs text-gray-500">Azione</span>
                          <input className="input" value={d.azione ?? ""} disabled={bloccato} onChange={(e) => modifica(b.chiave, { azione: e.target.value || null })} /></label>
                        <label className="space-y-0.5"><span className="text-xs text-gray-500">Dotazione (€)</span>
                          <input className="input text-right" type="number" min={0} step="0.01" value={d.dotazione || ""} disabled={bloccato}
                            onChange={(e) => modifica(b.chiave, { dotazione: Number(e.target.value) || 0 })} /></label>
                        <label className="space-y-0.5"><span className="text-xs text-gray-500">Aliquota (%)</span>
                          <input className="input text-right" type="number" min={0} max={100} value={d.aliquota ?? ""} disabled={bloccato}
                            onChange={(e) => modifica(b.chiave, { aliquota: e.target.value === "" ? null : Math.min(100, Math.max(0, Number(e.target.value))) })} /></label>
                        <label className="flex items-center gap-2 pt-5">
                          <input type="checkbox" checked={d.deMinimis} disabled={bloccato} onChange={(e) => modifica(b.chiave, { deMinimis: e.target.checked })} />
                          <span className="text-sm">De minimis</span>
                        </label>
                      </div>
                      <div className="text-xs text-gray-600 flex flex-wrap gap-x-4 gap-y-1">
                        {(d.spesaMinima || d.spesaMassima) && (
                          <span>Spesa ammissibile: {d.spesaMinima ? `da ${formatCurrency(d.spesaMinima)}` : ""} {d.spesaMassima ? `fino a ${formatCurrency(d.spesaMassima)}` : ""}</span>
                        )}
                        {d.sostegno.length > 0 && <span>Intensità/premio del sostegno: riportati nelle note</span>}
                        <span className="flex items-center gap-1"><Paperclip size={12} aria-hidden="true" />{b.allegati.length} allegati</span>
                      </div>
                      {b.allegati.length > 0 && (
                        <details className="text-xs text-gray-500">
                          <summary className="cursor-pointer">Allegati collegati</summary>
                          <ul className="list-disc pl-5 mt-1">{b.allegati.map((a, i) => <li key={i} className="break-all">{a.nome}</li>)}</ul>
                        </details>
                      )}
                      {dup && !esito && (
                        <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle size={12} aria-hidden="true" />Esiste già uno schema per questo bando («{dup.titolo}»): selezionalo solo se vuoi crearne un altro.</p>
                      )}
                      {esito?.stato === "in_corso" && <p className="text-xs text-gray-500 flex items-center gap-1"><Loader2 size={12} className="animate-spin" aria-hidden="true" />Importazione…</p>}
                      {esito?.stato === "ok" && <p className="text-xs text-green-700 flex items-center gap-1"><CheckCircle2 size={12} aria-hidden="true" />Importato — <Link className="underline" to={`/schemi-bando/${esito.id}`}>apri lo schema</Link></p>}
                      {esito?.stato === "errore" && <p className="text-xs text-red-600 flex items-center gap-1"><XCircle size={12} aria-hidden="true" />{esito.msg}</p>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {senzaBando.length > 0 && (
          <div className="border rounded-lg p-3 space-y-2">
            <p className="text-sm font-medium text-gray-800">Documenti da abbinare a un bando</p>
            {senzaBando.map((s, i) => (
              <div key={i} className="flex items-center gap-2 text-sm flex-wrap">
                <span className="flex-1 min-w-0 break-all text-gray-700">{s.file.nome}</span>
                <select className="input w-auto" value={s.destinazione} disabled={importando} aria-label={`Bando per ${s.file.nome}`}
                  onChange={(e) => setSenzaBando((x) => x.map((y, j) => (j === i ? { ...y, destinazione: e.target.value } : y)))}>
                  <option value="">Non importare</option>
                  {bandi.map((b) => <option key={b.chiave} value={b.chiave}>{b.dati.tipologia ?? b.dati.titolo.slice(0, 40)}</option>)}
                </select>
              </div>
            ))}
          </div>
        )}

        {scartati.length > 0 && (
          <details className="text-xs text-gray-500">
            <summary>{scartati.length} file ignorati (formato non previsto)</summary>
            <ul className="mt-1 list-disc pl-5">{scartati.map((s, i) => <li key={i} className="break-all">{s}</li>)}</ul>
          </details>
        )}

        <div className="flex justify-between gap-2 pt-2 border-t">
          <button className="btn-secondary" onClick={svuota} disabled={importando || !bandi.length}>Svuota elenco</button>
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onClose} disabled={importando}>Chiudi</button>
            <button className="btn-primary" onClick={importa} disabled={importando || !nScelti}>
              {importando ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Upload size={16} aria-hidden="true" />} Importa {nScelti === 1 ? "1 schema" : `${nScelti} schemi`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
