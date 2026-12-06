// Tablas fiscales para la estimación de ISR (pista ISR del paquete
// contable, 2026-12-06). Solo las tablas VERIFICADAS contra fuentes
// oficiales; ninguna tasa vive en el cliente: el cliente solo muestra
// lo que el servidor calculó.
//
// Fuentes (consultadas el 2026-12-06):
// - Tabla mensual RESICO y tarifa mensual art. 96: LISR, arts. 113-E y
//   96; Anexo 8 de la RMF 2026 (DOF 28-12-2025).
// - Tarifa anual: LISR, arts. 97 y 152; Anexo 8 de la RMF 2026,
//   apartado C, fracción II.
//
// NO VERIFICADO — NO SE INVENTA: las tarifas del art. 106 de febrero
// a noviembre de 2026 (Anexo 8, apartado B, fracción VI) solo se
// verificó que existen una por mes, no sus valores renglón por
// renglón. Por eso el acumulado de actividad empresarial solo se
// calcula en enero (N = 1, tarifa mensual) y en diciembre (N = 12,
// tarifa anual); de febrero a noviembre el acumulado queda como
// «sin dato» hasta verificarlas con el contador.

export type ResicoBracket = { upTo: number; rate: number };

/** Tabla mensual RESICO, art. 113-E LISR (ejercicio 2026). La tasa se
 *  aplica a TODO el ingreso del mes, no por tramos. */
export const RESICO_BRACKETS: ResicoBracket[] = [
  { upTo: 25000, rate: 0.01 },
  { upTo: 50000, rate: 0.011 },
  { upTo: 83333.33, rate: 0.015 },
  { upTo: 208333.33, rate: 0.02 },
  { upTo: 3500000, rate: 0.025 },
];

/** Renglón de una tarifa progresiva del ISR. `upper: null` = en adelante. */
export type TariffRow = { lower: number; upper: number | null; fixed: number; pct: number };

/** Tarifa mensual del art. 96 LISR, Anexo 8 RMF 2026, apartado B,
 *  fracción V (un mes). */
export const ART96_MONTHLY: TariffRow[] = [
  { lower: 0.01, upper: 844.59, fixed: 0, pct: 1.92 },
  { lower: 844.6, upper: 7168.51, fixed: 16.22, pct: 6.4 },
  { lower: 7168.52, upper: 12598.02, fixed: 420.95, pct: 10.88 },
  { lower: 12598.03, upper: 14644.64, fixed: 1011.68, pct: 16 },
  { lower: 14644.65, upper: 17533.64, fixed: 1339.14, pct: 17.92 },
  { lower: 17533.65, upper: 35362.83, fixed: 1856.84, pct: 21.36 },
  { lower: 35362.84, upper: 55736.68, fixed: 5665.16, pct: 23.52 },
  { lower: 55736.69, upper: 106410.5, fixed: 10457.09, pct: 30 },
  { lower: 106410.51, upper: 141880.66, fixed: 25659.23, pct: 32 },
  { lower: 141880.67, upper: 425641.99, fixed: 37009.69, pct: 34 },
  { lower: 425642, upper: null, fixed: 133488.54, pct: 35 },
];

/** Tarifa anual del ejercicio 2026, arts. 97 y 152 LISR, Anexo 8 RMF
 *  2026, apartado C, fracción II. Es la tarifa que usa el acumulado
 *  de diciembre (N = 12). */
export const ART152_ANNUAL: TariffRow[] = [
  { lower: 0.01, upper: 10135.11, fixed: 0, pct: 1.92 },
  { lower: 10135.12, upper: 86022.11, fixed: 194.59, pct: 6.4 },
  { lower: 86022.12, upper: 151176.19, fixed: 5051.37, pct: 10.88 },
  { lower: 151176.2, upper: 175735.66, fixed: 12140.13, pct: 16 },
  { lower: 175735.67, upper: 210403.69, fixed: 16069.64, pct: 17.92 },
  { lower: 210403.7, upper: 424353.97, fixed: 22282.14, pct: 21.36 },
  { lower: 424353.98, upper: 668840.14, fixed: 67981.92, pct: 23.52 },
  { lower: 668840.15, upper: 1276925.98, fixed: 125485.07, pct: 30 },
  { lower: 1276925.99, upper: 1702567.97, fixed: 307910.81, pct: 32 },
  { lower: 1702567.98, upper: 5107703.92, fixed: 444116.23, pct: 34 },
  { lower: 5107703.93, upper: null, fixed: 1601862.46, pct: 35 },
];

export type TariffResult = { row: TariffRow; isr: number };

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Tasa RESICO del renglón en el que cae el ingreso del mes sin IVA. */
export function resicoRate(incomeWithoutVat: number): { rate: number; upTo: number } {
  for (const b of RESICO_BRACKETS) {
    if (incomeWithoutVat <= b.upTo) return { rate: b.rate, upTo: b.upTo };
  }
  return { rate: 0.025, upTo: 3500000 };
}

/** ISR RESICO del mes: ingresos sin IVA × tasa del renglón. */
export function resicoMonthIsr(incomeWithoutVat: number): { rate: number; upTo: number; isr: number } {
  const { rate, upTo } = resicoRate(incomeWithoutVat);
  return { rate, upTo, isr: round2(Math.max(0, incomeWithoutVat) * rate) };
}

/** Aplica una tarifa progresiva a una base: cuota fija + (base −
 *  límite inferior) × %. Base ≤ 0 → ISR $0.00 con el primer renglón. */
export function applyTariff(base: number, table: TariffRow[]): TariffResult {
  if (base <= 0) return { row: table[0]!, isr: 0 };
  for (const row of table) {
    if (row.upper == null || base <= row.upper) {
      return { row, isr: round2(row.fixed + (base - row.lower) * (row.pct / 100)) };
    }
  }
  const last = table[table.length - 1]!;
  return { row: last, isr: round2(last.fixed + (base - last.lower) * (last.pct / 100)) };
}
