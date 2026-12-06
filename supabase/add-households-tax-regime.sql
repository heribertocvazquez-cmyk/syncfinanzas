-- SyncFinanzas — Régimen fiscal del hogar y marca de plan premium.
-- Cómo aplicarlo: en Supabase, abra SQL Editor > New query, pegue TODO este
-- archivo y pulse Run. Puede ejecutarse dos veces sin duplicar nada.
-- Debe ejecutarse ANTES del despliegue que trae la vista ISR.
--
-- Qué agrega, en households:
--   tax_regime TEXT — NULL = sin elegir; 'resico' o 'actividad_empresarial'.
--     Solo esos dos valores en v1 (la acción setTaxRegime los valida).
--   tax_regime_set_at TIMESTAMPTZ — cuándo se eligió o se cambió por última vez.
--   is_premium BOOLEAN — TRUE = el hogar tiene el plan Familiar pagado
--     (o está en sus 30 días gratis). Sin cobro en vivo, esta marca se
--     activa a mano (ver abajo) hasta que la migración a IAP/Play Billing
--     la escriba sola. Nunca se inventa un flujo de pago en la app.
--   premium_until TIMESTAMPTZ — NULL = sin vencimiento registrado; con fecha,
--     el premium vale solo hasta esa fecha (prueba gratuita de 30 días).
-- Sin estas columnas la app sigue funcionando: el servidor las lee con SQL
-- directo en try/catch (mismo patrón tolerante que tax_rate/tax_amount y
-- que is_deductible) y la vista ISR muestra «ISR no disponible» en vez
-- de romperse.
--
-- Seguridad: sin RLS que tocar (la tabla ya lo tiene con denegación total);
-- solo el servidor con service_role accede a la base. El cambio de régimen
-- lo valida el servidor (solo el administrador, solo valores permitidos,
-- solo con premium).
--
-- NO agregue estas columnas al esquema de Drizzle (server/src/schema.ts)
-- antes de correr este SQL: el servidor las lee por SQL directo hasta que
-- la migración esté aplicada en vivo, como se hizo con tax_rate.
--
-- Este SQL es UNIFICADO (consolidado del paquete contable, R1): incluye
-- las columnas premium que la pista #5 (validación SAT) lee; el archivo
-- add-households-premium-until.sql de esa pista queda absorbido en este.

ALTER TABLE public.households
  ADD COLUMN IF NOT EXISTS tax_regime TEXT,
  ADD COLUMN IF NOT EXISTS tax_regime_set_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_premium BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS premium_until TIMESTAMPTZ;

-- Activación manual del premium para el piloto (hasta que exista el cobro):
-- un UPDATE por hogar, con la fecha en que terminan sus 30 días gratis.
-- Ejemplo (cambie el id del hogar y la fecha):
--   UPDATE public.households SET is_premium = TRUE,
--     premium_until = '2027-01-30' WHERE id = 1;
