<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Registro delle modifiche — GAL OS (edizione per singolo GAL)

Le versioni seguono il [versionamento semantico](https://semver.org/lang/it/).

## [Non rilasciato]

### Aggiunto
- **Strategia (SSL) e monitoraggio**: il menu "Bandi" diventa "Strategia e bandi" con la nuova pagina
  "Strategia (SSL)". Si importa il piano finanziario da Excel (fogli «Strategia» e «Dati»), si correggono le
  righe e si approva la versione (con atto e data; la precedente diventa «superata»). Il monitoraggio mostra per
  ogni azione programmato, messo a bando, concesso, pagato ai beneficiari, ancora da bandire ed economie; per il
  sottointervento B le spese eleggibili rendicontate sulla misura indicata. Esportazione del piano e del
  monitoraggio in Excel. Bandi e schemi si collegano all'azione (scelta esplicita o automatica dal codice
  intervento, es. SRD01); quelli non collegati sono segnalati. Script `supabase/aggiornamenti/2026-12-strategia-ssl.sql`.
- **Fatture ricevute da Fatturazione CGN** (solo lettura): "Importa da CGN" nello scadenzario legge le
  fatture passive e le inserisce con XML e PDF (allegato del fornitore o copia generata dall'XML).
  Ponte lato server in `server/cgnProxy.ts` (Cloudflare Pages Function `functions/api/cgn` e dev server):
  passano solo le letture del ciclo passivo; emissione, webhook e acquisti sono bloccati.
- **Importa file XML** nello scadenzario: più fatture insieme (.xml, firmate .p7m, archivi .zip) con lo stesso
  percorso dell'importazione CGN (PDF generato, regole del fornitore, nessun doppione).
- **Rendiconta** dalla scadenza: crea il giustificativo con XML, PDF, contabile, pagamento e imputazione.
- **Regole fornitori**: le scelte di imputazione di un fornitore si memorizzano e si applicano da sole.
- Pagamento registrato nello scadenzario → riportato nei pagamenti del giustificativo, con richiesta
  della distinta del bonifico.
- "Allinea con i giustificativi" (amministratore): i giustificativi già caricati entrano nello scadenzario come pagati.
- Impostazioni → Fatturazione CGN: tutte le credenziali CGN (ApiKey, codice fiscale, Subscription-Key, client id/secret facoltativi, ambiente), con verifica; nessuna variabile da impostare sul server.

- **Schemi di bando da Word**: "Importa da Word" legge i bandi .docx (anche in ZIP, con gli allegati) e crea lo
  schema con tipologia, azione, dotazione, de minimis, aliquota e limiti di spesa letti dal testo; documenti allegati
  allo schema e passaggio 1 già avviato.
- **Check list dell'iter**: ogni passaggio dei 9 del flusso SRG06 ha le sue voci da confermare (chi e quando); il
  passaggio si avvia e si completa da solo con le conferme.

### Database
- `supabase/aggiornamenti/2026-12-fatture-cgn.sql`: origine delle scadenze (CUP/CIG obbligatori solo per
  quelle inserite a mano), riferimenti CGN, tabelle `gal_regole_fornitore` e `gal_integrazione_cgn`.
- `supabase/aggiornamenti/2026-12-schemi-bando-import.sql`: dati del bando importato e check list dei passaggi.

## [5.0.0] — 2026-10-26

Prima versione dell'**edizione per singolo GAL**, derivata da GAL OS 4.0 (multi-GAL) e da
GAL Smart Local 1.1. Modifiche apportate da Andrea Fantini.

### Cambiato
- **Un database Supabase per ogni GAL**: eliminati la gestione di più GAL, il cambio di GAL e gli
  amministratori globali. Il database accetta una sola anagrafica di GAL.
- **Utenti su invito** dalla dashboard Supabase; attivazione, ruolo e funzione dall'app; pagina
  "Imposta password" per inviti e recupero; "Password dimenticata?" nella pagina di accesso.
- Sessione verificata con Supabase a ogni avvio (il ruolo non viene più letto dal browser).
- Pagine caricate su richiesta: primo caricamento molto più leggero.
- Messaggi di errore in italiano comprensibile in tutta l'applicazione.

### Aggiunto
- Schema del database **completo** e rieseguibile (`supabase/schema.sql`) con Row Level Security
  basata sul profilo attivo, archivio file privato e regole di contenuto (CUP/CIG, mandato e
  fascicolo unici).
- Prova automatica dello schema e delle regole (`npm run test:db`) e Continuous Integration.
- Note legali AGPL (avviso di attribuzione, versione, link al codice) e pagina *Copyright e licenza*.
- File per il riuso secondo le Linee guida AgID: `LICENSE`, `TERMINI-AGGIUNTIVI.md`,
  `publiccode.yml`, `REUSE.toml`, `SECURITY.md`, `security.txt`, intestazioni SPDX.
- Intestazioni di sicurezza per Cloudflare Pages (`public/_headers`).
- Registro di catalogazione ed esportazione in Excel (dalla versione locale).
- Allegati delle pratiche dell'Agenda inclusi nel backup.

### Corretto
- Il registro attività non veniva salvato (tabella inesistente `gal_audit_events`).
- I pagamenti delle domande di sostegno non venivano salvati (`gal_pagamenti_bandi`).
- Il backup non esportava i pagamenti delle domande e troncava le tabelle a 1000 righe.
- Dipendenze vulnerabili (jsPDF, dompurify, SheetJS).

### Rimosso
- Ricerca globale legata a Tauri (non funzionante), librerie non usate (zod, react-hook-form),
  caratteri caricati da Google Fonts.
