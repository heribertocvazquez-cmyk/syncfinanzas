-- SyncFinanzas — Estado SAT en facturas (pista #5, validación por metadata).
-- Cómo aplicarlo: en Supabase, abra SQL Editor > New query, pegue TODO este
-- archivo y pulse Run. Puede ejecutarse dos veces sin duplicar nada.
-- Debe ejecutarse ANTES del despliegue que trae la validación SAT.
--
-- Qué agrega: cuatro columnas en invoices:
--   sat_status        TEXT — NULL = sin verificar; 'vigente' | 'cancelada' |
--     'sin_metadata' | 'no_coincide' (marca informativa de la última corrida)
--     o 'cancelada_confirmada' (la cancelada ya confirmada: sale del
--     acreditable; ver add-sat-validations.sql y §5.4 de la especificación).
--   sat_verified_at   TIMESTAMPTZ — cuándo se cruzó por última vez.
--   sat_cancelled_at  DATE — fecha de cancelación según la metadata (NULL si vigente).
--   sat_total         DOUBLE PRECISION — total según la metadata, para mostrar
--     el desacuerdo cuando no coincide con el total de la app.
-- Sin estas columnas la app sigue como hoy: la validación muestra
-- «Validación no disponible» y el acreditable no cambia.
--
-- Seguridad: sin RLS que tocar (la tabla ya lo tiene con denegación total);
-- solo el servidor con service_role accede a la base.
--
-- NO agregue estas columnas al esquema de Drizzle (server/src/schema.ts)
-- antes de correr este SQL: el servidor las lee por SQL directo hasta que
-- la migración esté aplicada en vivo, como se hizo con tax_rate e invoices.
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS sat_status TEXT,
  ADD COLUMN IF NOT EXISTS sat_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sat_cancelled_at DATE,
  ADD COLUMN IF NOT EXISTS sat_total DOUBLE PRECISION;
