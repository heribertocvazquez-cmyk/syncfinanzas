// Pestaña «Análisis» (2026-12-05): análisis financiero con IVA del mes.
// Cinco vistas: Resumen del mes, IVA, Tendencias (12 meses),
// Presupuestos y Biblioteca (pista #7: cálculos y bases legales, sin
// servidor). Los importes vienen del servidor (getFinancialAnalysis)
// en moneda del hogar; el IVA nunca entra en saldos, Disponible,
// «Te queda del mes», presupuestos, tandas ni fondos: solo se muestra.
// Datos viejos sin IVA: no se estima nada; se muestra la cobertura
// («12 de 20 gastos con IVA registrado») y, sin IVA en el mes, la
// tarjeta «Sin IVA registrado». Al final de Resumen, la sección
// «Sugerencias»: hasta 3 visibles + «Ver todas (N)», calculadas en el
// cliente con computeSuggestions a partir de la misma respuesta.
// Las sugerencias viven solo aquí: nada va a la campana.
// La tarjeta «IVA a pagar» trae el botón «Fijar en Inicio» (pista #7)
// solo cuando se ve el mes declarado y hoy es día 1–17 del mes de la
// fecha límite: fija una tarjeta en Inicio que se quita sola el día 18.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { money2 } from "../lib/format";
import { computeSuggestions, type AnalysisSuggestion } from "../lib/analysisSuggestions";
import { buildMonthPdf, buildMonthXlsx, buildSummaryText, downloadBlobFile, monthPdfFilename, monthXlsxFilename } from "../lib/monthExport";
import { logUsageEvent } from "../lib/usageLog";
import { BIBLIOTECA_ENTRADAS_ORDENADAS } from "../lib/bibliotecaContable";
import { clearIvaPin, readIvaPin, writeIvaPin } from "../lib/ivaPin";
import { declaredMonthOf, formatMonthEs, isPinWindow, todayYm } from "../lib/ivaReminder";
import { clearIvaReminderChoice, readIvaReminderChoice, writeIvaReminderChoice } from "../lib/ivaReminderPref";
import { FacturasSection } from "./InvoiceSection";
import { DiotSection } from "./DiotSection";

export type AnalysisView = "resumen" | "iva" | "tendencias" | "presupuestos" | "isr" | "diot" | "biblioteca";

const VIEWS: { id: AnalysisView; label: string }[] = [
  { id: "resumen", label: "Resumen del mes" },
  { id: "iva", label: "IVA" },
  { id: "tendencias", label: "Tendencias" },
  { id: "presupuestos", label: "Presupuestos" },
  { id: "isr", label: "ISR" },
  { id: "diot", label: "DIOT" },
  { id: "biblioteca", label: "Biblioteca" },
];

function todayMonth(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}`;
}
function fmtMonth(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const s = new Date(y, (m || 1) - 1, 1).toLocaleDateString("es-MX", { month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function fmtMonthShort(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString("es-MX", { month: "short", year: "numeric" });
}
function fmtShortDate(iso: string): string {
  const [y = 2026, m = 1, day = 1] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, day).toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}
function shiftMonth(ym: string, delta: number): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const d = new Date(y, (m || 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function pctDelta(now: number, prev: number): string | null {
  if (!prev) return null;
  const p = Math.round(((now - prev) / prev) * 1000) / 10;
  return `${p > 0 ? "+" : ""}${p}%`;
}

type TaxByRateRow = { rate: number | null; base: number; tax: number; count: number };

// Tarjeta «IVA por tasa» (2026-12-05, mejora #1 del pull de 1,000): base
// e IVA del mes por tasa 16/8/0, más la fila «Sin tasa» solo cuando tiene
// movimientos (IVA conocido, tasa nula). Las tres tasas se muestran
// siempre, aunque estén en ceros. El total es la suma de las filas. La
// mejora #3 la reutiliza para el IVA cobrado por tasa (prop `title`).
function TaxByRateTable({ taxByRate, title }: { taxByRate: TaxByRateRow[]; title?: string }) {
  const row = (rate: number): TaxByRateRow => taxByRate.find((r) => r.rate === rate) ?? { rate, base: 0, tax: 0, count: 0 };
  const rows = [16, 8, 0].map(row);
  const noRate = taxByRate.find((r) => r.rate == null && r.count > 0);
  const shown = noRate ? [...rows, noRate] : rows;
  const total = shown.reduce((s, r) => ({ base: Math.round((s.base + r.base) * 100) / 100, tax: Math.round((s.tax + r.tax) * 100) / 100, count: s.count + r.count }), { base: 0, tax: 0, count: 0 });
  const label = (r: TaxByRateRow) => (r.rate == null ? "Sin tasa" : r.rate === 0 ? "0% (exento)" : `${r.rate}%`);
  return (
    <div className="rounded-xl border border-[var(--border)] p-3">
      <p className="font-bold">{title ?? "IVA por tasa"}</p>
      <table className="w-full mt-2 text-sm">
        <thead><tr className="text-left text-[var(--dim)]"><th className="font-semibold py-1">Tasa</th><th className="font-semibold py-1 text-right">Base</th><th className="font-semibold py-1 text-right">IVA</th><th className="font-semibold py-1 text-right">Movimientos</th></tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.rate ?? "sin-tasa"} className="border-t border-[var(--border)]"><td className="py-1">{label(r)}</td><td className="py-1 text-right">{money2(r.base)}</td><td className="py-1 text-right font-semibold">{money2(r.tax)}</td><td className="py-1 text-right">{r.count}</td></tr>
          ))}
          <tr className="border-t-2 border-[var(--border)] font-bold"><td className="py-1">Total</td><td className="py-1 text-right">{money2(total.base)}</td><td className="py-1 text-right">{money2(total.tax)}</td><td className="py-1 text-right">{total.count}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

type AnalysisData = NonNullable<Awaited<ReturnType<typeof api.getFinancialAnalysis>>>;

// Tarjeta «IVA a pagar» (2026-12-05, mejora #3 del pull de 1,000;
// desglose del retenido, 2026-12-06, mejora #10): el IVA cobrado del
// mes menos el IVA acreditable de las facturas recibidas (trasladado −
// retenido). El retenido tiene filas propias, siempre visibles,
// incluso en $0.00; la nota del crédito diferido (art. 5, fr. IV,
// LIVA) solo aparece cuando el retenido es mayor a $0.00. El IVA de
// los gastos sin factura NO se resta aquí: vive en la brecha (gastos
// sin factura) y solo el IVA de facturas recibidas es acreditable.
// Negativo = saldo a favor, que se muestra por su valor absoluto,
// nunca como un negativo sin explicar. Segunda tarjeta de la vista
// IVA, después de «IVA por tasa», en ambas ramas. Sin columnas de
// IVA, dice «IVA no disponible». Con facturas canceladas excluidas
// tras confirmar la validación SAT (pista #5), la línea del efecto
// muestra el monto excluido.
// «Fijar en Inicio» (pista #7): solo cuando el mes en pantalla es el
// mes declarado y hoy es día 1–17 del mes de la fecha límite; fija la
// tarjeta en Inicio (preferencia del dispositivo, sin servidor).
// «Descartar» (recorte del paquete contable §5.2): marca como leído
// el aviso del mes y guarda la elección local «descartar»; el ciclo
// del mes queda cerrado (el servidor ya no repite el aviso).
function TaxPayableCard({ d, householdId, month }: { d: AnalysisData; householdId: number; month: string }) {
  const s = d.summary;
  // El pin se lee en cada render (antes de los retornos: las reglas de
  // los hooks no admiten llamadas condicionales).
  const [, setPinTick] = useState(0);
  const pin = readIvaPin();
  const pinned = pin != null && pin.householdId === householdId && pin.month === month;
  const qc = useQueryClient();
  const [, setChoiceTick] = useState(0);
  const choice = readIvaReminderChoice(householdId, month);
  if (!d.taxAvailable) {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">IVA a pagar</p>
        <p className="text-sm text-[var(--dim)] mt-1">IVA no disponible</p>
      </div>
    );
  }
  // Sin los campos (respuesta vieja, como los fixtures de las suites
  // #1 y #2), la tarjeta no se muestra: nunca un «$NaN».
  if (s.taxCollected == null || s.taxPayable == null) return null;
  const creditable = d.invoices.creditableVat;
  const cancelledExcluded = d.invoices.cancelledExcludedVat ?? 0;
  const showPin = month === declaredMonthOf(todayYm()) && isPinWindow(new Date().getDate());
  const togglePin = () => {
    if (pinned) { clearIvaPin(); clearIvaReminderChoice(householdId, month); }
    else { writeIvaPin(householdId, month); writeIvaReminderChoice(householdId, month, "fijar"); }
    setPinTick((t) => t + 1);
    setChoiceTick((t) => t + 1);
  };
  const discard = () => {
    // Marca como leído el aviso sin leer del mes, si lo hay en la
    // caché de notificaciones (el aviso lleva «de {mes} de {año}» en
    // el cuerpo). Sin caché no hay aviso que marcar.
    try {
      const key = `de ${formatMonthEs(month).toLowerCase()}`;
      const cached = qc.getQueryData<{ notifications: { id: number; type: string; body: string; isRead: number }[] }>(["notifications"]);
      const n = (cached?.notifications ?? []).find((x) => x.type === "recordatorio_iva" && !x.isRead && (x.body || "").includes(key));
      if (n) {
        void api.markNotificationRead({ id: n.id })
          .then(() => qc.invalidateQueries({ queryKey: ["notifications"] }))
          .catch(() => {});
      }
    } catch { /* sin caché no hay aviso que marcar */ }
    writeIvaReminderChoice(householdId, month, "descartar");
    setChoiceTick((t) => t + 1);
  };
  return (
    <div className="rounded-xl border-2 border-[var(--gold)] p-3">
      <p className="font-bold">IVA a pagar</p>
      <div className="mt-2 text-sm">
        <div className="flex justify-between"><span>IVA cobrado</span><span className="font-bold">{money2(s.taxCollected)}</span></div>
        <p className="text-xs text-[var(--dim)] mt-0.5">{s.collectedWithTaxCount === 0 ? "Sin ingresos con IVA registrado" : `${s.collectedWithTaxCount} de ${s.totalIncomeCount} ingresos con IVA registrado (${money2(s.collectedWithTaxAmount)}) · ${s.collectedWithoutTaxCount} sin IVA (${money2(s.collectedWithoutTaxAmount)})`}</p>
        <div className="flex justify-between mt-2"><span>IVA trasladado (facturas)</span><span className="font-bold">{money2(d.invoices.transferredVat)}</span></div>
        <div className="flex justify-between"><span>menos: IVA retenido</span><span className="font-bold">{money2(d.invoices.withheldVat)}</span></div>
        <div className="flex justify-between"><span>IVA acreditable</span><span className="font-bold">{money2(creditable)}</span></div>
        {cancelledExcluded > 0 && (
          <p className="text-xs text-[var(--dim)] mt-0.5">Trasladado {money2(d.invoices.transferredVat)} · Canceladas −{money2(cancelledExcluded)} · Retenido {money2(d.invoices.withheldVat)} · Acreditable {money2(creditable)}</p>
        )}
      </div>
      <p className="text-lg font-extrabold mt-3">{s.taxPayable >= 0 ? `IVA a pagar ${money2(s.taxPayable)}` : `Saldo a favor ${money2(-s.taxPayable)}`}</p>
      {showPin && choice !== "descartar" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={pinned} onClick={togglePin} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">
            {pinned ? "Fijado en Inicio" : "Fijar en Inicio"}
          </button>
          <button type="button" onClick={discard} className="px-3 py-1.5 text-sm font-bold text-[var(--dim)]">
            Descartar
          </button>
        </div>
      )}
      {showPin && choice === "descartar" && (
        <p className="text-sm text-[var(--dim)] mt-3">Descartado — no se le volverá a recordar este mes.</p>
      )}
      {s.taxCollected > 0 && (
        <div className="mt-3">
          <TaxByRateTable taxByRate={d.taxCollectedByRate ?? []} title="IVA cobrado por tasa" />
        </div>
      )}
      <p className="text-xs text-[var(--dim)] mt-3">Solo el IVA de las facturas recibidas es acreditable; el IVA de gastos sin factura no se resta aquí.{d.invoices.withheldVat > 0 ? " El retenido ya está restado dentro del acreditable y no se resta dos veces. El IVA retenido se acredita en la declaración del mes siguiente al entero (art. 5, fr. IV, LIVA); la app no lo arrastra sola: anótelo para su contador." : ""}</p>
      <p className="text-xs text-[var(--dim)] mt-2">La fecha límite es el día 17. Según el sexto dígito de su RFC puede tener días hábiles adicionales (Decreto del 26 de diciembre de 2013, art. 5.1): consúltelo con su contador.</p>
    </div>
  );
}

// Tarjeta «Gastos deducibles» (2026-12-06, mejora #6 del pull de
// 1,000): los gastos del mes marcados deducibles para ISR, con la
// revisión según las reglas generales del SAT (art. 27, fr. III,
// LISR) como lista de revisión, no como veredicto. Deducible (ISR)
// NO es acreditable (IVA): la marca no cambia el IVA a pagar, el IVA
// acreditable, los saldos ni los presupuestos. Solo en Resumen, nunca
// en la vista IVA. Sin la columna, dice «Deducibles no disponibles».
// Sin los campos (respuesta vieja), la tarjeta no se muestra: nunca
// un «$NaN». Sin `deductibleReview` pero con los totales, muestra los
// totales y «Revisión no disponible».
function DeductibleCard({ d }: { d: AnalysisData }) {
  const s = d.summary;
  if (d.deductibleAvailable == null) return null;
  if (!d.deductibleAvailable) {
    return (
      <div id="deducibles" className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">Gastos deducibles</p>
        <p className="text-sm text-[var(--dim)] mt-1">Deducibles no disponibles: falta aplicar la migración en la base de datos (add-movements-deductible.sql).</p>
      </div>
    );
  }
  if (s.deductibleAmount == null || s.deductibleCount == null || s.nonDeductibleAmount == null || s.nonDeductibleCount == null || s.markedExpenseCount == null || s.unmarkedExpenseAmount == null) return null;
  const review = d.deductibleReview;
  const toReview = review ? review.items.filter((it) => it.reasons.length > 0) : [];
  const okItems = review ? review.items.filter((it) => it.reasons.length === 0) : [];
  const reasonLabel = (r: string) => (r === "sin_factura" ? "Sin factura" : "Efectivo mayor a $2,000");
  return (
    <div id="deducibles" className="rounded-xl border border-[var(--border)] p-3">
      <p className="font-bold">Gastos deducibles</p>
      <p className="text-xs text-[var(--dim)] mt-1">La marca es para ISR, no es IVA acreditable: no cambia el IVA a pagar, el IVA acreditable, los saldos ni los presupuestos.</p>
      <p className="font-bold text-lg mt-2">Deducibles {money2(s.deductibleAmount)} <span className="text-sm font-normal text-[var(--dim)]">({s.deductibleCount} {s.deductibleCount === 1 ? "gasto" : "gastos"})</span></p>
      {review && (
        <p className="text-sm mt-1">
          <span className="text-[var(--accent)] font-semibold">Cumplen {money2(review.okAmount)}</span> ({review.okCount} {review.okCount === 1 ? "gasto" : "gastos"}) ·{" "}
          <span className="text-[var(--gold)] font-semibold">Por revisar {money2(review.reviewAmount)}</span> ({review.reviewCount} {review.reviewCount === 1 ? "gasto" : "gastos"})
        </p>
      )}
      <p className="text-sm mt-1">No deducibles {money2(s.nonDeductibleAmount)} ({s.nonDeductibleCount} {s.nonDeductibleCount === 1 ? "gasto" : "gastos"})</p>
      <p className="text-sm text-[var(--dim)] mt-1">{s.markedExpenseCount} de {s.totalExpenseCount} gastos con marca · {s.totalExpenseCount - s.markedExpenseCount} sin marca ({money2(s.unmarkedExpenseAmount)})</p>
      {review ? (
        <>
          {toReview.length === 0 ? (
            <p className="text-sm mt-2">Sin gastos por revisar este mes.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {toReview.map((it) => (
                <li key={it.movementId} className="text-sm">
                  <span className="flex justify-between gap-2"><span className="font-semibold">{it.concept}</span><span>{money2(it.amount)}</span></span>
                  <span className="text-xs text-[var(--dim)]">{fmtShortDate(it.date)} · {it.reasons.map(reasonLabel).join(" · ")}</span>
                </li>
              ))}
            </ul>
          )}
          {okItems.length > 0 && (
            <p className="text-sm text-[var(--dim)] mt-2">Cumplen: {okItems.map((it) => `${it.concept} ${money2(it.amount)}`).join(", ")}.</p>
          )}
        </>
      ) : (
        <p className="text-sm text-[var(--dim)] mt-2">Revisión no disponible.</p>
      )}
      <p className="text-xs text-[var(--dim)] mt-2">Recomendación según las reglas generales del SAT (art. 27 LISR): un gasto deducible necesita su CFDI y, si pasa de $2,000, pagarse por un medio rastreable. Depende de su régimen; no es asesoría fiscal y la decisión es suya o de su contador. Esto no es una declaración: solo suma los gastos marcados del mes.</p>
    </div>
  );
}

const REGIME_LABELS: Record<"resico" | "actividad_empresarial", string> = {
  resico: "RESICO personas físicas",
  actividad_empresarial: "Actividad empresarial y profesional",
};

function fmtLongDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
}

// Vista «ISR» (2026-12-06, pista ISR del paquete contable): estimación
// del ISR del mes y del acumulado del ejercicio con el régimen elegido
// una vez (solo el administrador). V1 estima solo RESICO y actividad
// empresarial y profesional; arrendamiento y asalariado no se ofrecen.
// Esto no es una declaración ni asesoría fiscal. El ISR a pagar del
// mes NO se calcula en v1 (la app no guarda pagos provisionales
// anteriores ni retenciones): se muestra «sin dato», nunca un número
// sin esa resta. Sin premium, sin régimen, en moneda distinta de MXN
// o sin IVA/deducibles, la vista dice el motivo exacto, nunca «$NaN».
// Sin los campos (respuesta vieja), muestra «ISR no disponible».
function IsrView({ d, householdId, onSaved, onShowDeductibles }: { d: AnalysisData; householdId: number; onSaved: () => void; onShowDeductibles: () => void }) {
  const [selected, setSelected] = useState<"resico" | "actividad_empresarial" | null>(null);
  const [resicoConfirmed, setResicoConfirmed] = useState(false);
  const [showSelector, setShowSelector] = useState(false);
  const [confirmChange, setConfirmChange] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const s = d.summary;
  const isAdmin = d.isAdmin ?? false;
  const canSave = selected != null && (selected !== "resico" || resicoConfirmed) && !saving;
  const saveRegime = async () => {
    if (selected == null || !canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      await api.setTaxRegime({ householdId, regime: selected });
      setShowSelector(false);
      setConfirmChange(false);
      setSelected(null);
      setResicoConfirmed(false);
      onSaved();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "No se pudo guardar el régimen.");
    } finally {
      setSaving(false);
    }
  };
  const selector = (
    <div className="space-y-3">
      <p className="text-sm text-[var(--dim)]">Elija su régimen una vez: la app estima el ISR con los ingresos y los gastos marcados deducibles.</p>
      <button
        type="button"
        onClick={() => setSelected("resico")}
        aria-pressed={selected === "resico"}
        className={`w-full text-left rounded-xl border p-3 ${selected === "resico" ? "border-2 border-[var(--accent)]" : "border-[var(--border)]"}`}
      >
        <p className="font-bold">RESICO personas físicas</p>
        <p className="text-sm mt-1">Tasa baja sobre lo que usted cobró, sin restar gastos.</p>
        <p className="text-sm text-[var(--dim)] mt-1">ISR = ingresos sin IVA × tasa (1% a 2.5%)</p>
      </button>
      <button
        type="button"
        onClick={() => setSelected("actividad_empresarial")}
        aria-pressed={selected === "actividad_empresarial"}
        className={`w-full text-left rounded-xl border p-3 ${selected === "actividad_empresarial" ? "border-2 border-[var(--accent)]" : "border-[var(--border)]"}`}
      >
        <p className="font-bold">Actividad empresarial y profesional</p>
        <p className="text-sm mt-1">Tarifa progresiva sobre la utilidad: ingresos menos deducciones.</p>
        <p className="text-sm text-[var(--dim)] mt-1">ISR = tarifa del art. 96 sobre (ingresos sin IVA − deducciones que cumplen)</p>
      </button>
      <p className="text-sm text-[var(--dim)]">Arrendamiento y asalariado no se estiman en esta versión: la app no tiene los datos que esos regímenes necesitan. El detalle está en la Biblioteca.</p>
      {selected === "resico" && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={resicoConfirmed} onChange={(e) => setResicoConfirmed(e.target.checked)} className="mt-1" />
          <span>Confirmo que mis ingresos del ejercicio anterior no pasaron de $3,500,000.00</span>
        </label>
      )}
      {isAdmin ? (
        <>
          <button type="button" onClick={() => void saveRegime()} disabled={!canSave} className="px-3 py-1.5 rounded-full border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold disabled:opacity-50">
            {saving ? "Guardando…" : "Guardar mi régimen"}
          </button>
          {saveError && <p className="text-sm text-[var(--red)]">{saveError}</p>}
        </>
      ) : (
        <p className="text-sm text-[var(--dim)]">Solo el administrador del hogar puede elegir el régimen.</p>
      )}
    </div>
  );
  if (d.isrPremium == null || d.taxRegime === undefined) {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">ISR estimado</p>
        <p className="text-sm text-[var(--dim)] mt-1">ISR no disponible.</p>
      </div>
    );
  }
  if (!d.isrPremium) {
    return (
      <div className="rounded-xl border-2 border-[var(--gold)] p-3">
        <p className="font-bold">Estimación de ISR — parte del plan Familiar ($56.84 al mes, con 30 días gratis).</p>
        {d.isrUnavailableReason === "sin_columnas" && (
          <p className="text-sm text-[var(--dim)] mt-1">ISR no disponible: falta aplicar la migración en la base de datos (add-households-tax-regime.sql).</p>
        )}
      </div>
    );
  }
  if (d.isrUnavailableReason === "moneda_no_mxn") {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">ISR estimado</p>
        <p className="text-sm text-[var(--dim)] mt-1">La estimación de ISR solo está disponible para hogares en pesos (MXN): las tarifas son en pesos.</p>
      </div>
    );
  }
  if (d.isrUnavailableReason === "sin_iva") {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">ISR estimado</p>
        <p className="text-sm text-[var(--dim)] mt-1">ISR no disponible: sin IVA registrado no se conocen los ingresos sin IVA.</p>
      </div>
    );
  }
  if (d.isrUnavailableReason === "sin_deducible") {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">ISR estimado</p>
        <p className="text-sm text-[var(--dim)] mt-1">ISR no disponible: falta aplicar la migración en la base de datos (add-movements-deductible.sql).</p>
      </div>
    );
  }
  if (d.taxRegime == null || d.isr == null) {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">ISR estimado</p>
        <div className="mt-2">{selector}</div>
      </div>
    );
  }
  const isr = d.isr;
  const regimeLabel = REGIME_LABELS[isr.regime];
  const rateLine = isr.rateApplied.kind === "resico"
    ? `${(isr.rateApplied.ratePct ?? 0).toFixed(2)}% — ingresos hasta ${money2(isr.rateApplied.upTo ?? 0)}`
    : isr.baseMonth <= 0
      ? null
      : `Cuota fija ${money2(isr.rateApplied.fixed ?? 0)} + ${(isr.rateApplied.pct ?? 0).toFixed(2)}% sobre el excedente de ${money2(isr.rateApplied.lower ?? 0)}`;
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="text-sm"><span className="font-bold">Régimen: {regimeLabel}</span>{d.taxRegimeSetAt ? ` · elegido el ${fmtLongDate(d.taxRegimeSetAt)}` : ""}</p>
        {isAdmin && !showSelector && !confirmChange && (
          <button type="button" onClick={() => setConfirmChange(true)} className="mt-2 px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Cambiar</button>
        )}
        {confirmChange && (
          <div className="mt-3 rounded-xl border border-[var(--border)] p-3">
            <p className="text-sm">Al cambiar el régimen, la estimación se recalcula con las reglas del nuevo régimen. Sus movimientos y sus marcas no cambian.</p>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => { setConfirmChange(false); setShowSelector(true); }} className="px-3 py-1.5 rounded-full border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold">Cambiar régimen</button>
              <button type="button" onClick={() => setConfirmChange(false)} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Cancelar</button>
            </div>
          </div>
        )}
        {showSelector && <div className="mt-3">{selector}</div>}
      </div>

      {!showSelector && (
        <>
          <div className="rounded-xl border-2 border-[var(--accent)] p-3">
            <p className="font-bold">ISR estimado del mes</p>
            {isr.baseMonth <= 0 ? (
              <p className="font-bold text-lg mt-2">Sin base gravable este mes</p>
            ) : (
              <p className="font-bold text-lg mt-2">ISR estimado: {money2(isr.isrMonth)}</p>
            )}
            <div className="mt-2 text-sm">
              <div className="flex justify-between"><span>Ingresos del mes</span><span className="font-bold">{money2(s.income)}</span></div>
              <div className="flex justify-between mt-1"><span>Menos: IVA cobrado</span><span className="font-bold">−{money2(isr.taxCollected)}</span></div>
              <div className="flex justify-between mt-1"><span>Ingresos sin IVA</span><span className="font-bold">{money2(isr.incomeWithoutVat)}</span></div>
              <p className="text-xs text-[var(--dim)] mt-0.5">{isr.collectedWithTaxCount} de {isr.totalIncomeCount} ingresos con IVA registrado</p>
              {isr.regime === "actividad_empresarial" && (
                <>
                  <div className="flex justify-between mt-1"><span>Menos: deducciones que cumplen</span><span className="font-bold">−{money2(isr.deductibleOkAmount)}</span></div>
                  <p className="text-xs text-[var(--dim)] mt-0.5">{isr.deductibleOkCount} {isr.deductibleOkCount === 1 ? "gasto" : "gastos"} · Por revisar: {money2(isr.deductibleReviewAmount)} ({isr.deductibleReviewCount} {isr.deductibleReviewCount === 1 ? "gasto" : "gastos"}) — no restan hasta que su contador los valide</p>
                  {isr.deductibleReviewAmount > 0 && (
                    <button type="button" onClick={onShowDeductibles} className="text-sm font-bold text-[var(--accent)] mt-1">Ver los deducibles por revisar</button>
                  )}
                  <div className="flex justify-between mt-1"><span>Base</span><span className="font-bold">{money2(isr.baseMonth)}</span></div>
                </>
              )}
              {isr.regime === "resico" && (
                <div className="flex justify-between mt-1"><span>Base</span><span className="font-bold">{money2(isr.baseMonth)}</span></div>
              )}
              {rateLine && (
                <div className="flex justify-between mt-1"><span>Tasa / tarifa aplicada</span><span className="font-bold text-right">{rateLine}</span></div>
              )}
              <div className="flex justify-between mt-1"><span>ISR estimado del mes</span><span className="font-bold">{money2(isr.isrMonth)}</span></div>
            </div>
            {isr.regime === "resico" && (
              <p className="text-sm text-[var(--dim)] mt-2">En RESICO no se restan gastos: sus {money2(s.deductibleAmount ?? 0)} deducibles no bajan este ISR.</p>
            )}
            {isr.regime === "actividad_empresarial" && (
              <p className="text-xs text-[var(--dim)] mt-2">Referencia del mes. El pago provisional es acumulativo: este número no es lo que se paga.</p>
            )}
          </div>

          {isr.regime === "actividad_empresarial" && isr.deductibleReviewAmount > 0 && isr.baseMonthAllDeductible != null && isr.isrMonthAllDeductible != null && (
            <div className="rounded-xl border border-[var(--border)] p-3">
              <p className="font-bold">Si su contador valida los gastos por revisar</p>
              <div className="mt-2 text-sm">
                <div className="flex justify-between"><span>Base</span><span className="font-bold">{money2(isr.baseMonthAllDeductible)}</span></div>
                <div className="flex justify-between mt-1"><span>ISR estimado del mes</span><span className="font-bold">{money2(isr.isrMonthAllDeductible)}</span></div>
              </div>
              <p className="text-sm text-[var(--dim)] mt-1">Validar los {money2(isr.deductibleReviewAmount)} por revisar bajaría el ISR estimado del mes en {money2(Math.max(0, Math.round((isr.isrMonth - isr.isrMonthAllDeductible) * 100) / 100))}.</p>
            </div>
          )}

          <div className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-bold">Acumulado del ejercicio</p>
            {isr.regime === "resico" ? (
              <>
                <p className="text-sm text-[var(--dim)] mt-1">Pagos mensuales definitivos (art. 113-E): el acumulado es la suma de los pagos del año.</p>
                <p className="text-sm mt-2">ISR acumulado de enero a {fmtMonth(d.month).toLowerCase()}: <span className="font-bold">{money2(isr.isrAccumulated ?? 0)}</span> ({isr.monthsCounted} {isr.monthsCounted === 1 ? "mes" : "meses"})</p>
              </>
            ) : (
              <>
                <div className="mt-2 text-sm">
                  <div className="flex justify-between"><span>Ingresos sin IVA acumulados</span><span className="font-bold">{money2(isr.ytdIncomeWithoutVat)}</span></div>
                  <div className="flex justify-between mt-1"><span>Deducciones que cumplen acumuladas</span><span className="font-bold">−{money2(isr.ytdDeductibleOk)}</span></div>
                  <div className="flex justify-between mt-1"><span>Base acumulada</span><span className="font-bold">{money2(isr.ytdBase)}</span></div>
                  {isr.isrAccumulated != null ? (
                    <div className="flex justify-between mt-1"><span>ISR acumulado del ejercicio</span><span className="font-bold">{money2(isr.isrAccumulated)}</span></div>
                  ) : (
                    <p className="text-sm text-[var(--dim)] mt-1">El acumulado del ejercicio necesita las tarifas del art. 106 de febrero a noviembre, pendientes de verificación con el contador.</p>
                  )}
                </div>
                <p className="text-sm mt-2">Menos: pagos provisionales anteriores y retenciones: sin dato — la app no los guarda. Réstelos con su contador.</p>
                <p className="text-sm font-bold mt-1">ISR a pagar en el mes: no calculado</p>
              </>
            )}
            <p className="text-xs text-[var(--dim)] mt-2">El acumulado necesita los meses de enero al mes actual: si un mes no tiene movimientos registrados, suma $0.00.</p>
          </div>
        </>
      )}

      <p className="text-xs text-[var(--dim)]">Estimación con los movimientos registrados en la app. No es asesoría fiscal y la decisión es suya o de su contador. Esto no es una declaración: la declaración se presenta en el portal del SAT a más tardar el día 17 del mes siguiente.</p>
    </div>
  );
}

export function AnalisisTab({ householdId, isAdmin, onGoMovements, initialView, initialMonth, onViewChange }: { householdId: number; isAdmin: boolean; onGoMovements?: () => void; initialView?: AnalysisView; initialMonth?: string; onViewChange?: (view: AnalysisView) => void }) {
  const [month, setMonth] = useState(initialMonth ?? todayMonth);
  const [view, setView] = useState<AnalysisView>(initialView ?? "resumen");
  const [detailCat, setDetailCat] = useState<number | null>(null);
  const [showAllSug, setShowAllSug] = useState(false);
  // Desplegable de vistas (2026-12-06): las 7 píldoras se veían dispersas
  // en dos filas; el botón muestra solo la vista actual y la lista se abre
  // bajo él, con el patrón de MonthPicker (overlay fijo, Escape, panel
  // role="dialog" anclado a la izquierda).
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  useEffect(() => {
    if (!viewMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setViewMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [viewMenuOpen]);
  const currentViewLabel = VIEWS.find((v) => v.id === view)?.label ?? "Resumen del mes";
  const [exporting, setExporting] = useState<"pdf" | "xlsx" | "copy" | null>(null);
  const [exportError, setExportError] = useState(false);
  const [copied, setCopied] = useState(false);
  // Cambiar de vista avisa al padre (App) para que el cajón marque la
  // fila de Finanzas que toca (pista #7).
  const changeView = (v: AnalysisView) => { setView(v); setDetailCat(null); onViewChange?.(v); };
  const q = useQuery({
    queryKey: ["analisis", householdId, month],
    queryFn: () => api.getFinancialAnalysis({ householdId, month }),
  });
  const d = q.data;
  const s = d?.summary;
  // Desplegable según el plan (2026-12-06): sin plan el desplegable muestra
  // solo las 4 vistas libres; con plan se suman ISR, DIOT y Biblioteca.
  // El candado sigue en el servidor y dentro de cada vista; aquí solo se
  // filtra la lista. Mientras el análisis carga (d indefinido), 4
  // (fail-closed): nunca se muestran las 3 premium antes de que el
  // servidor confirme el plan.
  const FREE_VIEW_IDS: AnalysisView[] = ["resumen", "iva", "tendencias", "presupuestos"];
  const visibleViews = VIEWS.filter((v) => FREE_VIEW_IDS.includes(v.id) || d?.isrPremium === true);
  const top3 = d ? d.byCategory.slice(0, 3) : [];
  const last3 = d ? d.series.slice(-3) : [];
  const maxSeries = d ? Math.max(1, ...d.series.map((m) => Math.max(m.income, m.expense))) : 1;
  const maxTax = d ? Math.max(1, ...d.series.map((m) => m.tax)) : 1;
  const suggestions = d ? computeSuggestions(d) : [];
  const visibleSuggestions = showAllSug ? suggestions : suggestions.slice(0, 3);
  // Detalle de una categoría fuera de las 3 primeras (la acción de una
  // sugerencia puede apuntar a ella): se muestra bajo la lista.
  const detailCatOutside = d && detailCat !== null && !top3.some((c) => c.categoryId === detailCat)
    ? d.byCategory.find((c) => c.categoryId === detailCat)
    : undefined;
  const handleSuggestion = (sg: AnalysisSuggestion) => {
    switch (sg.target.kind) {
      case "presupuestos":
        changeView("presupuestos");
        break;
      case "iva-facturas":
        changeView("iva");
        window.setTimeout(() => { document.getElementById("facturas")?.scrollIntoView?.(); }, 60);
        break;
      case "categoria":
        setDetailCat(sg.target.categoryId);
        break;
      case "movimientos":
        onGoMovements?.();
        break;
      case "deducibles":
        changeView("resumen");
        window.setTimeout(() => { document.getElementById("deducibles")?.scrollIntoView?.(); }, 60);
        break;
      case "isr":
        setView("isr");
        break;
      case "tendencias":
        changeView("tendencias");
        break;
    }
  };
  // Exportar el mes (mejora #2 del pull de 1,000): el archivo se genera
  // en el teléfono con los datos del mes en pantalla; nada se sube al
  // servidor. Mientras genera, los tres botones se deshabilitan.
  const exportBusy = exporting != null;
  const handleExportPdf = async () => {
    if (!d || exportBusy) return;
    setExporting("pdf");
    setExportError(false);
    try {
      const blob = await buildMonthPdf(d);
      downloadBlobFile(monthPdfFilename(d.month), blob);
      logUsageEvent(householdId, "analisis", "exportar_pdf");
    } catch {
      setExportError(true);
    } finally {
      setExporting(null);
    }
  };
  const handleExportXlsx = async () => {
    if (!d || exportBusy) return;
    setExporting("xlsx");
    setExportError(false);
    try {
      const blob = await buildMonthXlsx(d);
      downloadBlobFile(monthXlsxFilename(d.month), blob);
      logUsageEvent(householdId, "analisis", "exportar_excel");
    } catch {
      setExportError(true);
    } finally {
      setExporting(null);
    }
  };
  const handleCopySummary = async () => {
    if (!d || exportBusy) return;
    setExporting("copy");
    setExportError(false);
    try {
      await navigator.clipboard.writeText(buildSummaryText(d));
      logUsageEvent(householdId, "analisis", "copiar_resumen");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setExportError(true);
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-bold">Análisis</h2>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Mes anterior" onClick={() => setMonth((m) => shiftMonth(m, -1))} className="w-9 h-9 rounded-full border border-[var(--border)] font-bold text-lg leading-none">‹</button>
          <span className="min-w-28 text-center font-bold">{d ? fmtMonth(d.month) : fmtMonth(month)}</span>
          <button type="button" aria-label="Mes siguiente" onClick={() => setMonth((m) => shiftMonth(m, 1))} className="w-9 h-9 rounded-full border border-[var(--border)] font-bold text-lg leading-none">›</button>
        </div>
      </div>

      <div className="relative" data-popover-open={viewMenuOpen ? "" : undefined}>
        <button
          type="button"
          aria-label={`Cambiar vista, actualmente ${currentViewLabel}`}
          aria-haspopup="dialog"
          aria-expanded={viewMenuOpen}
          onClick={() => setViewMenuOpen((o) => !o)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-sm bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)] font-bold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          {currentViewLabel}{" "}
          <svg
            aria-hidden="true"
            className="inline w-3.5 h-3.5 -mt-0.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        {viewMenuOpen && (
          <>
            <div
              aria-hidden="true"
              className="fixed inset-0 z-40"
              onClick={() => setViewMenuOpen(false)}
            />
            <div
              role="dialog"
              aria-label="Elegir vista del análisis"
              className="absolute left-0 top-full mt-2 z-50 w-[min(288px,100%)] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-2xl"
            >
              {visibleViews.map((v) => {
                const active = view === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    aria-pressed={active}
                    autoFocus={active}
                    onClick={() => { changeView(v.id); setViewMenuOpen(false); }}
                    className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2.5 rounded-xl text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${active ? "bg-[var(--accent)] text-[var(--accent-text)] font-bold" : ""}`}
                  >
                    <span>{v.label}</span>
                    {active && <span aria-hidden="true">✓</span>}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {q.isPending && <p className="text-sm text-[var(--dim)]">Cargando análisis…</p>}
      {q.isError && (
        <div className="rounded-xl border border-[var(--border)] p-3">
          <p className="text-sm">No se pudo cargar el análisis. Inténtelo de nuevo.</p>
          <button type="button" onClick={() => void q.refetch()} className="mt-2 px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Reintentar</button>
        </div>
      )}

      {d && !d.taxAvailable && (
        <p className="rounded-xl border border-[var(--gold)] bg-[var(--surface2)] p-3 text-sm font-bold" role="note">
          IVA no disponible: falta aplicar la migración en la base de datos (add-movements-iva.sql).
        </p>
      )}

      {d && s && view === "resumen" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-bold">Exportar mes</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => void handleExportPdf()} disabled={exportBusy} className={`px-3 py-1.5 rounded-full border text-sm font-bold ${exporting === "pdf" ? "bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)]" : "border-[var(--border)]"}`}>
                {exporting === "pdf" ? "Generando…" : "PDF"}
              </button>
              <button type="button" onClick={() => void handleExportXlsx()} disabled={exportBusy} className={`px-3 py-1.5 rounded-full border text-sm font-bold ${exporting === "xlsx" ? "bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)]" : "border-[var(--border)]"}`}>
                {exporting === "xlsx" ? "Generando…" : "Excel"}
              </button>
              <button type="button" onClick={() => void handleCopySummary()} disabled={exportBusy} className={`px-3 py-1.5 rounded-full border text-sm font-bold ${exporting === "copy" ? "bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)]" : "border-[var(--border)]"}`}>
                {copied ? "Copiado" : exporting === "copy" ? "Generando…" : "Copiar resumen"}
              </button>
            </div>
            {exportError && <p className="text-sm text-[var(--red)] mt-2">No se pudo generar el archivo. Inténtelo de nuevo.</p>}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--dim)]">Ingresos</p><p className="font-bold">{money2(s.income)}</p></div>
            <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--dim)]">Gastos</p><p className="font-bold">{money2(s.expense)}</p></div>
            <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--dim)]">Neto</p><p className="font-bold">{money2(s.net)}</p></div>
            <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--dim)]">Te queda del mes</p><p className="font-bold">{money2(s.remaining)}</p></div>
          </div>

          {d.taxAvailable && (
            <div className="rounded-xl border border-[var(--gold)] p-3">
              <p className="text-xs text-[var(--dim)]">IVA pagado</p>
              <p className="font-bold text-lg">{money2(s.tax)}</p>
              <p className="text-sm text-[var(--dim)]">
                {s.taxPctOfExpense}% del gasto · {s.withTaxCount} de {s.totalExpenseCount} gastos con IVA registrado ({money2(s.withTaxAmount)}) · {s.withoutTaxCount} sin IVA ({money2(s.withoutTaxAmount)})
              </p>
              {s.taxPayable != null && <p className="text-sm font-semibold mt-1">{s.taxPayable >= 0 ? `IVA a pagar: ${money2(s.taxPayable)}` : `Saldo a favor: ${money2(-s.taxPayable)}`}</p>}
            </div>
          )}

          <DeductibleCard d={d} />

          <div className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-bold">Por categoría</p>
            {top3.length === 0 && <p className="text-sm text-[var(--dim)] mt-1">Sin gastos en el mes.</p>}
            <ul className="mt-2 space-y-2">
              {top3.map((c) => (
                <li key={c.categoryId ?? 0}>
                  <button type="button" aria-expanded={detailCat === c.categoryId} onClick={() => setDetailCat((cur) => (cur === c.categoryId ? null : c.categoryId))} className="w-full text-left">
                    <span className="flex justify-between gap-2 text-sm"><span className="font-semibold">{c.name}</span><span>{money2(c.expense)}</span></span>
                    <span className="flex justify-between gap-2 text-xs text-[var(--dim)]"><span>IVA</span><span>{money2(c.tax)}</span></span>
                  </button>
                  {detailCat === c.categoryId && (
                    <p className="text-xs text-[var(--dim)] mt-1">De lo gastado en {c.name}, {money2(c.tax)} fue IVA ({c.expense > 0 ? Math.round(c.tax / c.expense * 10000) / 100 : 0}% del gasto de la categoría).</p>
                  )}
                </li>
              ))}
            </ul>
            {detailCatOutside && (
              <p className="text-xs text-[var(--dim)] mt-2">De lo gastado en {detailCatOutside.name}, {money2(detailCatOutside.tax)} fue IVA ({detailCatOutside.expense > 0 ? Math.round(detailCatOutside.tax / detailCatOutside.expense * 10000) / 100 : 0}% del gasto de la categoría).</p>
            )}
          </div>

          {d.budgets.length > 0 && (
            <div className="rounded-xl border border-[var(--border)] p-3">
              <p className="font-bold">Presupuestos</p>
              <ul className="mt-2 space-y-2">
                {d.budgets.map((b) => (
                  <li key={b.id} className="text-sm">
                    <span className="flex justify-between gap-2"><span className="font-semibold">{b.name}</span><span>{money2(b.spent)} de {money2(b.amount)}</span></span>
                    <span className="mt-1 block h-2 rounded-full bg-[var(--surface2)] overflow-hidden"><span className="block h-full bg-[var(--accent)]" style={{ width: `${Math.min(100, b.pct)}%` }} /></span>
                    {d.taxAvailable && b.tax > 0 && <span className="text-xs text-[var(--dim)]">de lo gastado, {money2(b.tax)} fue IVA</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-bold">Variación vs el mes anterior</p>
            <p className="text-sm mt-1">Gastos: {money2(s.expense)} frente a {money2(s.prevMonthExpense)}{pctDelta(s.expense, s.prevMonthExpense) ? ` (${pctDelta(s.expense, s.prevMonthExpense)})` : ""}</p>
            {d.taxAvailable && <p className="text-sm">IVA: {money2(s.tax)} frente a {money2(s.prevMonthTax)}{pctDelta(s.tax, s.prevMonthTax) ? ` (${pctDelta(s.tax, s.prevMonthTax)})` : ""}</p>}
          </div>

          <div className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-bold">Sugerencias</p>
            {suggestions.length === 0 ? (
              <p className="text-sm text-[var(--dim)] mt-1">Este mes no hay sugerencias nuevas.</p>
            ) : (
              <>
                <ul className="mt-2 space-y-3">
                  {visibleSuggestions.map((sg) => (
                    <li key={sg.id} className="text-sm">
                      <p className="font-semibold">{sg.title}</p>
                      <p className="text-[var(--dim)]">{sg.detail}</p>
                      <button type="button" onClick={() => handleSuggestion(sg)} className="font-bold text-[var(--accent)]">{sg.actionLabel}</button>
                    </li>
                  ))}
                </ul>
                {suggestions.length > 3 && (
                  <button type="button" onClick={() => setShowAllSug((v) => !v)} className="mt-2 text-sm font-bold text-[var(--accent)]">
                    {showAllSug ? "Ver menos" : `Ver todas (${suggestions.length})`}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {d && s && view === "iva" && (
        <div className="space-y-4">
          {d.taxAvailable && s.tax === 0 && s.totalExpenseCount > 0 ? (
            <>
              <TaxByRateTable taxByRate={d.taxByRate ?? []} />
              <TaxPayableCard d={d} householdId={householdId} month={month} />
              <div className="rounded-xl border border-[var(--border)] p-3">
                <p className="font-bold">Sin IVA registrado</p>
                <p className="text-sm text-[var(--dim)] mt-1">No se estima IVA de estos gastos: solo se suma el IVA registrado.</p>
                <p className="text-sm text-[var(--dim)] mt-1">Todavía no hay IVA registrado. Agregue la tasa al registrar un gasto o un ingreso, o lea el comprobante.</p>
              </div>
            </>
          ) : (
            <>
              {d.taxAvailable && <TaxByRateTable taxByRate={d.taxByRate ?? []} />}
              <TaxPayableCard d={d} householdId={householdId} month={month} />
              <div className="rounded-xl border border-[var(--border)] p-3">
                <p className="font-bold">IVA pagado · últimos 3 meses</p>
                <div className="mt-3 flex items-end gap-3 h-28">
                  {last3.map((m) => (
                    <div key={m.month} className="flex-1 flex flex-col items-center gap-1">
                      <span className="text-xs font-bold">{money2(m.tax)}</span>
                      <div className="w-full max-w-10 rounded-t bg-[var(--gold)]" style={{ height: `${Math.max(4, (m.tax / maxTax) * 80)}px` }} />
                      <span className="text-xs text-[var(--dim)]">{fmtMonthShort(m.month)}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border)] p-3">
                <p className="font-bold">IVA por categoría</p>
                <table className="w-full mt-2 text-sm">
                  <thead><tr className="text-left text-[var(--dim)]"><th className="font-semibold py-1">Categoría</th><th className="font-semibold py-1 text-right">Gasto</th><th className="font-semibold py-1 text-right">IVA</th>{d.invoicesAvailable && <th className="font-semibold py-1 text-right">IVA en facturas</th>}</tr></thead>
                  <tbody>
                    {d.byCategory.map((c) => (
                      <tr key={c.categoryId ?? 0} className="border-t border-[var(--border)]"><td className="py-1">{c.name}</td><td className="py-1 text-right">{money2(c.expense)}</td><td className="py-1 text-right font-semibold">{money2(c.tax)}</td>{d.invoicesAvailable && <td className="py-1 text-right">{money2(c.invoiceTax)}</td>}</tr>
                    ))}
                    {d.invoicesAvailable && d.invoices.unlinkedCount > 0 && (
                      <tr className="border-t border-[var(--border)]"><td className="py-1">Sin ligar</td><td className="py-1 text-right">—</td><td className="py-1 text-right">—</td><td className="py-1 text-right font-semibold">{money2(d.invoices.unlinkedVat)}</td></tr>
                    )}
                    <tr className="border-t-2 border-[var(--border)] font-bold"><td className="py-1">Total</td><td className="py-1 text-right">{money2(s.expense)}</td><td className="py-1 text-right">{money2(s.tax)}</td>{d.invoicesAvailable && <td className="py-1 text-right">{money2(d.invoices.creditableVat)}</td>}</tr>
                  </tbody>
                </table>
                <p className="text-xs text-[var(--dim)] mt-2">En gasolina el IVA se toma de la línea del ticket, no del 16% del subtotal: el litro ya trae IVA e IEPS.</p>
              </div>
            </>
          )}
          <FacturasSection householdId={householdId} data={d} isAdmin={isAdmin} onChanged={() => void q.refetch()} />
        </div>
      )}

      {d && view === "tendencias" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-bold">Ingresos, gastos y neto · 12 meses</p>
            <div className="mt-3 flex items-end gap-1.5 h-36 overflow-x-auto">
              {d.series.map((m) => (
                <button
                  key={m.month}
                  type="button"
                  aria-label={`Ver ${fmtMonth(m.month)}`}
                  onClick={() => { setMonth(m.month); changeView("resumen"); }}
                  className="flex-1 min-w-8 flex flex-col items-center gap-1"
                >
                  <span className="text-[10px] font-bold">{m.month === month ? "●" : ""}</span>
                  <div className="flex items-end gap-0.5 h-24">
                    <div className="w-2.5 rounded-t bg-[var(--accent)]" style={{ height: `${Math.max(2, (m.income / maxSeries) * 90)}px` }} title={`Ingresos ${money2(m.income)}`} />
                    <div className="w-2.5 rounded-t bg-[var(--red)]" style={{ height: `${Math.max(2, (m.expense / maxSeries) * 90)}px` }} title={`Gastos ${money2(m.expense)}`} />
                  </div>
                  <span className="text-[10px] text-[var(--dim)]">{fmtMonthShort(m.month)}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-[var(--dim)] mt-2"><span className="text-[var(--accent)]">■</span> Ingresos · <span className="text-[var(--red)]">■</span> Gastos · toque un mes para ver su detalle.</p>
          </div>
          <div className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-bold">IVA · 12 meses</p>
            <div className="mt-3 flex items-end gap-1.5 h-28 overflow-x-auto">
              {d.series.map((m) => (
                <div key={m.month} className="flex-1 min-w-8 flex flex-col items-center gap-1">
                  <div className="w-4 rounded-t bg-[var(--gold)]" style={{ height: `${Math.max(2, (m.tax / maxTax) * 80)}px` }} title={`IVA ${money2(m.tax)}`} />
                  <span className="text-[10px] text-[var(--dim)]">{fmtMonthShort(m.month)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {d && view === "isr" && (
        <IsrView
          d={d}
          householdId={householdId}
          onSaved={() => void q.refetch()}
          onShowDeductibles={() => { setView("resumen"); window.setTimeout(() => { document.getElementById("deducibles")?.scrollIntoView?.(); }, 60); }}
        />
      )}

      {d && view === "presupuestos" && (
        <div className="space-y-3">
          {d.budgets.length === 0 && <p className="text-sm text-[var(--dim)]">Sin presupuestos en el mes.</p>}
          {d.budgets.map((b) => (
            <div key={b.id} className="rounded-xl border border-[var(--border)] p-3">
              <p className="font-bold">{b.name}</p>
              <p className="text-sm mt-1">{money2(b.spent)} de {money2(b.amount)} · {b.pct}%</p>
              <span className="mt-1 block h-2 rounded-full bg-[var(--surface2)] overflow-hidden"><span className="block h-full bg-[var(--accent)]" style={{ width: `${Math.min(100, b.pct)}%` }} /></span>
              {d.taxAvailable && b.tax > 0 && <p className="text-sm text-[var(--dim)] mt-1">de lo gastado, {money2(b.tax)} fue IVA</p>}
            </div>
          ))}
        </div>
      )}

      {/* Biblioteca (pista #7): entradas de referencia (cálculos y bases
          legales), contenido fijo sin servidor. Se muestra aunque el
          análisis no haya cargado: no depende de los datos del mes.
          Entradas en orden alfabético por tema.
          Candado premium (recorte §6.4): sin el plan Familiar la vista
          muestra solo el candado dorado; con respuesta vieja (sin
          `isrPremium`), «Biblioteca no disponible.». */}
      {view === "biblioteca" && (
        <div className="space-y-3">
          {d != null && d.isrPremium === false ? (
            <div className="rounded-xl border-2 border-[var(--gold)] p-3">
              <p className="font-bold">Biblioteca contable — parte del plan Familiar ($56.84 al mes, con 30 días gratis).</p>
            </div>
          ) : d != null && d.isrPremium == null ? (
            <div className="rounded-xl border border-[var(--border)] p-3">
              <p className="font-bold">Biblioteca</p>
              <p className="text-sm text-[var(--dim)] mt-1">Biblioteca no disponible.</p>
            </div>
          ) : (
            <>
          <p className="text-sm text-[var(--dim)]">Cálculos y bases legales de las funciones contables. Esto no es una declaración y no es asesoría fiscal: la declaración la hace usted o su contador.</p>
          {BIBLIOTECA_ENTRADAS_ORDENADAS.map((e) => (
            <div key={e.id} className="rounded-xl border border-[var(--border)] p-3">
              <p className="font-bold">{e.tema}</p>
              <p className="text-xs text-[var(--dim)] mt-1">Pendiente de revisión con el contador</p>
              <p className="text-sm mt-2"><span className="font-semibold">Qué calcula: </span>{e.queCalcula}</p>
              <p className="text-sm mt-1"><span className="font-semibold">Fórmula: </span>{e.formula}</p>
              <p className="text-sm mt-1"><span className="font-semibold">Ejemplo: </span>{e.ejemplo}</p>
              <p className="text-sm mt-1"><span className="font-semibold">Base legal: </span>{e.baseLegal}</p>
              <p className="text-sm mt-1"><span className="font-semibold">Fuente oficial: </span>{e.fuenteOficial}</p>
              <p className="text-sm mt-1"><span className="font-semibold">Versión de la norma: </span>{e.versionNorma}</p>
            </div>
          ))}
            </>
          )}
        </div>
      )}

      {d && view === "diot" && (
        <DiotSection householdId={householdId} data={d} onChanged={() => void q.refetch()} />
      )}
    </div>
  );
}
