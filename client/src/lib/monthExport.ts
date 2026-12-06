// Exportar el mes (mejora #2 del pull de 1,000): PDF y Excel del resumen
// mensual, y texto plano para copiar. Todo se genera EN EL TELÉFONO con
// los datos que ya trae getFinancialAnalysis (más el bloque `balances`);
// nada se sube ni se guarda en el servidor. jsPDF y exceljs se cargan
// con import() dinámico solo al tocar Exportar, para no engordar el
// paquete principal (1.16 MB, ya marcado por el diagnóstico de Android).
// La descarga sigue el patrón del CSV (client/src/lib/csv.ts: Blob +
// URL de objeto + <a download>), pero binaria.
import type { api } from "../api";
import type ExcelJS from "exceljs";
import { satStatusLabel } from "./satMetadata";

export type AnalysisData = Awaited<ReturnType<typeof api.getFinancialAnalysis>>;

const MONTH_NAMES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// Formato de dinero determinista (sin depender de Intl del teléfono):
// $25,000.00. Solo caracteres WinAnsi, seguros para jsPDF.
export function fmtMoney(n: number): string {
  const neg = n < 0;
  const abs = Math.abs(Math.round(n * 100) / 100);
  const parts = abs.toFixed(2).split(".");
  const int = (parts[0] ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}$${int}.${parts[1] ?? "00"}`;
}

export function monthLabel(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const name = MONTH_NAMES[(m || 1) - 1] ?? "enero";
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`;
}

function monthNameLower(ym: string): string {
  const [, m = 1] = ym.split("-").map(Number);
  return MONTH_NAMES[(m || 1) - 1] ?? "enero";
}

function dateLabel(iso: string): string {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return `${d} de ${MONTH_NAMES[(m || 1) - 1] ?? "enero"} de ${y}`;
}

function lastDayLabel(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${last} de ${monthNameLower(ym)} de ${y}`;
}

function generatedLabel(d: Date): string {
  return `${d.getDate()} de ${MONTH_NAMES[d.getMonth()] ?? "enero"} de ${d.getFullYear()}`;
}

function pctDelta(now: number, prev: number): string | null {
  if (!prev) return null;
  const p = Math.round(((now - prev) / prev) * 1000) / 10;
  return `${p > 0 ? "+" : ""}${p}%`;
}

export function rateLabel(rate: number | null): string {
  if (rate == null) return "Sin tasa";
  if (rate === 0) return "0% (exento)";
  return `${rate}%`;
}

function exportFilename(month: string, ext: string): string {
  return `syncfinanzas-${month}.${ext}`;
}

export function downloadBlobFile(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- PDF ----------

export async function buildMonthPdf(data: AnalysisData): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210;
  const M = 14;
  const RIGHT = W - M;
  let y = 16;
  const need = (h: number) => {
    if (y + h > 278) {
      doc.addPage();
      y = 16;
    }
  };
  const line = () => {
    doc.setDrawColor(200, 200, 200);
    doc.line(M, y, RIGHT, y);
  };
  const section = (title: string) => {
    need(14);
    y += 6;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(title, M, y);
    y += 3;
    line();
    y += 5;
  };
  const kv = (label: string, value: string, bold = false) => {
    need(6);
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(10);
    doc.text(label, M, y);
    doc.text(value, RIGHT, y, { align: "right" });
    y += 6;
  };
  const text = (s: string, size = 10, bold = false) => {
    need(6);
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.text(s, M, y);
    y += 6;
  };
  // Tabla simple: encabezados + filas, con líneas entre filas.
  const table = (headers: { label: string; width: number; align?: "left" | "right" }[], rows: string[][]) => {
    const totalW = headers.reduce((s, h) => s + h.width, 0);
    const scale = (RIGHT - M) / totalW;
    const widths = headers.map((h) => h.width * scale);
    const xs: number[] = [];
    let acc = M;
    for (const w of widths) {
      xs.push(acc);
      acc += w;
    }
    need(7);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    headers.forEach((h, i) => {
      doc.text(h.label, h.align === "right" ? (xs[i] ?? M) + (widths[i] ?? 0) : (xs[i] ?? M), y, { align: h.align === "right" ? "right" : "left" });
    });
    y += 2;
    line();
    y += 5;
    doc.setFont("helvetica", "normal");
    for (const row of rows) {
      need(6);
      row.forEach((cell, i) => {
        doc.text(cell, headers[i]?.align === "right" ? (xs[i] ?? M) + (widths[i] ?? 0) : (xs[i] ?? M), y, { align: headers[i]?.align === "right" ? "right" : "left" });
      });
      y += 6;
    }
  };

  const s = data.summary;
  const label = monthLabel(data.month);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(`SyncFinanzas — Resumen de ${label}`, M, y);
  y += 7;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(`Hogar: ${data.householdName} · Moneda: ${data.currency}`, M, y);
  y += 6;
  doc.text(`Generado el ${generatedLabel(new Date())}`, M, y);
  y += 4;
  line();
  y += 4;

  section("Resumen");
  kv("Ingresos", fmtMoney(s.income));
  kv("Gastos", fmtMoney(s.expense));
  kv("Neto", fmtMoney(s.net), true);
  kv("Apartado a fondos", fmtMoney(s.setAside));
  kv("Te queda del mes", fmtMoney(s.remaining), true);
  const dg = pctDelta(s.expense, s.prevMonthExpense);
  const di = data.taxAvailable ? pctDelta(s.tax, s.prevMonthTax) : null;
  if (dg != null || di != null) {
    const parts: string[] = [];
    if (dg != null) parts.push(`Gastos: ${fmtMoney(s.expense)} frente a ${fmtMoney(s.prevMonthExpense)} (${dg})`);
    if (di != null) parts.push(`IVA: ${fmtMoney(s.tax)} frente a ${fmtMoney(s.prevMonthTax)} (${di})`);
    text(parts.join(" · "), 9);
  }

  section("IVA");
  if (data.taxAvailable) {
    text(`IVA pagado: ${fmtMoney(s.tax)} · ${s.taxPctOfExpense}% del gasto · ${s.withTaxCount} de ${s.totalExpenseCount} gastos con IVA registrado (${fmtMoney(s.withTaxAmount)}) · ${s.withoutTaxCount} sin IVA (${fmtMoney(s.withoutTaxAmount)})`, 10);
    const rows = data.taxByRate.map((r) => [rateLabel(r.rate), fmtMoney(r.base), fmtMoney(r.tax), String(r.count)]);
    const totBase = data.taxByRate.reduce((a, r) => a + r.base, 0);
    const totTax = data.taxByRate.reduce((a, r) => a + r.tax, 0);
    const totCount = data.taxByRate.reduce((a, r) => a + r.count, 0);
    table(
      [
        { label: "Tasa", width: 40 },
        { label: "Base", width: 50, align: "right" },
        { label: "IVA", width: 50, align: "right" },
        { label: "Movimientos", width: 42, align: "right" },
      ],
      [...rows, ["Total", fmtMoney(totBase), fmtMoney(totTax), String(totCount)]],
    );
    if (data.invoicesAvailable) {
      const iv = data.invoices;
      text(`Facturas: ${iv.count} · IVA trasladado ${fmtMoney(iv.transferredVat)} · IVA retenido ${fmtMoney(iv.withheldVat)} · IVA acreditable ${fmtMoney(iv.creditableVat)} · IEPS ${fmtMoney(iv.ieps)} · Gastos con IVA sin factura ligada: ${fmtMoney(iv.expensesWithoutInvoiceVat)}`, 10);
    }
    // IVA a pagar (mejora #3; desglose del retenido, mejora #10):
    // cobrado − acreditable, con acreditable = trasladado − retenido.
    // El guion es ASCII: jsPDF usa WinAnsi y el menos tipográfico no
    // es seguro. Guardas por respuestas viejas sin los campos de
    // facturas (la suite de la mejora #2 las usa): sin ellos, la forma
    // vieja; sin acreditable, no se agrega la línea; nunca «$NaN».
    if (s.taxCollected != null && s.taxPayable != null) {
      const iv = data.invoices;
      const label = s.taxPayable >= 0 ? "IVA a pagar" : "Saldo a favor";
      const result = fmtMoney(Math.abs(s.taxPayable));
      if (data.invoicesAvailable && iv != null && iv.transferredVat != null && iv.withheldVat != null && iv.creditableVat != null) {
        text(`${label}: ${result} (cobrado ${fmtMoney(s.taxCollected)} - acreditable ${fmtMoney(iv.creditableVat)}; acreditable = trasladado ${fmtMoney(iv.transferredVat)} - retenido ${fmtMoney(iv.withheldVat)})`, 10);
        if (iv.withheldVat > 0) {
          text("El IVA retenido se acredita en la declaración del mes siguiente al entero (art. 5, fr. IV, LIVA).", 10);
        }
      } else if (iv != null && iv.creditableVat != null) {
        text(`${label}: ${result} (cobrado ${fmtMoney(s.taxCollected)} - acreditable ${fmtMoney(iv.creditableVat)})`, 10);
      }
    }
  } else {
    text("IVA no disponible", 10);
  }

  // Deducibles (mejora #6): después de «IVA», antes de «Gastos por
  // categoría». Sin la columna, «Deducibles no disponibles». Con la
  // guarda de respuestas viejas (sin los campos, la sección no se
  // agrega: el título va dentro de cada rama). La lista de por revisar
  // es lo que el contador necesita ver; la nota final del PDF no cambia.
  if (data.deductibleAvailable === false) {
    section("Deducibles");
    text("Deducibles no disponibles", 10);
  } else if (s.deductibleAmount != null && s.nonDeductibleAmount != null) {
    section("Deducibles");
    const rev = data.deductibleReview;
    const parts = [`Deducibles: ${fmtMoney(s.deductibleAmount)} (${s.deductibleCount} gastos)`];
    if (rev) {
      parts.push(`Cumplen: ${fmtMoney(rev.okAmount)} (${rev.okCount})`);
      parts.push(`Por revisar: ${fmtMoney(rev.reviewAmount)} (${rev.reviewCount})`);
    }
    parts.push(`No deducibles: ${fmtMoney(s.nonDeductibleAmount)} (${s.nonDeductibleCount} gastos)`);
    parts.push(`${s.markedExpenseCount} de ${s.totalExpenseCount} gastos con marca`);
    text(parts.join(" · "), 10);
    if (rev) {
      for (const it of rev.items.filter((i) => i.reasons.length > 0)) {
        text(`${it.concept} ${fmtMoney(it.amount)} — ${it.reasons.map((r) => (r === "sin_factura" ? "Sin factura" : "Efectivo mayor a $2,000")).join(" · ")}`, 10);
      }
    }
    text("Recomendación según las reglas generales del SAT (art. 27 LISR): un gasto deducible necesita su CFDI y, si pasa de $2,000, pagarse por un medio rastreable. Depende de su régimen; no es asesoría fiscal y la decisión es suya o de su contador.", 9);
  }

  // ISR (estimado) (pista ISR del paquete contable): después de
  // «Deducibles», antes de «Gastos por categoría». Sin las columnas,
  // «ISR no disponible»; sin premium, «parte del plan Familiar»; sin
  // régimen, «falta elegir el régimen». Con la guarda de respuestas
  // viejas (sin los campos, la sección no se agrega: el título va
  // dentro de cada rama). La nota final del PDF no cambia: la
  // estimación también es una suma de movimientos.
  if (data.isrUnavailableReason === "sin_columnas") {
    section("ISR (estimado)");
    text("ISR no disponible", 10);
  } else if (data.isrPremium === false) {
    section("ISR (estimado)");
    text("ISR no disponible: parte del plan Familiar.", 10);
  } else if (data.isrUnavailableReason != null && data.isrUnavailableReason !== "sin_regimen") {
    section("ISR (estimado)");
    text("ISR no disponible", 10);
  } else if (data.isr != null && data.taxRegime != null) {
    section("ISR (estimado)");
    const isr = data.isr;
    const regimeLabel = data.taxRegime === "resico" ? "RESICO personas físicas" : "Actividad empresarial y profesional";
    text(`Régimen: ${regimeLabel}${data.taxRegimeSetAt ? ` · elegido el ${generatedLabel(new Date(data.taxRegimeSetAt))}` : ""}`, 10);
    text(`Ingresos: ${fmtMoney(s.income)} · IVA cobrado: ${fmtMoney(isr.taxCollected)} · Ingresos sin IVA: ${fmtMoney(isr.incomeWithoutVat)}`, 10);
    if (isr.regime === "actividad_empresarial") {
      text(`Deducciones que cumplen: ${fmtMoney(isr.deductibleOkAmount)} (${isr.deductibleOkCount}) · Por revisar: ${fmtMoney(isr.deductibleReviewAmount)} (${isr.deductibleReviewCount})`, 10);
    }
    text(`Base: ${fmtMoney(isr.baseMonth)}`, 10);
    if (isr.rateApplied.kind === "resico") {
      text(`Tasa aplicada: ${(isr.rateApplied.ratePct ?? 0).toFixed(2)}% — ingresos hasta ${fmtMoney(isr.rateApplied.upTo ?? 0)}`, 10);
    } else if (isr.baseMonth > 0) {
      text(`Tarifa aplicada: cuota fija ${fmtMoney(isr.rateApplied.fixed ?? 0)} + ${String(Math.round((isr.rateApplied.pct ?? 0) * 100) / 100)}% sobre el excedente de ${fmtMoney(isr.rateApplied.lower ?? 0)}`, 10);
    }
    text(`ISR estimado del mes: ${fmtMoney(isr.isrMonth)}`, 10, true);
    if (isr.isrAccumulated != null) text(`ISR acumulado del ejercicio: ${fmtMoney(isr.isrAccumulated)}`, 10);
    if (isr.regime === "actividad_empresarial") text("ISR a pagar en el mes: no calculado — la app no conoce sus pagos provisionales anteriores ni las retenciones.", 10);
    text("No es asesoría fiscal y la decisión es suya o de su contador. Esto no es una declaración.", 9);
  } else if (data.isrPremium && data.taxRegime == null) {
    section("ISR (estimado)");
    text("ISR no disponible: falta elegir el régimen.", 10);
  }

  section("Gastos por categoría");
  if (data.byCategory.length === 0) {
    text("Sin gastos en el mes.", 10);
  } else {
    const rows = data.byCategory.map((c) => [c.name, fmtMoney(c.expense), fmtMoney(c.tax)]);
    table(
      [
        { label: "Categoría", width: 82 },
        { label: "Gasto", width: 50, align: "right" },
        { label: "IVA", width: 50, align: "right" },
      ],
      [...rows, ["Total", fmtMoney(s.expense), fmtMoney(s.tax)]],
    );
  }

  section("Presupuestos");
  if (data.budgets.length === 0) {
    text("Sin presupuestos en el mes.", 10);
  } else {
    const rows = data.budgets.map((b) => [b.name, fmtMoney(b.spent), fmtMoney(b.amount), `${b.pct}%`, fmtMoney(b.tax)]);
    table(
      [
        { label: "Presupuesto", width: 62 },
        { label: "Gastado", width: 35, align: "right" },
        { label: "Límite", width: 35, align: "right" },
        { label: "%", width: 15, align: "right" },
        { label: "IVA", width: 35, align: "right" },
      ],
      rows,
    );
  }

  section("Facturas");
  if (!data.invoicesAvailable) {
    text("Facturas no disponibles.", 10);
  } else if (data.invoices.list.length === 0) {
    text("Sin facturas en el mes.", 10);
  } else {
    // Mejora #10: columnas Trasladado, Retenido y Acreditable; la
    // columna «Estado» se retira del PDF (el estado «Ligada / Sin
    // ligar» se consulta en la app; el PDF es el documento de cifras).
    // Anchos 48+28+30+26+25+25 = 182, como hoy. Sin vatWithheld en los
    // renglones (respuesta vieja), la tabla vieja.
    const withWithheld = data.invoices.list.every((inv) => inv.vatWithheld != null && inv.vatAmount != null);
    if (withWithheld) {
      const rows = data.invoices.list.map((inv) => [inv.issuerName || "Sin emisor", inv.issuedDate, fmtMoney(inv.total), fmtMoney(inv.vatAmount), fmtMoney(inv.vatWithheld), fmtMoney(inv.vatAmount - inv.vatWithheld)]);
      table(
        [
          { label: "Emisor", width: 48 },
          { label: "Fecha", width: 28 },
          { label: "Total", width: 30, align: "right" },
          { label: "IVA trasladado", width: 26, align: "right" },
          { label: "Retenido", width: 25, align: "right" },
          { label: "Acreditable", width: 25, align: "right" },
        ],
        rows,
      );
    } else {
      const rows = data.invoices.list.map((inv) => [inv.issuerName || "Sin emisor", inv.issuedDate, fmtMoney(inv.total), fmtMoney(inv.vatAmount), inv.movementId != null ? "Ligada" : "Sin ligar"]);
      table(
        [
          { label: "Emisor", width: 62 },
          { label: "Fecha", width: 30 },
          { label: "Total", width: 35, align: "right" },
          { label: "IVA", width: 30, align: "right" },
          { label: "Estado", width: 25, align: "right" },
        ],
        rows,
      );
    }
  }

  // Validación SAT (pista #5 del paquete contable): después de
  // «Facturas», antes de «Metas y fondos». Solo cuando hay una corrida
  // (con premium): sin satValidation, la sección no se agrega — nunca
  // «$NaN». Si la corrida está pendiente, dice «Propuesto, sin confirmar»
  // y muestra solo el efecto propuesto. La flecha es ASCII (->): jsPDF
  // usa WinAnsi y la flecha tipográfica no es segura.
  const sv = data.satValidation;
  if (sv) {
    section("Validación SAT");
    const a = sv.analysis;
    const invById = new Map(data.invoices.list.map((inv) => [inv.id, inv]));
    text(`Metadata del SAT: ${sv.fileName} · ${a.counts.rows} filas · ${sv.status === "pendiente" ? "Pendiente de confirmación" : `Confirmada el ${dateLabel((sv.confirmedAt ?? sv.uploadedAt).slice(0, 10))}`}`, 10);
    if (sv.status === "pendiente") text("Propuesto, sin confirmar: estas cifras aún no se aplican", 10, true);
    text(`Coinciden: ${a.counts.vigente} · Canceladas: ${a.counts.cancelada} · Sin metadata: ${a.counts.sinMetadata} · No coinciden: ${a.counts.noCoincide} · Solo en el SAT: ${a.counts.soloSat}`, 10);
    text(`Acreditable antes ${fmtMoney(a.efecto.creditableBefore)} -> después ${fmtMoney(a.efecto.creditableAfter)}`, 10);
    text(`IVA a pagar antes ${fmtMoney(a.efecto.taxPayableBefore)} -> después ${fmtMoney(a.efecto.taxPayableAfter)} · Diferencia: ${a.efecto.delta >= 0 ? "+" : ""}${fmtMoney(a.efecto.delta)} a pagar`, 10);
    for (const c of a.canceladas) {
      text(`${c.issuerName} — Total ${fmtMoney(c.total)} — IVA excluido ${fmtMoney(c.vat)}`, 10);
      const uuid = invById.get(c.invoiceId)?.uuid;
      text(`UUID ${uuid ?? "sin folio"} — Cancelada el ${c.cancelledAt ? dateLabel(c.cancelledAt) : "sin fecha"}`, 9);
    }
    for (const n of a.noCoinciden) {
      text(`${n.issuerName} — En la app ${fmtMoney(n.appTotal)} — En el SAT ${fmtMoney(n.satTotal)} — No coincide el total`, 10);
    }
    for (const s of a.soloSat) {
      text(`${s.issuerName} — Total ${fmtMoney(s.total)} — Solo en el SAT`, 10);
    }
    text("Este análisis cruza sus facturas con la metadata del SAT del mes. No es una declaración: solo suma el IVA de sus facturas vigentes. La declaración la hace usted o su contador.", 9);
  }

  section("Metas y fondos");
  if (data.balances.funds.length === 0 && data.balances.goals.length === 0) {
    text("Sin fondos ni metas.", 10);
  } else {
    for (const f of data.balances.funds) {
      const target = f.target != null ? ` de ${fmtMoney(f.target)}` : "";
      const out = f.monthOut > 0 ? ` · retirado en ${monthNameLower(data.month)} ${fmtMoney(f.monthOut)}` : "";
      text(`${f.name} — ahorrado ${fmtMoney(f.saved)}${target} · aportado en ${monthNameLower(data.month)} ${fmtMoney(f.monthIn)}${out}`, 10);
    }
    for (const g of data.balances.goals) {
      text(`${g.name} — ahorrado hasta hoy ${fmtMoney(g.saved)} de ${fmtMoney(g.target)} (${g.pct}%) · aportado en ${monthNameLower(data.month)} ${fmtMoney(g.monthIn)}`, 10);
    }
  }

  section("Saldos de cuentas");
  if (data.balances.accounts.length === 0) {
    text("Sin cuentas.", 10);
  } else {
    const rows = data.balances.accounts.map((a) => [a.name, fmtMoney(a.balance)]);
    const total = data.balances.accounts.reduce((a, x) => a + x.balance, 0);
    table(
      [
        { label: "Cuenta", width: 100 },
        { label: `Saldo al ${lastDayLabel(data.month)}`, width: 82, align: "right" },
      ],
      [...rows, ["Total", fmtMoney(total)]],
    );
  }

  y += 4;
  line();
  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text("Esto no es una declaración: solo suma los movimientos, el IVA y las facturas del mes.", M, y);
  y += 5;
  doc.text("Generado en el teléfono — nada se subió al servidor.", M, y);

  return new Blob([doc.output("arraybuffer")], { type: "application/pdf" });
}

// ---------- Excel ----------

export async function buildMonthXlsx(data: AnalysisData): Promise<Blob> {
  const excelMod = await import("exceljs");
  const ExcelJS = (excelMod as unknown as { default?: typeof excelMod }).default ?? excelMod;
  const wb = new ExcelJS.Workbook();
  const s = data.summary;
  const label = monthLabel(data.month);
  const moneyFmt = '"$"#,##0.00';
  const money = (ws: ExcelJS.Worksheet, row: number, col: number, value: number) => {
    const cell = ws.getCell(row, col);
    // Redondeo a 2 decimales al escribir: las sumas en coma flotante
    // (p. ej. 1379.31 + 74.07) no deben dejar 1453.3799999999999 en la hoja.
    cell.value = Math.round((value + Number.EPSILON) * 100) / 100;
    cell.numFmt = moneyFmt;
  };
  const headerRow = (ws: ExcelJS.Worksheet, headers: string[]) => {
    const row = ws.addRow(headers);
    row.font = { bold: true };
    return row;
  };

  // Resumen
  const wsR = wb.addWorksheet("Resumen");
  wsR.columns = [{ width: 28 }, { width: 20 }, { width: 20 }];
  wsR.addRow([`SyncFinanzas — Resumen de ${label}`]);
  wsR.addRow(["Hogar", data.householdName]);
  wsR.addRow(["Moneda", data.currency]);
  wsR.addRow(["Generado el", generatedLabel(new Date())]);
  const moneyRows: number[] = [];
  const addMoneyRow = (label: string, value: number) => {
    const row = wsR.addRow([label, Math.round((value + Number.EPSILON) * 100) / 100]);
    moneyRows.push(row.number);
  };
  wsR.addRow([]);
  addMoneyRow("Ingresos", s.income);
  addMoneyRow("Gastos", s.expense);
  addMoneyRow("Neto", s.net);
  addMoneyRow("Apartado a fondos", s.setAside);
  addMoneyRow("Te queda del mes", s.remaining);
  addMoneyRow("Gastos mes anterior", s.prevMonthExpense);
  if (data.taxAvailable) addMoneyRow("IVA mes anterior", s.prevMonthTax);
  // Deducibles (mejora #6): 4 filas como NÚMEROS, con la guarda de
  // respuestas viejas (sin los campos, no se agregan). Sin la columna
  // no se agrega nada: la hoja no miente con ceros.
  if (data.deductibleAvailable && s.deductibleAmount != null && s.nonDeductibleAmount != null) {
    addMoneyRow("Gastos deducibles", s.deductibleAmount);
    if (data.deductibleReview) {
      addMoneyRow("Deducibles que cumplen", data.deductibleReview.okAmount);
      addMoneyRow("Deducibles por revisar", data.deductibleReview.reviewAmount);
    }
    addMoneyRow("Gastos no deducibles", s.nonDeductibleAmount);
  }
  // ISR (estimado) (pista ISR): 6 filas en «Resumen» (el régimen como
  // texto, el resto como NÚMEROS), con la guarda de respuestas viejas
  // (sin los campos, no se agregan). Sin premium o sin régimen no se
  // agrega nada: la hoja no miente con ceros.
  if (data.isr != null && data.taxRegime != null) {
    const isr = data.isr;
    wsR.addRow(["Régimen", data.taxRegime === "resico" ? "RESICO personas físicas" : "Actividad empresarial y profesional"]);
    addMoneyRow("Ingresos sin IVA", isr.incomeWithoutVat);
    addMoneyRow("Deducciones que cumplen", isr.deductibleOkAmount);
    addMoneyRow("Base gravable", isr.baseMonth);
    addMoneyRow("ISR estimado del mes", isr.isrMonth);
    if (isr.isrAccumulated != null) addMoneyRow("ISR acumulado del ejercicio", isr.isrAccumulated);
  }
  wsR.addRow([]);
  wsR.addRow(["Nota", "Esto no es una declaración: solo suma los movimientos, el IVA y las facturas del mes."]);
  for (const r of moneyRows) {
    const cell = wsR.getCell(r, 2);
    if (typeof cell.value === "number") cell.numFmt = moneyFmt;
  }

  // IVA por tasa
  const wsI = wb.addWorksheet("IVA por tasa");
  wsI.columns = [{ width: 16 }, { width: 18 }, { width: 18 }, { width: 14 }];
  if (data.taxAvailable) {
    wsI.addRow(["IVA pagado", s.tax]);
    money(wsI, 1, 2, s.tax);
    wsI.addRow([`% del gasto`, s.taxPctOfExpense]);
    wsI.addRow([]);
    headerRow(wsI, ["Tasa", "Base", "IVA", "Movimientos"]);
    for (const r of data.taxByRate) {
      const row = wsI.addRow([rateLabel(r.rate), r.base, r.tax, r.count]);
      money(wsI, row.number, 2, r.base);
      money(wsI, row.number, 3, r.tax);
    }
    const totBase = data.taxByRate.reduce((a, r) => a + r.base, 0);
    const totTax = data.taxByRate.reduce((a, r) => a + r.tax, 0);
    const totCount = data.taxByRate.reduce((a, r) => a + r.count, 0);
    const totRow = wsI.addRow(["Total", totBase, totTax, totCount]);
    totRow.font = { bold: true };
    money(wsI, totRow.number, 2, totBase);
    money(wsI, totRow.number, 3, totTax);
    // IVA a pagar (mejora #3; desglose del retenido, mejora #10):
    // cobrado − acreditable, con trasladado y retenido entre ambos
    // (como números). Guardas por respuestas viejas sin los campos de
    // facturas (la suite de la mejora #2 las usa): sin ellos, solo la
    // forma vieja; sin acreditable, nada: nunca «$NaN».
    if (s.taxCollected != null && s.taxPayable != null) {
      const iv = data.invoices;
      if (data.invoicesAvailable && iv != null && iv.transferredVat != null && iv.withheldVat != null && iv.creditableVat != null) {
        wsI.addRow([]);
        const cobRow = wsI.addRow(["IVA cobrado", s.taxCollected]);
        money(wsI, cobRow.number, 2, s.taxCollected);
        const traRow = wsI.addRow(["IVA trasladado", iv.transferredVat]);
        money(wsI, traRow.number, 2, iv.transferredVat);
        const retRow = wsI.addRow(["IVA retenido", iv.withheldVat]);
        money(wsI, retRow.number, 2, iv.withheldVat);
        const acrRow = wsI.addRow(["IVA acreditable", iv.creditableVat]);
        money(wsI, acrRow.number, 2, iv.creditableVat);
        const payRow = wsI.addRow([s.taxPayable >= 0 ? "IVA a pagar" : "Saldo a favor", Math.abs(s.taxPayable)]);
        payRow.font = { bold: true };
        money(wsI, payRow.number, 2, Math.abs(s.taxPayable));
      } else if (iv != null && iv.creditableVat != null) {
        wsI.addRow([]);
        const cobRow = wsI.addRow(["IVA cobrado", s.taxCollected]);
        money(wsI, cobRow.number, 2, s.taxCollected);
        const acrRow = wsI.addRow(["IVA acreditable", iv.creditableVat]);
        money(wsI, acrRow.number, 2, iv.creditableVat);
        const payRow = wsI.addRow([s.taxPayable >= 0 ? "IVA a pagar" : "Saldo a favor", Math.abs(s.taxPayable)]);
        payRow.font = { bold: true };
        money(wsI, payRow.number, 2, Math.abs(s.taxPayable));
      }
    }
  } else {
    wsI.addRow(["IVA no disponible"]);
  }

  // Categorías
  const wsC = wb.addWorksheet("Categorías");
  wsC.columns = [{ width: 28 }, { width: 18 }, { width: 18 }];
  headerRow(wsC, ["Categoría", "Gasto", "IVA"]);
  for (const c of data.byCategory) {
    const row = wsC.addRow([c.name, c.expense, c.tax]);
    money(wsC, row.number, 2, c.expense);
    money(wsC, row.number, 3, c.tax);
  }
  if (data.byCategory.length > 0) {
    const totRow = wsC.addRow(["Total", s.expense, s.tax]);
    totRow.font = { bold: true };
    money(wsC, totRow.number, 2, s.expense);
    money(wsC, totRow.number, 3, s.tax);
  }

  // Facturas
  // Mejora #10: la columna «IVA» se renombra «IVA trasladado» y se
  // añaden «IVA retenido» e «IVA acreditable» (como números). La
  // columna «Estado» se mantiene en el Excel (aquí el ancho no
  // aprieta). Sin vatWithheld en los renglones (respuesta vieja), las
  // columnas viejas.
  const withWithheld = data.invoicesAvailable && data.invoices.list.length > 0 && data.invoices.list.every((inv) => inv.vatWithheld != null && inv.vatAmount != null);
  // Validación SAT (pista #5): la columna «Estado SAT» solo cuando el
  // SQL está aplicado (satValidationAvailable); con respuestas viejas
  // la hoja queda como hoy.
  const showSat = data.satValidationAvailable === true;
  const wsF = wb.addWorksheet("Facturas");
  const facturasWidths = withWithheld
    ? [{ width: 30 }, { width: 14 }, { width: 16 }, { width: 16 }, { width: 14 }, { width: 16 }, { width: 12 }]
    : [{ width: 30 }, { width: 14 }, { width: 16 }, { width: 16 }, { width: 12 }];
  if (showSat) facturasWidths.push({ width: 34 });
  wsF.columns = facturasWidths;
  if (!data.invoicesAvailable) {
    wsF.addRow(["Facturas no disponibles"]);
  } else {
    const facturasHeaders = withWithheld
      ? ["Emisor", "Fecha", "Total", "IVA trasladado", "IVA retenido", "IVA acreditable", "Estado"]
      : ["Emisor", "Fecha", "Total", "IVA", "Estado"];
    if (showSat) facturasHeaders.push("Estado SAT");
    headerRow(wsF, facturasHeaders);
    for (const inv of data.invoices.list) {
      const cells: (string | number)[] = [inv.issuerName || "Sin emisor", inv.issuedDate, inv.total, inv.vatAmount];
      if (withWithheld) cells.push(inv.vatWithheld, inv.vatAmount - inv.vatWithheld);
      cells.push(inv.movementId != null ? "Ligada" : "Sin ligar");
      if (showSat) cells.push(satStatusLabel(inv.satStatus ?? null));
      const row = wsF.addRow(cells);
      money(wsF, row.number, 3, inv.total);
      money(wsF, row.number, 4, inv.vatAmount);
      if (withWithheld) {
        money(wsF, row.number, 5, inv.vatWithheld);
        money(wsF, row.number, 6, inv.vatAmount - inv.vatWithheld);
      }
    }
    if (data.invoices.list.length === 0) wsF.addRow(["Sin facturas en el mes."]);
  }

  // Validación SAT (pista #5): hoja nueva solo cuando hay una corrida
  // (con premium). Conteos y antes/después como NÚMEROS, más una fila por
  // factura con Emisor, Fecha, Total, IVA, Estado SAT y Fecha de
  // cancelación. Sin satValidation, la hoja no se agrega.
  if (data.satValidation) {
    const svx = data.satValidation;
    const ax = svx.analysis;
    const wsV = wb.addWorksheet("Validación SAT");
    wsV.columns = [{ width: 30 }, { width: 20 }, { width: 20 }];
    wsV.addRow(["Validación SAT"]);
    wsV.addRow(["Archivo", svx.fileName]);
    wsV.addRow(["Estado", svx.status === "pendiente" ? "Pendiente de confirmación" : `Confirmada el ${dateLabel((svx.confirmedAt ?? svx.uploadedAt).slice(0, 10))}`]);
    const countRow = (label: string, value: number) => { wsV.addRow([label, value]); };
    countRow("Filas de la metadata", ax.counts.rows);
    countRow("Coinciden", ax.counts.vigente);
    countRow("Canceladas", ax.counts.cancelada);
    countRow("Sin metadata", ax.counts.sinMetadata);
    countRow("No coinciden", ax.counts.noCoincide);
    countRow("Solo en el SAT", ax.counts.soloSat);
    wsV.addRow([]);
    const vMoneyRow = (label: string, value: number) => {
      const row = wsV.addRow([label, Math.round((value + Number.EPSILON) * 100) / 100]);
      money(wsV, row.number, 2, value);
    };
    vMoneyRow("Acreditable antes", ax.efecto.creditableBefore);
    vMoneyRow("Acreditable después", ax.efecto.creditableAfter);
    vMoneyRow("IVA a pagar antes", ax.efecto.taxPayableBefore);
    vMoneyRow("IVA a pagar después", ax.efecto.taxPayableAfter);
    vMoneyRow("Diferencia a pagar", ax.efecto.delta);
    wsV.addRow([]);
    headerRow(wsV, ["Emisor", "Fecha", "Total", "IVA", "Estado SAT", "Fecha de cancelación"]);
    for (const inv of data.invoices.list) {
      const row = wsV.addRow([inv.issuerName || "Sin emisor", inv.issuedDate, inv.total, inv.vatAmount, satStatusLabel(inv.satStatus ?? null), inv.satCancelledAt ?? ""]);
      money(wsV, row.number, 3, inv.total);
      money(wsV, row.number, 4, inv.vatAmount);
    }
    if (data.invoices.list.length === 0) wsV.addRow(["Sin facturas en el mes."]);
  }

  // Presupuestos
  const wsP = wb.addWorksheet("Presupuestos");
  wsP.columns = [{ width: 28 }, { width: 16 }, { width: 16 }, { width: 8 }, { width: 16 }];
  headerRow(wsP, ["Presupuesto", "Gastado", "Límite", "%", "IVA"]);
  for (const b of data.budgets) {
    const row = wsP.addRow([b.name, b.spent, b.amount, b.pct, b.tax]);
    money(wsP, row.number, 2, b.spent);
    money(wsP, row.number, 3, b.amount);
    money(wsP, row.number, 5, b.tax);
  }
  if (data.budgets.length === 0) wsP.addRow(["Sin presupuestos en el mes."]);

  // Metas y fondos
  const wsM = wb.addWorksheet("Metas y fondos");
  wsM.columns = [{ width: 30 }, { width: 20 }, { width: 18 }, { width: 18 }, { width: 18 }];
  headerRow(wsM, ["Fondo", "Ahorrado al cierre", "Meta", "Aportado en el mes", "Retirado en el mes"]);
  for (const f of data.balances.funds) {
    const row = wsM.addRow([f.name, f.saved, f.target, f.monthIn, f.monthOut]);
    money(wsM, row.number, 2, f.saved);
    if (f.target != null) money(wsM, row.number, 3, f.target);
    money(wsM, row.number, 4, f.monthIn);
    money(wsM, row.number, 5, f.monthOut);
  }
  if (data.balances.funds.length === 0) wsM.addRow(["Sin fondos."]);
  wsM.addRow([]);
  headerRow(wsM, ["Meta", "Ahorrado hasta hoy", "Meta", "%", "Aportado en el mes"]);
  for (const g of data.balances.goals) {
    const row = wsM.addRow([g.name, g.saved, g.target, g.pct, g.monthIn]);
    money(wsM, row.number, 2, g.saved);
    money(wsM, row.number, 3, g.target);
    money(wsM, row.number, 5, g.monthIn);
  }
  if (data.balances.goals.length === 0) wsM.addRow(["Sin metas."]);

  // Cuentas
  const wsA = wb.addWorksheet("Cuentas");
  wsA.columns = [{ width: 30 }, { width: 22 }];
  headerRow(wsA, ["Cuenta", `Saldo al ${lastDayLabel(data.month)}`]);
  for (const a of data.balances.accounts) {
    const row = wsA.addRow([a.name, a.balance]);
    money(wsA, row.number, 2, a.balance);
  }
  if (data.balances.accounts.length > 0) {
    const total = data.balances.accounts.reduce((a, x) => a + x.balance, 0);
    const totRow = wsA.addRow(["Total", total]);
    totRow.font = { bold: true };
    money(wsA, totRow.number, 2, total);
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// ---------- Copiar resumen ----------

export function buildSummaryText(data: AnalysisData): string {
  const s = data.summary;
  const lines = [
    `SyncFinanzas — ${monthLabel(data.month)}`,
    `Ingresos: ${fmtMoney(s.income)} · Gastos: ${fmtMoney(s.expense)} · Neto: ${fmtMoney(s.net)}`,
    `Te queda del mes: ${fmtMoney(s.remaining)}`,
  ];
  if (data.taxAvailable) {
    const parts = data.taxByRate
      .filter((r) => r.count > 0)
      .map((r) => `${r.rate}%: ${fmtMoney(r.tax)}`);
    lines.push(`IVA pagado: ${fmtMoney(s.tax)}${parts.length > 0 ? ` (${parts.join(" · ")})` : ""}`);
    // IVA a pagar (mejora #3; desglose del retenido, mejora #10).
    // Guardas por respuestas viejas sin los campos de facturas (la
    // suite de la mejora #2 las usa): sin ellos, la forma vieja; sin
    // acreditable, no se agrega la línea; nunca «$NaN».
    if (s.taxPayable != null) {
      const iv = data.invoices;
      const label = s.taxPayable >= 0 ? "IVA a pagar" : "Saldo a favor";
      const result = fmtMoney(Math.abs(s.taxPayable));
      if (data.invoicesAvailable && s.taxCollected != null && iv != null && iv.transferredVat != null && iv.withheldVat != null && iv.creditableVat != null) {
        lines.push(`${label}: ${result} (cobrado ${fmtMoney(s.taxCollected)} - acreditable ${fmtMoney(iv.creditableVat)}; trasladado ${fmtMoney(iv.transferredVat)} - retenido ${fmtMoney(iv.withheldVat)})`);
      } else if (iv != null && iv.creditableVat != null) {
        lines.push(`${label}: ${result}`);
      }
    }
    // Validación SAT (pista #5): después de la línea de IVA a pagar.
    // Con la guarda de respuestas viejas (sin satValidation, no se agrega).
    if (data.satValidation) {
      const a = data.satValidation.analysis;
      lines.push(`Validación SAT: ${a.counts.vigente} vigentes · ${a.counts.cancelada} canceladas (IVA excluido ${fmtMoney(data.satValidation.excludedVat)}) · IVA a pagar ${fmtMoney(a.efecto.taxPayableAfter)} (antes ${fmtMoney(a.efecto.taxPayableBefore)})`);
    }
  } else {
    lines.push("IVA pagado: no disponible");
  }
  // Deducibles (mejora #6): después de la línea de IVA a pagar. Con
  // la guarda de respuestas viejas (sin los campos, no se agrega).
  if (data.deductibleAvailable && s.deductibleAmount != null && s.nonDeductibleAmount != null) {
    const rev = data.deductibleReview;
    const parts = [`Deducibles: ${fmtMoney(s.deductibleAmount)}`];
    if (rev) {
      parts.push(`Cumplen: ${fmtMoney(rev.okAmount)}`);
      parts.push(`Por revisar: ${fmtMoney(rev.reviewAmount)} (${rev.reviewCount} gastos)`);
    }
    parts.push(`No deducibles: ${fmtMoney(s.nonDeductibleAmount)}`);
    lines.push(parts.join(" · "));
  }
  // ISR (estimado) (pista ISR): después de la línea de deducibles. Con
  // la guarda de respuestas viejas (sin los campos, no se agrega).
  if (data.isr != null && data.taxRegime != null) {
    const isr = data.isr;
    const regimeLabel = data.taxRegime === "resico" ? "RESICO personas físicas" : "Actividad empresarial y profesional";
    lines.push(`Régimen: ${regimeLabel}`);
    lines.push(isr.regime === "resico"
      ? `ISR estimado: ${fmtMoney(isr.isrMonth)} (base ${fmtMoney(isr.baseMonth)} × ${(isr.rateApplied.ratePct ?? 0).toFixed(2)}%)`
      : `ISR estimado: ${fmtMoney(isr.isrMonth)} (base ${fmtMoney(isr.baseMonth)} · tarifa del art. 96)`);
  }
  const top3 = [...data.byCategory].sort((a, b) => b.expense - a.expense).slice(0, 3);
  if (top3.length > 0) {
    lines.push(`Categorías: ${top3.map((c) => `${c.name} ${fmtMoney(c.expense)}`).join(" · ")}`);
  }
  return lines.join("\n");
}

// ---------- Descargas ----------

export function monthPdfFilename(month: string): string {
  return exportFilename(month, "pdf");
}

export function monthXlsxFilename(month: string): string {
  return exportFilename(month, "xlsx");
}
