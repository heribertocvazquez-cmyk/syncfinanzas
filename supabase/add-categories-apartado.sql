-- SyncFinanzas — Apartados 50/30/20: etiqueta de apartado por categoría.
-- Cómo aplicarlo: en Supabase, abra SQL Editor > New query, pegue TODO este
-- archivo y pulse Run. Puede ejecutarse dos veces sin duplicar nada.
-- Es opcional en el tiempo: sin estas columnas el tablero 50/30/20 ya
-- funciona con los valores por defecto derivados del nombre de cada
-- categoría (Alimentación = necesidades con Restaurante/Café/Delivery en
-- entretenimiento, Negocio fuera de la base, etc.). Las columnas solo
-- hacen falta para GUARDAR etiquetas personalizadas (por ejemplo marcar
-- «Mercancía R&H Moda» como negocio); sin ellas, guardar una etiqueta
-- avisa en la app («La etiqueta de apartado se guardará cuando se ejecute
-- el SQL pendiente») y nada se rompe.
--
-- Qué agrega en categories:
--   apartado      — necesidades | entretenimiento | ahorro | negocio |
--                   sin_clasificar (elección explícita) | NULL (sin
--                   guardar: manda el valor por defecto del nombre).
--   apartado_subs — JSON con la excepción por subcategoría, p. ej.
--                   {"Restaurante":"entretenimiento"}; en ingreso,
--                   "excluido" saca ese ingreso de la base (reembolsos).
--
-- Seguridad: sin RLS que tocar (la tabla ya lo tiene con denegación
-- total); solo el servidor con service_role accede a la base. Cambiar una
-- etiqueta es solo del administrador del hogar, con el candado en el
-- servidor.

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS apartado TEXT
  CHECK (apartado IN ('necesidades','entretenimiento','ahorro','negocio','sin_clasificar'));
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS apartado_subs TEXT;
