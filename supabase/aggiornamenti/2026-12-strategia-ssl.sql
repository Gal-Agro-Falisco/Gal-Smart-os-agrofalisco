-- SPDX-License-Identifier: AGPL-3.0-or-later
-- SPDX-FileCopyrightText: 2026 Andrea Fantini
-- Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
--
-- Aggiornamento dicembre 2026 — da eseguire una volta nella SQL Editor dei GAL già installati.
-- Aggiunge la sezione "Strategia (SSL)": piano finanziario approvato e monitoraggio dell'avanzamento.
-- Si può rieseguire senza problemi.

-- Strategia di Sviluppo Locale (SSL): piano finanziario approvato e sue rimodulazioni.
-- Una sola versione "approvata" alla volta: è quella su cui si misura l'avanzamento.
CREATE TABLE IF NOT EXISTS gal_ssl_versioni (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gal_id             uuid NOT NULL DEFAULT gal_id_unico() REFERENCES gal_gal(id) ON DELETE CASCADE,
  titolo             text NOT NULL,
  stato              text NOT NULL DEFAULT 'bozza' CHECK (stato IN ('bozza', 'approvata', 'superata')),
  data_approvazione  date,
  atto_approvazione  text,
  perc_feasr         numeric(5,2) NOT NULL DEFAULT 40.70 CHECK (perc_feasr >= 0 AND perc_feasr <= 100),
  note               text,
  created_at         timestamptz DEFAULT now(),
  updated_at         timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS gal_ssl_una_approvata ON gal_ssl_versioni ((true)) WHERE stato = 'approvata';

-- Righe del piano finanziario. "codice_azione" è la chiave stabile (es. A.O1, A.S1, A.C1, B1, B2)
-- usata per collegare bandi e schemi; "codice_intervento" è il codice CSR (es. SRD01).
CREATE TABLE IF NOT EXISTS gal_ssl_azioni (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gal_id                   uuid NOT NULL DEFAULT gal_id_unico() REFERENCES gal_gal(id) ON DELETE CASCADE,
  versione_id              uuid NOT NULL REFERENCES gal_ssl_versioni(id) ON DELETE CASCADE,
  ordine                   integer NOT NULL DEFAULT 0,
  sottointervento          text NOT NULL CHECK (sottointervento IN ('A', 'B')),
  tipo_azione              text NOT NULL CHECK (tipo_azione IN ('ordinaria', 'specifica', 'cooperazione', 'gestione', 'animazione')),
  codice_azione            text NOT NULL,
  etichetta                text,
  codice_intervento        text,
  descrizione              text,
  costo_totale             numeric(14,2) NOT NULL DEFAULT 0 CHECK (costo_totale >= 0),
  spesa_pubblica           numeric(14,2) NOT NULL DEFAULT 0 CHECK (spesa_pubblica >= 0),
  quota_feasr              numeric(14,2) NOT NULL DEFAULT 0 CHECK (quota_feasr >= 0),
  -- Solo sottointervento B: misura della rendicontazione (es. "19.4" o "19.4.1") da cui leggere le spese
  misura_rendicontazione   text,
  note                     text,
  created_at               timestamptz DEFAULT now(),
  updated_at               timestamptz DEFAULT now(),
  CONSTRAINT ssl_spesa_entro_costo CHECK (spesa_pubblica <= costo_totale + 0.01)
);
CREATE UNIQUE INDEX IF NOT EXISTS gal_ssl_azione_unica ON gal_ssl_azioni (versione_id, upper(codice_azione));
CREATE INDEX IF NOT EXISTS idx_ssl_azioni_versione ON gal_ssl_azioni(versione_id);

-- Collegamento di bandi e schemi di bando all'azione della strategia
ALTER TABLE gal_bandi ADD COLUMN IF NOT EXISTS azione_ssl text;
ALTER TABLE gal_bandi ADD COLUMN IF NOT EXISTS tipologia_intervento text;
ALTER TABLE gal_schemi_bando ADD COLUMN IF NOT EXISTS azione_ssl text;

-- Approva una versione della strategia: la precedente approvata diventa "superata" (tutto o niente)
CREATE OR REPLACE FUNCTION gal_approva_strategia(p_versione uuid, p_data date, p_atto text)
RETURNS void LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT gal_is_operatore() THEN
    RAISE EXCEPTION 'Operazione non consentita';
  END IF;
  UPDATE gal_ssl_versioni SET stato = 'superata' WHERE stato = 'approvata' AND id <> p_versione;
  UPDATE gal_ssl_versioni
     SET stato = 'approvata', data_approvazione = coalesce(p_data, current_date),
         atto_approvazione = coalesce(nullif(trim(p_atto), ''), atto_approvazione)
   WHERE id = p_versione;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Versione della strategia non trovata';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION gal_approva_strategia(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION gal_approva_strategia(uuid, date, text) TO authenticated;

DROP TRIGGER IF EXISTS gal_ssl_versioni_updated_at ON gal_ssl_versioni;
CREATE TRIGGER gal_ssl_versioni_updated_at BEFORE UPDATE ON gal_ssl_versioni
  FOR EACH ROW EXECUTE FUNCTION gal_aggiorna_updated_at();
DROP TRIGGER IF EXISTS gal_ssl_azioni_updated_at ON gal_ssl_azioni;
CREATE TRIGGER gal_ssl_azioni_updated_at BEFORE UPDATE ON gal_ssl_azioni
  FOR EACH ROW EXECUTE FUNCTION gal_aggiorna_updated_at();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gal_ssl_versioni', 'gal_ssl_azioni'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS lettura ON %I', t);
    EXECUTE format('DROP POLICY IF EXISTS inserimento ON %I', t);
    EXECUTE format('DROP POLICY IF EXISTS modifica ON %I', t);
    EXECUTE format('DROP POLICY IF EXISTS eliminazione ON %I', t);
    EXECUTE format('CREATE POLICY lettura ON %I FOR SELECT TO authenticated USING (gal_utente_attivo())', t);
    EXECUTE format('CREATE POLICY inserimento ON %I FOR INSERT TO authenticated WITH CHECK (gal_is_operatore())', t);
    EXECUTE format('CREATE POLICY modifica ON %I FOR UPDATE TO authenticated USING (gal_is_operatore()) WITH CHECK (gal_is_operatore())', t);
  END LOOP;
  CREATE POLICY eliminazione ON gal_ssl_versioni FOR DELETE TO authenticated USING (gal_is_admin());
  CREATE POLICY eliminazione ON gal_ssl_azioni FOR DELETE TO authenticated USING (gal_is_operatore());
END $$;

REVOKE ALL ON gal_ssl_versioni, gal_ssl_azioni FROM anon;
