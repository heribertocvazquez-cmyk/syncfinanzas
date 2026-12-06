-- SyncFinanzas — Corridas de validación SAT por metadata (pista #5).
-- Cómo aplicarlo: en Supabase, abra SQL Editor > New query, pegue TODO este
-- archivo y pulse Run. Puede ejecutarse dos veces sin duplicar nada.
-- Debe ejecutarse ANTES del despliegue que trae la validación SAT, junto a
-- add-invoices-sat-status.sql.
--
-- Qué agrega: dos tablas.
--   sat_validations: una fila por archivo de metadata subido (la corrida).
--     household_id, month (YYYY-MM), file_name, uploaded_at,
--     uploaded_by_profile_id, status ('pendiente' | 'confirmado'),
--     confirmed_at, confirmed_by_profile_id, counts (filas, coinciden,
--     canceladas, no_coinciden, sin_metadata, solo_sat), analysis_json
--     (el análisis generado, §7 de la especificación, guardado tal como se
--     mostró).
--   sat_metadata_rows: una fila por renglón de la metadata (solo los campos
--     extraídos: uuid, issuer_rfc, issuer_name, total, issued_date,
--     status ('Vigente' | 'Cancelado'), cancelled_at, efecto).
--     matched_invoice_id (NULO = solo en SAT, sin cruzar).
--     validation_id (la corrida a la que pertenece).
-- Qué NO se guarda: el archivo de metadata crudo (no hay columna para él:
--   se lee en el teléfono y solo viajan los campos extraídos, como el XML).
-- Seguridad: sin RLS que tocar (las tablas nacen con denegación total);
--   solo el servidor con service_role accede a la base.
CREATE TABLE IF NOT EXISTS public.sat_validations (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  household_id BIGINT NOT NULL,
  month TEXT NOT NULL,
  file_name TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  uploaded_by_profile_id BIGINT,
  status TEXT NOT NULL DEFAULT 'pendiente',
  confirmed_at TIMESTAMPTZ,
  confirmed_by_profile_id BIGINT,
  rows_count INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  vigente_count INTEGER NOT NULL DEFAULT 0,
  cancelada_count INTEGER NOT NULL DEFAULT 0,
  no_coincide_count INTEGER NOT NULL DEFAULT 0,
  sin_metadata_count INTEGER NOT NULL DEFAULT 0,
  solo_sat_count INTEGER NOT NULL DEFAULT 0,
  analysis_json JSONB
);
CREATE TABLE IF NOT EXISTS public.sat_metadata_rows (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  validation_id BIGINT NOT NULL REFERENCES public.sat_validations(id) ON DELETE CASCADE,
  household_id BIGINT NOT NULL,
  uuid TEXT NOT NULL,
  issuer_rfc TEXT NOT NULL,
  issuer_name TEXT,
  total DOUBLE PRECISION NOT NULL,
  issued_date DATE NOT NULL,
  status TEXT NOT NULL,
  cancelled_at DATE,
  efecto TEXT,
  matched_invoice_id BIGINT
);
CREATE INDEX IF NOT EXISTS sat_validations_household_month_idx
  ON public.sat_validations (household_id, month);
CREATE INDEX IF NOT EXISTS sat_metadata_rows_validation_idx
  ON public.sat_metadata_rows (validation_id);
