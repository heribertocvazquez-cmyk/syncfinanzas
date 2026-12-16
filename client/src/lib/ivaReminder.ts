// Fechas del recordatorio de IVA (pista #7): mes declarado, fecha
// límite y ventana del pin. Funciones puras, sin estado. La fecha
// límite es el día 17 del mes siguiente al declarado; si cae en fin de
// semana, el siguiente día hábil (CFF art. 12, quinto párrafo). Los
// días inhábiles de la RMF 2026 no están verificados: quedan como
// pregunta para el contador.
import type { AnalysisView } from "../components/AnalisisTab";
import type { FinanzasRowId } from "./drawerOrder";

export function shiftMonthYm(ym: string, delta: number): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const d = new Date(y, (m || 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function todayYm(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}`;
}

/** Mes declarado del mes en curso: el anterior. */
export function declaredMonthOf(curYm: string): string {
  return shiftMonthYm(curYm, -1);
}

/** Mes declarado a partir de la fecha de creación de un aviso
 *  (YYYY-MM-DD o ISO). null si no se puede leer la fecha: entonces el
 *  mes es el mes en curso. */
export function declaredMonthFromCreatedAt(createdAt: string): string | null {
  const ym = (createdAt || "").slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(ym)) return null;
  return declaredMonthOf(ym);
}

/** Fecha límite de la declaración del mes declarado (ISO YYYY-MM-DD):
 *  día 17 del mes en curso, o el siguiente día hábil si cae en fin de
 *  semana. */
export function ivaDeadlineDate(curYm: string): string {
  const [y = 2026, m = 1] = curYm.split("-").map(Number);
  let d = 17;
  let wd = new Date(y, (m || 1) - 1, d).getDay();
  while (wd === 0 || wd === 6) { d++; wd = new Date(y, (m || 1) - 1, d).getDay(); }
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** «jueves 17 de diciembre», para la tarjeta fijada. */
export function formatDeadlineLong(isoDate: string): string {
  const [y = 2026, m = 1, d = 1] = isoDate.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  const wd = dt.toLocaleDateString("es-MX", { weekday: "long" });
  const month = dt.toLocaleDateString("es-MX", { month: "long" });
  return `${wd} ${d} de ${month}`;
}

/** «Noviembre de 2026» con mayúscula inicial. */
export function formatMonthEs(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const s = new Date(y, (m || 1) - 1, 1).toLocaleDateString("es-MX", { month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** ¿Hoy está en la ventana en que se puede fijar (días 1–17 del mes
 *  de la fecha límite)? */
export function isPinWindow(day: number): boolean {
  return day >= 1 && day <= 17;
}

/** ¿El mes que se está viendo es el mes declarado de hoy? */
export function isDeclaredMonth(viewedYm: string, curYm?: string): boolean {
  return viewedYm === declaredMonthOf(curYm ?? todayYm());
}

/** Fila de Finanzas que corresponde a una vista de Análisis (null si
 *  la vista no tiene fila: Tendencias y Presupuestos). */
export function finanzasRowForView(view: AnalysisView): FinanzasRowId | null {
  if (view === "apartados") return "apartados";
  if (view === "resumen") return "analisis-financiero";
  if (view === "iva") return "declaracion-iva";
  if (view === "isr") return "isr";
  if (view === "diot") return "diot";
  if (view === "biblioteca") return "biblioteca";
  return null;
}
