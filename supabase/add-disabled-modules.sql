-- Paso 3 de los dos seguros (2026-12-08): tabla para el switch de módulos.
-- Una sola fila de configuración global: key = 'disabled_modules',
-- value = JSON con la lista de módulos apagados, por ejemplo '["tandas"]'.
-- Sin esta tabla, la app sigue como hoy (ningún módulo apagado): todo el
-- código que lee la lista es tolerante a que no exista.
-- El interruptor solo lo mueve el dueño de la app, desde Desarrollador.
-- CORRER EN: Supabase → SQL Editor → pegar y ejecutar. No hace falta
-- borrar nada: CREATE TABLE IF NOT EXISTS y el INSERT son seguros si se
-- corren dos veces.
CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Sin políticas: denegado para el cliente; solo el servidor (service
-- role) lee y escribe esta tabla.
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

INSERT INTO public.app_settings (key, value)
VALUES ('disabled_modules', '[]')
ON CONFLICT (key) DO NOTHING;
