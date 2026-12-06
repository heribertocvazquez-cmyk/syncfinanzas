// Sugerencias del análisis financiero (2026-12-05): función pura que
// convierte la respuesta de getFinancialAnalysis en la lista de
// sugerencias del mes, en orden de prioridad fijo. No toca la red ni el
// estado: entra el análisis, sale la lista con {id, regla, título,
// detalle, línea (una línea para la tarjeta de Inicio), acción, destino}.
// Solo usa los agregados que la acción ya trae; nunca inventa un dato,
// nunca promete un ahorro y nunca calcula impuestos a pagar.
//
// Desviación documentada frente a la especificación §2.1: la regla 8
// (IVA acreditable) se dispara siempre que haya IVA acreditable, al
// final de la lista. La §2.1 dice que «solo aparece si hay menos de 3
// sugerencias de mayor prioridad», pero la §9 cuenta 7 sugerencias en
// diciembre 2026 incluyendo la de IVA acreditable (con 6 de mayor
// prioridad) y «Ver todas (7)»: el ejemplo concreto manda.
import { money2 } from "./format";

export type SuggestionTarget =
  | { kind: "presupuestos" }
  | { kind: "iva-facturas" }
  | { kind: "categoria"; categoryId: number | null }
  | { kind: "movimientos" }
  | { kind: "tendencias" }
  | { kind: "deducibles" }
  | { kind: "isr" };

export interface AnalysisSuggestion {
  id: string;
  rule: number;
  title: string;
  detail: string;
  line: string;
  actionLabel: string;
  target: SuggestionTarget;
}

// Subconjunto de la respuesta de getFinancialAnalysis que usan las
// reglas (tipado estructural: la respuesta completa encaja).
export interface AnalysisForSuggestions {
  month: string;
  taxAvailable: boolean;
  deductibleAvailable: boolean;
  // Pista ISR: opcionales para que los fixtures viejos sin estos
  // campos sigan tipando (la regla 11 no dispara sin ellos).
  taxRegime?: "resico" | "actividad_empresarial" | null;
  isrPremium?: boolean;
  deductibleReview?: { okAmount: number; okCount: number; reviewAmount: number; reviewCount: number; items: { movementId: number; concept: string; amount: number; date: string; hasInvoice: boolean; isCash: boolean; cashCheckSkipped: boolean; reasons: ("sin_factura" | "efectivo_mayor_2000")[] }[] };
  invoicesAvailable: boolean;
  summary: {
    income: number;
    expense: number;
    net: number;
    tax: number;
    withTaxCount: number;
    withTaxAmount: number;
    withoutTaxCount: number;
    withoutTaxAmount: number;
    totalExpenseCount: number;
    prevMonthExpense: number;
    prevMonthTax: number;
    deductibleAmount: number;
    deductibleCount: number;
    nonDeductibleAmount: number;
    nonDeductibleCount: number;
    markedExpenseCount: number;
    unmarkedExpenseAmount: number;
  };
  byCategory: { categoryId: number | null; name: string; expense: number; tax: number; invoiceTax: number }[];
  prevByCategory?: { categoryId: number | null; name: string; expense: number; tax: number }[];
  budgets: { id: number; categoryId: number; name: string; amount: number; spent: number; remaining: number; pct: number; tax: number }[];
  invoices: {
    count: number;
    creditableVat: number;
    linkedCount: number;
    unlinkedCount: number;
    unlinkedVat: number;
    expensesWithoutInvoiceVat: number;
    expensesWithoutInvoiceCount: number;
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Un decimal, como el pctDelta de AnalisisTab («17.2%»).
function pct1(p: number): string {
  return String(Math.round(p * 10) / 10);
}

function prevMonthName(month: string): string {
  const [y = 2026, m = 1] = month.split("-").map(Number);
  return new Date(y, (m || 1) - 2, 1).toLocaleDateString("es-MX", { month: "long" });
}

const catKey = (id: number | null): string => (id == null ? "null" : String(id));

export function computeSuggestions(d: AnalysisForSuggestions): AnalysisSuggestion[] {
  const out: AnalysisSuggestion[] = [];
  const prevName = prevMonthName(d.month);

  // Regla 1: presupuesto rebasado (pct ≥ 100). Si hay varios, el de
  // mayor gastado.
  const over = d.budgets.filter((b) => b.pct >= 100).sort((a, b) => b.spent - a.spent)[0];
  if (over) {
    const overBy = round2(over.spent - over.amount);
    out.push({
      id: "presupuesto-rebasado",
      rule: 1,
      title: `El presupuesto de ${over.name} está rebasado`,
      detail: `Gastó ${money2(over.spent)} de ${money2(over.amount)} · sobrepasado por ${money2(overBy)}.`,
      line: `El presupuesto de ${over.name} está rebasado por ${money2(overBy)}.`,
      actionLabel: "Ver el presupuesto",
      target: { kind: "presupuestos" },
    });
  }

  // Regla 2: presupuesto al límite (85 ≤ pct < 100). Si hay varios, el
  // de mayor gastado.
  const near = d.budgets.filter((b) => b.pct >= 85 && b.pct < 100).sort((a, b) => b.spent - a.spent)[0];
  if (near) {
    out.push({
      id: "presupuesto-limite",
      rule: 2,
      title: `${near.name} está al ${near.pct}% de su presupuesto`,
      detail: `Gastó ${money2(near.spent)} de ${money2(near.amount)} · restan ${money2(near.remaining)}.`,
      line: `${near.name} está al ${near.pct}% de su presupuesto: restan ${money2(near.remaining)}.`,
      actionLabel: "Ver el presupuesto",
      target: { kind: "presupuestos" },
    });
  }

  // Regla 3: facturas sin ligar.
  if (d.invoicesAvailable && d.invoices.unlinkedCount >= 1) {
    const n = d.invoices.unlinkedCount;
    out.push({
      id: "facturas-sin-ligar",
      rule: 3,
      title: n === 1 ? "1 factura sin ligar" : `${n} facturas sin ligar`,
      detail: `${money2(d.invoices.unlinkedVat)} de IVA sin ligar a ningún gasto.`,
      line: n === 1
        ? `1 factura por ${money2(d.invoices.unlinkedVat)} de IVA no está ligada a ningún gasto.`
        : `${n} facturas por ${money2(d.invoices.unlinkedVat)} de IVA no están ligadas a ningún gasto.`,
      actionLabel: "Ver las facturas",
      target: { kind: "iva-facturas" },
    });
  }

  // Regla 4: gastos sin factura (IVA ≥ $50.00).
  if (d.invoicesAvailable && d.invoices.expensesWithoutInvoiceCount >= 1 && d.invoices.expensesWithoutInvoiceVat >= 50) {
    const n = d.invoices.expensesWithoutInvoiceCount;
    out.push({
      id: "gastos-sin-factura",
      rule: 4,
      title: n === 1 ? "1 gasto sin factura" : `${n} gastos sin factura`,
      detail: `${money2(d.invoices.expensesWithoutInvoiceVat)} de IVA en gastos sin factura ligada.`,
      line: n === 1
        ? `1 gasto por ${money2(d.invoices.expensesWithoutInvoiceVat)} de IVA no tiene factura ligada.`
        : `${n} gastos por ${money2(d.invoices.expensesWithoutInvoiceVat)} de IVA no tienen factura ligada.`,
      actionLabel: "Subir facturas",
      target: { kind: "iva-facturas" },
    });
  }

  // Regla 5: categoría que más subió (Δ ≥ 10% y Δ ≥ $500.00). Requiere
  // prevByCategory; una categoría nueva (sin gasto el mes anterior) no
  // cuenta como subida: no hay contra qué comparar.
  if (d.prevByCategory) {
    const prevMap = new Map(d.prevByCategory.map((c) => [catKey(c.categoryId), c.expense]));
    let best: { name: string; categoryId: number | null; delta: number; pct: number; prevExp: number } | null = null;
    for (const c of d.byCategory) {
      const prevExp = prevMap.get(catKey(c.categoryId)) ?? 0;
      if (prevExp <= 0) continue;
      const delta = round2(c.expense - prevExp);
      const pct = (delta / prevExp) * 100;
      if (delta >= 500 && pct >= 10 && (!best || delta > best.delta)) {
        best = { name: c.name, categoryId: c.categoryId, delta, pct, prevExp };
      }
    }
    if (best) {
      out.push({
        id: "categoria-subio",
        rule: 5,
        title: `${best.name} subió ${pct1(best.pct)}% frente a ${prevName}`,
        detail: `De ${money2(best.prevExp)} a ${money2(best.prevExp + best.delta)} (+${money2(best.delta)}).`,
        line: `${best.name} subió ${pct1(best.pct)}% frente a ${prevName} (+${money2(best.delta)}).`,
        actionLabel: "Ver la categoría",
        target: { kind: "categoria", categoryId: best.categoryId },
      });
    }
  }

  // Regla 6: gastos sin IVA registrado (≥ $500.00). Solo con las
  // columnas de IVA: sin ellas todo el gasto quedaría «sin IVA» y el
  // aviso mentiría (el problema es la migración, no el IVA).
  if (d.taxAvailable && d.summary.withoutTaxAmount >= 500) {
    const n = d.summary.withoutTaxCount;
    out.push({
      id: "gastos-sin-iva",
      rule: 6,
      title: n === 1 ? "1 gasto sin IVA registrado" : `${n} gastos sin IVA registrado`,
      detail: `${money2(d.summary.withoutTaxAmount)} en gastos sin IVA registrado.`,
      line: n === 1
        ? `1 gasto por ${money2(d.summary.withoutTaxAmount)} no tiene IVA registrado.`
        : `${n} gastos por ${money2(d.summary.withoutTaxAmount)} no tienen IVA registrado.`,
      actionLabel: "Ver en Movimientos",
      target: { kind: "movimientos" },
    });
  }

  // Regla 7: gasto total subió (Δ ≥ +10% frente al mes anterior).
  if (d.summary.prevMonthExpense > 0) {
    const delta = round2(d.summary.expense - d.summary.prevMonthExpense);
    const pct = (delta / d.summary.prevMonthExpense) * 100;
    if (pct >= 10) {
      out.push({
        id: "gasto-total-subio",
        rule: 7,
        title: `Sus gastos subieron ${pct1(pct)}%`,
        detail: `De ${money2(d.summary.prevMonthExpense)} a ${money2(d.summary.expense)} frente a ${prevName} (+${money2(delta)}).`,
        line: `Sus gastos subieron ${pct1(pct)}% frente a ${prevName} (+${money2(delta)}).`,
        actionLabel: "Ver Tendencias",
        target: { kind: "tendencias" },
      });
    }
  }

  // Regla 8: IVA acreditable (solo informativa, al final). Ver la nota
  // de desviación arriba: se dispara siempre que haya IVA acreditable.
  if (d.invoicesAvailable && d.invoices.creditableVat > 0) {
    const n = d.invoices.count;
    out.push({
      id: "iva-acreditable",
      rule: 8,
      title: "IVA acreditable este mes",
      detail: `${money2(d.invoices.creditableVat)} en ${n === 1 ? "1 factura" : `${n} facturas`}.`,
      line: `Tiene ${money2(d.invoices.creditableVat)} de IVA acreditable este mes en ${n === 1 ? "1 factura" : `${n} facturas`}.`,
      actionLabel: "Ver las facturas",
      target: { kind: "iva-facturas" },
    });
  }

  // Regla 9 (mejora #6): gastos del mes sin marca de deducible
  // (importe sin marca ≥ $500.00). Última prioridad, modelo regla 6:
  // sin la columna, todo el gasto quedaría «sin marca» y el aviso
  // mentiría (el problema es la migración, no la marca), así que la
  // puerta deductibleAvailable manda.
  if (d.deductibleAvailable && d.summary.unmarkedExpenseAmount >= 500) {
    const n = d.summary.totalExpenseCount - d.summary.markedExpenseCount;
    out.push({
      id: "gastos-sin-marca-deducible",
      rule: 9,
      title: n === 1 ? "1 gasto sin marca de deducible" : `${n} gastos sin marca de deducible`,
      detail: `${money2(d.summary.unmarkedExpenseAmount)} en gastos sin marca de deducible.`,
      line: n === 1
        ? `1 gasto por ${money2(d.summary.unmarkedExpenseAmount)} no tiene marca de deducible.`
        : `${n} gastos por ${money2(d.summary.unmarkedExpenseAmount)} no tienen marca de deducible.`,
      actionLabel: "Ver en Movimientos",
      target: { kind: "movimientos" },
    });
  }

  // Regla 10 (mejora #6): gastos marcados deducibles que la revisión
  // del SAT deja por revisar (sin CFDI o efectivo mayor a $2,000),
  // con importe por revisar ≥ $500.00. Última prioridad, después de
  // la regla 9.
  if (d.deductibleAvailable && d.deductibleReview && d.deductibleReview.reviewAmount >= 500) {
    const n = d.deductibleReview.reviewCount;
    out.push({
      id: "deducibles-por-revisar",
      rule: 10,
      title: n === 1 ? "1 gasto deducible por revisar" : `${n} gastos deducibles por revisar`,
      detail: `${money2(d.deductibleReview.reviewAmount)} en gastos deducibles por revisar.`,
      line: n === 1
        ? `1 gasto deducible por ${money2(d.deductibleReview.reviewAmount)} tiene su CFDI o su pago por revisar.`
        : `${n} gastos deducibles por ${money2(d.deductibleReview.reviewAmount)} tienen su CFDI o su pago por revisar.`,
      actionLabel: "Ver la revisión",
      target: { kind: "deducibles" },
    });
  }

  // Regla 11 (pista ISR): con premium y sin régimen elegido, falta
  // elegir el régimen para estimar el ISR. Última prioridad, después
  // de la regla 10. Sin premium no dispara (el candado ya explica la
  // situación).
  if (d.isrPremium && d.taxRegime == null) {
    out.push({
      id: "elegir-regimen-isr",
      rule: 11,
      title: "Elija su régimen para estimar el ISR",
      detail: "Con su régimen, la app estima el ISR del mes.",
      line: "Elija su régimen para estimar el ISR del mes.",
      actionLabel: "Elegir régimen",
      target: { kind: "isr" },
    });
  }

  return out;
}
