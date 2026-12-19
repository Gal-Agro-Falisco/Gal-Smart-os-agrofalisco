// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Andrea Fantini
// Termini aggiuntivi (AGPL-3.0, sezione 7): vedi TERMINI-AGGIUNTIVI.md
//
// Cloudflare Pages Function: /api/cgn/* → Fatturazione CGN, solo lettura delle fatture ricevute.
// Le credenziali si impostano in Cloudflare → Settings → Variables and Secrets (vedi .env.example).
import { gestisciCgn, type CgnEnv } from "../../../server/cgnProxy";

export const onRequest = (context: { request: Request; env: CgnEnv }): Promise<Response> =>
  gestisciCgn(context.request, context.env);
