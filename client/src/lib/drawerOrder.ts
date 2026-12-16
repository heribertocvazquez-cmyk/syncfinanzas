import type { Tab } from "../App";

// Cajón lateral del menú (opción elegida por Heriberto): lista de una
// columna, sin subtítulos, con icono y nombre corto. Se mantienen todos
// los módulos. Los grupos son plegables (solo queda abierto el del
// módulo actual) para que el menú se vea corto. Orden fijo de los
// grupos: Mi dinero, Finanzas (pista #7), Impuestos (recorte del
// paquete contable), Planes y tandas, Ajustes,
// Desarrollador (solo dueño) y Configuración al final, arriba de Mike.
// Dentro de cada grupo los módulos van en orden alfabético (español,
// sin distinguir acentos), SALVO Mi dinero, que va por importancia
// según Heriberto (2026-11-18): Inicio, Personal, Hogar, Cuentas,
// Movimientos, Gastos recurrentes (ver MI_DINERO_ORDER). Análisis
// financiero se mueve de Mi dinero a Finanzas (pista #7).
// El orden se aplica al pintar (ver orderDrawerTabs). Hogar va en Mi
// dinero; Guía de uso va en Configuración, junto a Vista.

/** Fila del grupo Finanzas (contrato compartido §1). Las cinco filas
 *  del paquete contable, en orden fijo. */
export type FinanzasRowId = "apartados" | "analisis-financiero" | "declaracion-iva" | "isr" | "diot" | "biblioteca";

/** Orden fijo y explícito de las filas de Finanzas. */
export const FINANZAS_ORDER: FinanzasRowId[] = ["apartados", "analisis-financiero"];

/** Filas de Finanzas ya construidas (recorte del paquete contable
 *  §4.2): el grupo queda con una sola fila, «Análisis financiero».
 *  Lo contable vive en el grupo nuevo «Impuestos». Apartados 50/30/20
 *  (2026-12-15) se suma como primera fila: es vista de Análisis. */
export const FINANZAS_ROWS_BUILT: FinanzasRowId[] = ["apartados", "analisis-financiero"];

export const FINANZAS_ROW_LABELS: Record<FinanzasRowId, string> = {
  apartados: "Apartados 50/30/20",
  "analisis-financiero": "Análisis financiero",
  "declaracion-iva": "Declaración de IVA",
  isr: "ISR",
  diot: "DIOT",
  biblioteca: "Biblioteca",
};

/** Reordena las filas dadas según FINANZAS_ORDER (las que no están en
 *  la lista quedan al final, en su orden). */
export function orderFinanzasRows(rows: FinanzasRowId[]): FinanzasRowId[] {
  const rank = new Map<FinanzasRowId, number>(FINANZAS_ORDER.map((r, i) => [r, i]));
  return [...rows].sort((a, b) => (rank.get(a) ?? FINANZAS_ORDER.length) - (rank.get(b) ?? FINANZAS_ORDER.length));
}

/** Orden fijo y explícito de las filas de Impuestos. */
export const IMPUESTOS_ORDER: FinanzasRowId[] = ["declaracion-iva", "isr", "diot", "biblioteca"];

/** Filas de Impuestos ya construidas (recorte del paquete contable
 *  §4.2): «Declaración de IVA» e «ISR» siempre visibles (la vista
 *  muestra su candado sin premium); «DIOT» y «Biblioteca» solo con
 *  premium (el cajón esconde la fila sin plan). */
export const IMPUESTOS_ROWS_BUILT: FinanzasRowId[] = ["declaracion-iva", "isr", "diot", "biblioteca"];

/** Etiquetas de las filas de Impuestos (las mismas que Finanzas). */
export const IMPUESTOS_ROW_LABELS = FINANZAS_ROW_LABELS;

/** Reordena las filas dadas según IMPUESTOS_ORDER (las que no están en
 *  la lista quedan al final, en su orden). */
export function orderImpuestosRows(rows: FinanzasRowId[]): FinanzasRowId[] {
  const rank = new Map<FinanzasRowId, number>(IMPUESTOS_ORDER.map((r, i) => [r, i]));
  return [...rows].sort((a, b) => (rank.get(a) ?? IMPUESTOS_ORDER.length) - (rank.get(b) ?? IMPUESTOS_ORDER.length));
}

export const DRAWER_GROUPS: { title: string; tabs: Tab[] }[] = [
  { title: "Mi dinero", tabs: ["inicio", "personal", "movimientos", "cuentas", "hogar", "recurrentes"] },
  { title: "Finanzas", tabs: [] },
  { title: "Impuestos", tabs: [] },
  { title: "Planes y tandas", tabs: ["presupuestos", "metas", "fondos", "aportaciones", "tandas"] },
  { title: "Ajustes", tabs: ["patrimonio", "acuerdos", "categorias", "perfiles"] },
];

// Destinos de las filas «ISR» (pista ISR) y «DIOT» (pista #8):
// abren Análisis en su vista nueva, mes en curso (mismo mecanismo
// que las demás filas: analisisNav en App). Las filas de Finanzas no
// son módulos (`Tab`): navegan a Análisis con una vista dada, sin
// tocar la analítica de módulos ni la barra rápida. Icono de la fila
// DIOT: el trazo de documento (mismo que «Legales» y que «Declaración
// de IVA»). Descripción para la guía de uso: «Archivo DIOT del mes
// por proveedor, para subirlo al portal del SAT.»

/** Orden por importancia del grupo Mi dinero, decidido por Heriberto (2026-11-18). */
export const MI_DINERO_ORDER: Tab[] = ["inicio", "personal", "hogar", "cuentas", "movimientos", "recurrentes"];


/**
 * Ordena los módulos de un grupo del cajón: Mi dinero va en el orden
 * explícito de MI_DINERO_ORDER; los demás grupos van en orden alfabético
 * (español, sin distinguir acentos). Un módulo no listado en el orden
 * explícito va al final, en su orden original.
 */
export function orderDrawerTabs(
  title: string,
  tabs: Tab[],
  labelOf: (t: Tab) => string,
): Tab[] {
  if (title === "Mi dinero") {
    const rank = new Map<Tab, number>(MI_DINERO_ORDER.map((t, i) => [t, i]));
    return [...tabs].sort(
      (a, b) =>
        (rank.get(a) ?? MI_DINERO_ORDER.length) -
        (rank.get(b) ?? MI_DINERO_ORDER.length),
    );
  }
  const byLabelEs = (a: string, b: string) =>
    a.localeCompare(b, "es", { sensitivity: "base" });
  return [...tabs].sort((a, b) => byLabelEs(labelOf(a), labelOf(b)));
}
