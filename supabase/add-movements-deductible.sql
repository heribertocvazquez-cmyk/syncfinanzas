-- SyncFinanzas — marca deducible por gasto (mejora #6 del pull de 1,000).
-- Cómo aplicarlo: en Supabase, abra SQL Editor > New query, pegue TODO este
-- archivo y pulse Run. Puede ejecutarse dos veces sin duplicar nada.
-- Debe ejecutarse ANTES del despliegue que trae la mejora #6.
--
-- Qué agrega: una columna en movements, con la marca manual de cada gasto:
--   is_deductible BOOLEAN — TRUE = deducible para ISR, FALSE = marcado
--     explícitamente como no deducible, NULL = sin marca (gastos viejos).
--     Solo aplica a gastos: la marca no se guarda en ingresos,
--     traspasos ni pagos de deuda.
-- Sin esta columna la app sigue funcionando: el servidor la lee con SQL
-- directo tolerante (try/catch, sin Drizzle, como el IVA) y la tarjeta
-- muestra «Deducibles no disponibles» en vez de romperse; guardar con
-- marca devuelve savedDeductible: false y el guardado sigue.
ALTER TABLE public.movements
  ADD COLUMN IF NOT EXISTS is_deductible BOOLEAN;
