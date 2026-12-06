-- SyncFinanzas — Ajustes DIOT por proveedor (pista #8 del paquete contable).
-- Cómo aplicarlo: en Supabase, abra SQL Editor > New query, pegue TODO este
-- archivo y pulse Run. Puede ejecutarse dos veces sin duplicar nada.
-- Debe ejecutarse ANTES del despliegue que trae la DIOT.
--
-- Qué agrega: la tabla diot_providers, con un renglón por RFC y hogar, con
-- los ajustes que la DIOT exige por proveedor y que la app no puede saber
-- sola (especificación diot-especificacion.md §2.1a, §2.1c, §6.1):
--   household_id   BIGINT — el hogar (la DIOT es por hogar).
--   issuer_rfc     TEXT — RFC del proveedor (en mayúsculas), tal como viene
--     en las facturas.
--   operation_type TEXT — tipo de operación del instructivo SAT: '02'
--     (bienes), '03' (servicios), '06' (renta), '08' u '85' (otros, por
--     defecto). Con tercero '15' (global) solo vale '87'.
--   third_party_type TEXT — tipo de tercero: '04' nacional (por defecto)
--     o '15' global. El extranjero ('05') queda fuera de v1: su fila
--     queda «por revisar» hasta que el contador diga qué datos pedir.
--   border_region  TEXT — región fronteriza para la tasa 8%: 'N' (norte)
--     o 'S' (sur); nulo hasta que se elija (la fila queda «por revisar»).
--   updated_at     TIMESTAMPTZ — última modificación del ajuste.
--
-- Sin esta tabla la app sigue funcionando: el servidor usa operación 85
-- por defecto y la vista avisa qué falta. Sin RLS que tocar (la tabla
-- nace con denegación total); solo el servidor con service_role accede,
-- y cada acción verifica que quien pide es miembro del hogar. La
-- validación de los valores vive en el servidor, no en la base.
CREATE TABLE IF NOT EXISTS public.diot_providers (
  household_id BIGINT NOT NULL,
  issuer_rfc TEXT NOT NULL,
  operation_type TEXT NOT NULL DEFAULT '85',
  third_party_type TEXT NOT NULL DEFAULT '04',
  border_region TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT diot_providers_pk PRIMARY KEY (household_id, issuer_rfc)
);
