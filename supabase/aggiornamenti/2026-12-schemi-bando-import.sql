-- SPDX-License-Identifier: AGPL-3.0-or-later
-- SPDX-FileCopyrightText: 2026 Andrea Fantini
-- Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
--
-- Aggiornamento dicembre 2026 — da eseguire una volta nella SQL Editor dei GAL già installati
-- (dopo 2026-10-schemi-bando.sql). Importazione degli schemi di bando da Word e check list
-- dei 9 passaggi dell'iter. Si può rieseguire senza problemi.

-- Dati letti dal testo del bando (importazione da Word) e check list di ogni passaggio
ALTER TABLE gal_schemi_bando ADD COLUMN IF NOT EXISTS tipologia_intervento text;
ALTER TABLE gal_schemi_bando ADD COLUMN IF NOT EXISTS aliquota_sostegno numeric(5,2);
ALTER TABLE gal_schemi_bando ADD COLUMN IF NOT EXISTS spesa_minima numeric(14,2);
ALTER TABLE gal_schemi_bando ADD COLUMN IF NOT EXISTS spesa_massima numeric(14,2);
ALTER TABLE gal_schemi_bando ADD COLUMN IF NOT EXISTS file_origine text;
-- { "<voce>": { "fatto": true, "da": "Nome", "il": "2026-12-19" } }
ALTER TABLE gal_schemi_bando_fasi ADD COLUMN IF NOT EXISTS checklist jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE gal_schemi_bando DROP CONSTRAINT IF EXISTS schemi_aliquota_valida;
ALTER TABLE gal_schemi_bando ADD CONSTRAINT schemi_aliquota_valida
  CHECK (aliquota_sostegno IS NULL OR (aliquota_sostegno >= 0 AND aliquota_sostegno <= 100));
ALTER TABLE gal_schemi_bando_fasi DROP CONSTRAINT IF EXISTS schemi_fasi_checklist_oggetto;
ALTER TABLE gal_schemi_bando_fasi ADD CONSTRAINT schemi_fasi_checklist_oggetto
  CHECK (jsonb_typeof(checklist) = 'object');
