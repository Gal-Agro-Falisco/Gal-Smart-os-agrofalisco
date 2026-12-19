-- SPDX-License-Identifier: AGPL-3.0-or-later
-- SPDX-FileCopyrightText: 2026 Andrea Fantini
-- Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
--
-- Aggiornamento dicembre 2026 — da eseguire una volta nella SQL Editor dei GAL già installati.
-- Fatture ricevute da Fatturazione CGN (solo lettura, nessun ciclo attivo), regole di
-- rendicontazione per fornitore, credenziali CGN del GAL. Si può rieseguire senza problemi.

-- ----------------------------------------------------------------------------
-- Origine della scadenza: inserita a mano, importata da CGN o ricostruita dai giustificativi.
-- CUP e CIG restano obbligatori per le scadenze inserite a mano; per quelle importate
-- possono mancare (la fattura del fornitore non sempre li riporta) e restano "da verificare".
ALTER TABLE gal_scadenze_pagamento ADD COLUMN IF NOT EXISTS origine text NOT NULL DEFAULT 'manuale';
ALTER TABLE gal_scadenze_pagamento ADD COLUMN IF NOT EXISTS sdi_identificativo text;
ALTER TABLE gal_scadenze_pagamento ADD COLUMN IF NOT EXISTS cgn_id_lotto text;
ALTER TABLE gal_scadenze_pagamento ADD COLUMN IF NOT EXISTS xml_path text;
ALTER TABLE gal_scadenze_pagamento ADD COLUMN IF NOT EXISTS xml_nome text;
ALTER TABLE gal_scadenze_pagamento DROP CONSTRAINT IF EXISTS scadenze_origine_valida;
ALTER TABLE gal_scadenze_pagamento ADD CONSTRAINT scadenze_origine_valida
  CHECK (origine IN ('manuale', 'cgn', 'xml', 'giustificativo'));
ALTER TABLE gal_scadenze_pagamento DROP CONSTRAINT IF EXISTS scadenze_cup_valorizzato;
ALTER TABLE gal_scadenze_pagamento ADD CONSTRAINT scadenze_cup_valorizzato
  CHECK (origine <> 'manuale' OR length(trim(cup)) > 0);
ALTER TABLE gal_scadenze_pagamento DROP CONSTRAINT IF EXISTS scadenze_cig_o_motivo;
ALTER TABLE gal_scadenze_pagamento ADD CONSTRAINT scadenze_cig_o_motivo CHECK (
  origine <> 'manuale'
  OR cig_esente AND length(coalesce(trim(cig_motivo_esenzione), '')) > 0
  OR NOT cig_esente AND length(coalesce(trim(cig), '')) > 0
);
-- Lo stesso lotto ricevuto non si importa due volte
CREATE UNIQUE INDEX IF NOT EXISTS gal_scadenze_lotto_cgn_unico
  ON gal_scadenze_pagamento (cgn_id_lotto) WHERE cgn_id_lotto IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_scadenze_giustificativo ON gal_scadenze_pagamento(giustificativo_id);

-- Regola di rendicontazione di un fornitore: come si imputano le sue fatture.
-- Si riconosce dalla partita IVA (o dal codice fiscale) scritta in fattura.
CREATE TABLE IF NOT EXISTS gal_regole_fornitore (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gal_id              uuid NOT NULL DEFAULT gal_id_unico() REFERENCES gal_gal(id) ON DELETE CASCADE,
  fornitore_id        uuid REFERENCES gal_fornitori(id) ON DELETE CASCADE,
  partita_iva         text,
  denominazione       text,
  voce_previsione_id  uuid REFERENCES gal_voci_previsione(id) ON DELETE SET NULL,
  intervento          text,
  tipologia_spesa     text,
  capitolo            text,
  voce                text,
  categoria_spesa     text,
  misura              text,
  sotto_misura        text,
  periodo_id          uuid REFERENCES gal_periodi_ses(id) ON DELETE SET NULL,
  tipo_acconto        text,
  attiva              boolean NOT NULL DEFAULT true,
  note                text,
  created_at          timestamptz DEFAULT now(),
  updated_at          timestamptz DEFAULT now(),
  CONSTRAINT regole_fornitore_chiave CHECK (fornitore_id IS NOT NULL OR length(trim(coalesce(partita_iva, ''))) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS gal_regole_fornitore_piva
  ON gal_regole_fornitore (upper(trim(partita_iva))) WHERE partita_iva IS NOT NULL;

-- Credenziali per Fatturazione CGN (una sola riga), inserite in Impostazioni.
-- Le usa il ponte /api/cgn sul server; le leggono solo admin e operatori, le modifica solo l'admin.
CREATE TABLE IF NOT EXISTS gal_integrazione_cgn (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gal_id          uuid NOT NULL DEFAULT gal_id_unico() REFERENCES gal_gal(id) ON DELETE CASCADE,
  api_key         text,
  codice_fiscale  text,
  created_at      timestamptz DEFAULT now(),
  updated_at      timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS gal_integrazione_cgn_una_riga ON gal_integrazione_cgn ((true));
INSERT INTO gal_integrazione_cgn (gal_id)
SELECT gal_id_unico() WHERE NOT EXISTS (SELECT 1 FROM gal_integrazione_cgn);
-- Dati del portale CGN (Subscription-Key obbligatoria; client id/secret solo se CGN li ha forniti)
ALTER TABLE gal_integrazione_cgn ADD COLUMN IF NOT EXISTS subscription_key text;
ALTER TABLE gal_integrazione_cgn ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE gal_integrazione_cgn ADD COLUMN IF NOT EXISTS client_secret text;
ALTER TABLE gal_integrazione_cgn ADD COLUMN IF NOT EXISTS base_url text;
ALTER TABLE gal_integrazione_cgn ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lettura ON gal_integrazione_cgn;
DROP POLICY IF EXISTS modifica ON gal_integrazione_cgn;
CREATE POLICY lettura ON gal_integrazione_cgn FOR SELECT TO authenticated USING (gal_is_operatore());
CREATE POLICY modifica ON gal_integrazione_cgn FOR UPDATE TO authenticated USING (gal_is_admin()) WITH CHECK (gal_is_admin());


-- Permessi delle regole: come gli altri dettagli (admin e operatori modificano ed eliminano)
ALTER TABLE gal_regole_fornitore ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lettura ON gal_regole_fornitore;
DROP POLICY IF EXISTS inserimento ON gal_regole_fornitore;
DROP POLICY IF EXISTS modifica ON gal_regole_fornitore;
DROP POLICY IF EXISTS eliminazione ON gal_regole_fornitore;
CREATE POLICY lettura ON gal_regole_fornitore FOR SELECT TO authenticated USING (gal_utente_attivo());
CREATE POLICY inserimento ON gal_regole_fornitore FOR INSERT TO authenticated WITH CHECK (gal_is_operatore());
CREATE POLICY modifica ON gal_regole_fornitore FOR UPDATE TO authenticated USING (gal_is_operatore()) WITH CHECK (gal_is_operatore());
CREATE POLICY eliminazione ON gal_regole_fornitore FOR DELETE TO authenticated USING (gal_is_operatore());
REVOKE ALL ON gal_regole_fornitore, gal_integrazione_cgn FROM anon;

DROP TRIGGER IF EXISTS gal_regole_fornitore_updated_at ON gal_regole_fornitore;
CREATE TRIGGER gal_regole_fornitore_updated_at BEFORE UPDATE ON gal_regole_fornitore
  FOR EACH ROW EXECUTE FUNCTION gal_aggiorna_updated_at();
DROP TRIGGER IF EXISTS gal_integrazione_cgn_updated_at ON gal_integrazione_cgn;
CREATE TRIGGER gal_integrazione_cgn_updated_at BEFORE UPDATE ON gal_integrazione_cgn
  FOR EACH ROW EXECUTE FUNCTION gal_aggiorna_updated_at();
