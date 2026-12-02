import { useEffect, useState } from "react";
import type { IncExpDetailView } from "../lib/movementsList";
import { accountTotalsLine, groupMovementsByMonthDay } from "../lib/movementsList";
import { money, money2 } from "../lib/format";
import { fxLabel, movementRateNotice } from "../lib/currency";
function fmtDate(iso: string) {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
const btnPrimary =
  "rounded-full bg-[var(--accent)] text-[var(--accent-text)] font-bold px-5 py-2.5 text-sm disabled:opacity-50";
const btnGhost =
  "rounded-full border border-[var(--border)] px-3 py-2 text-sm font-semibold";

/** Un movimiento del detalle de ingresos/gastos (ya filtrado por visibilidad). */
export type IncExpDetailMov = {
  id: number;
  concept: string;
  date: string;
  subcategory: string | null;
  categoryId: number | null;
  accountId: number | null;
  visibility: string;
  amount: number;
  /** Fila sintética «Saldo inicial» (regla 2026-12-01): no es un
   *  movimiento, es el saldo inicial de una cuenta creada en el mes
   *  visto. Se pinta con su propio renglón, sin categoría ni
   *  visibilidad. */
  isInitialBalance?: boolean;
  // Conversión de moneda (alcance B): amount es el equivalente en moneda
  // del hogar; el original y la tasa congelada (null = misma moneda).
  originalAmount?: number | null;
  originalCurrency?: string | null;
  exchangeRate?: number | null;
  exchangeRateDate?: string | null;
  transferToAmount?: number | null;
};

/** Un grupo por cuenta del detalle (grupos por total descendente). */
export type IncExpDetailGroup = {
  key: string;
  name: string;
  total: number;
  movs: IncExpDetailMov[];
};

/** Un mes de la serie mensual del acumulado (getOverview monthlySeries). */
export type AccumulatedMonthEntry = {
  month: string;
  label: string;
  income: number;
  expense: number;
};

/** El acumulado (getOverview totalIncome/totalExpense + monthlySeries). */
export type AccumulatedData = {
  totalIncome: number;
  totalExpense: number;
  monthlySeries: AccumulatedMonthEntry[];
};

export type IncExpDetailModalProps = {
  kind: "income" | "expense";
  label: string;
  /** Moneda del hogar (R2: cada movimiento muestra su moneda de origen
   *  cuando difiere, con la tasa congelada y su fecha). */
  householdCurrency: string;
  /** Mes anterior en carga (el mes visible usa las filas del overview). */
  loading?: boolean;
  movementCount: number;
  accountCount: number;
  total: number;
  hiddenCount: number;
  view: IncExpDetailView;
  onViewChange: (v: IncExpDetailView) => void;
  groups: IncExpDetailGroup[];
  flatMovs: IncExpDetailMov[];
  getCatName: (id: number | null) => string;
  getAccName: (id: number | null) => string;
  onClose: () => void;
  onGoMovements: () => void;
  /** Acumulado (getOverview). Solo se usa en el detalle de ingresos: pinta
   *  el segmento «ACUMULADO» al inicio, tocable, que abre el pop-up con el
   *  desglose por mes. */
  accumulated?: AccumulatedData;
};

/**
 * Detalle «¿De dónde salieron los gastos?» / «¿De dónde vienen los
 * ingresos?»: los movimientos del mes, con un interruptor «Por cuenta» /
 * «Por fecha». Por cuenta (vista por defecto) cada cuenta es un grupo
 * plegable con su total y su conteo; al tocarla se abren sus movimientos
 * en fecha descendente. Por fecha agrupa en dos niveles: mes plegable
 * (total y conteo) → día plegable (total y conteo) → movimientos. Todos
 * los grupos empiezan cerrados, para que el total de cada segmento se vea
 * sin abrirlo. En «Por fecha» arriba se conserva la línea de totales por
 * cuenta, para que no se pierda de dónde salió el dinero.
 */
/** «2026-11» → «Noviembre 2026» (mes largo capitalizado + año, sin «de»). */
function fmtMonthTitle(ym: string) {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const s = new Date(y, (m || 1) - 1, 1).toLocaleDateString("es-MX", { month: "long", year: "numeric" });
  const t = s.replace(" de ", " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Mini-cuadrícula Entradas / Salidas / Neto, mismo estilo que la
 *  cuadrícula del mes de la tarjeta Disponible. */
function accGrid(income: number, expense: number) {
  return (
    <span className="mt-1 grid grid-cols-3 gap-2 text-center">
      <span className="block"><span className="block text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Entradas</span><span className="block font-display text-base font-bold text-[var(--green)]">{money(income)}</span></span>
      <span className="block"><span className="block text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Salidas</span><span className="block font-display text-base font-bold text-[var(--red)]">{money(expense)}</span></span>
      <span className="block"><span className="block text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Neto</span><span className="block font-display text-base font-bold">{money(income - expense)}</span></span>
    </span>
  );
}

/**
 * Pop-up «Acumulado»: el acumulado desglosado por mes. Los renglones son
 * los meses de monthlySeries con actividad (o el mes visible, aunque esté
 * en cero); si el acumulado trae meses fuera de la serie (3 meses), se
 * agrupan en «Otros meses» para que los renglones sumen exactamente el
 * Total (el resto puede ser de meses más viejos que la serie o de meses
 * futuros respecto a la vista, por eso no se llama «Meses anteriores»).
 */
function AccumulatedPopup(p: { data: AccumulatedData; onClose: () => void }) {
  const series = p.data.monthlySeries ?? [];
  const sumIncome = series.reduce((a, e) => a + (e.income || 0), 0);
  const sumExpense = series.reduce((a, e) => a + (e.expense || 0), 0);
  const remIncome = Math.round((p.data.totalIncome - sumIncome) * 100) / 100;
  const remExpense = Math.round((p.data.totalExpense - sumExpense) * 100) / 100;
  const lastEntry = series.length > 0 ? series[series.length - 1] : undefined;
  const lastMonth = lastEntry ? lastEntry.month : "";
  const rows = series.filter((e) => e.income !== 0 || e.expense !== 0 || e.month === lastMonth);
  return (
    <div
      className="fixed inset-0 z-[60] bg-black/60 flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label="Acumulado desglosado por mes"
      onClick={p.onClose}
    >
      <div
        className="bg-[var(--surface)] text-[var(--text)] rounded-2xl w-full max-w-md max-h-[85vh] overflow-y-auto p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-wide text-[var(--dim)]">ACUMULADO</p>
            <p className="font-display font-bold text-lg leading-tight">Acumulado</p>
            <p className="text-sm text-[var(--dim)] mt-1">Desglose por mes</p>
          </div>
          <button
            type="button"
            aria-label="Cerrar el acumulado"
            onClick={p.onClose}
            className="shrink-0 w-8 h-8 rounded-full bg-[var(--surface2)] border border-[var(--border)] text-xl leading-none font-bold"
          >
            ×
          </button>
        </div>
        <div className="mt-2">
          {(remIncome !== 0 || remExpense !== 0) && (
            <div className="mt-3">
              <p className="font-bold text-sm">Otros meses</p>
              {accGrid(remIncome, remExpense)}
            </div>
          )}
          {rows.map((e) => (
            <div key={e.month} className="mt-3">
              <p className="font-bold text-sm">{fmtMonthTitle(e.month)}</p>
              {accGrid(e.income, e.expense)}
            </div>
          ))}
          <div className="mt-3">
            <p className="font-bold text-sm">Total</p>
            {accGrid(p.data.totalIncome, p.data.totalExpense)}
          </div>
        </div>
        <div className="flex gap-2 mt-4">
          <button
            type="button"
            aria-label="Cerrar el desglose por mes"
            className={btnGhost + " flex-1"}
            onClick={p.onClose}
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}

export function IncExpDetailModal(p: IncExpDetailModalProps) {
  const sign = p.kind === "income" ? "+" : "−";
  // Grupos plegables: empiezan cerrados. Al cambiar de vista vuelven a
  // empezar cerrados. El modal se desmonta al cerrarse, así que cada
  // apertura también empieza cerrada.
  const [openAcc, setOpenAcc] = useState<Set<string>>(new Set());
  const [openMonths, setOpenMonths] = useState<Set<string>>(new Set());
  const [openDays, setOpenDays] = useState<Set<string>>(new Set());
  // Pop-up «Acumulado» (desglose por mes) que se abre al tocar el segmento.
  const [showAccumulated, setShowAccumulated] = useState(false);
  useEffect(() => {
    setOpenAcc(new Set());
    setOpenMonths(new Set());
    setOpenDays(new Set());
  }, [p.view]);
  const toggleKey = (
    open: Set<string>,
    set: (v: Set<string>) => void,
    key: string,
  ) => {
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    set(next);
  };
  // Meses con sus días para la vista «Por fecha»: la lista ya viene
  // filtrada (mes, dirección, sin reversados ni reversiones) y ordenada
  // por fecha descendente.
  const monthGroups = groupMovementsByMonthDay(p.flatMovs);
  // Un renglón de movimiento, igual que antes: en «Por fecha» incluye la
  // cuenta, en «Por cuenta» no (la cuenta es el grupo que lo contiene).
  const movRow = (m: IncExpDetailMov, showAcc: boolean, indent: boolean) => (
    <div
      key={m.id}
      className={`flex justify-between gap-2 py-2 border-b border-[var(--border)] last:border-0 text-sm${indent ? " pl-3" : ""}`}
    >
      <span className="min-w-0">
        {m.concept}
        <span className="text-[var(--dim)] block text-xs">
          {fmtDate(m.date)}
          {m.isInitialBalance ? (
            <> · Saldo inicial{showAcc ? ` · ${p.getAccName(m.accountId)}` : ""}</>
          ) : (
            <>
              {m.subcategory ? ` · ${m.subcategory}` : ""} ·{" "}
              {p.getCatName(m.categoryId)}
              {showAcc ? ` · ${p.getAccName(m.accountId)}` : ""} ·{" "}
              {m.visibility === "shared" ? "Compartido" : "Privado"}
              {(() => {
                const n = movementRateNotice(
                  m.originalCurrency ?? "",
                  p.householdCurrency,
                  m.exchangeRate ?? null,
                  m.exchangeRateDate ?? null,
                );
                return n ? <span className="block">{n}</span> : null;
              })()}
            </>
          )}
        </span>
      </span>
      <b className="shrink-0 whitespace-nowrap">
        {sign}
        {fxLabel(m.originalAmount, m.originalCurrency, m.amount, p.householdCurrency) ?? money(m.amount)}
      </b>
    </div>
  );
  return (
    <>
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label={`${p.kind === "income" ? "Ingresos" : "Gastos"} de ${p.label}`}
      onClick={p.onClose}
    >
      <div
        className="bg-[var(--surface)] text-[var(--text)] rounded-2xl w-full max-w-md max-h-[85vh] overflow-y-auto p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-wide text-[var(--dim)]">
              {p.kind === "income" ? "INGRESOS" : "GASTOS"} ·{" "}
              {p.label.toUpperCase()}
            </p>
            <p className="font-display font-bold text-lg leading-tight">
              {p.kind === "income"
                ? "¿De dónde vienen los ingresos?"
                : "¿De dónde salieron los gastos?"}
            </p>
            <p className="text-sm text-[var(--dim)] mt-1">
              {p.movementCount} movimiento(s) · {p.accountCount} cuenta(s)
            </p>
          </div>
          <button
            type="button"
            aria-label="Cerrar el detalle de ingresos y gastos"
            onClick={p.onClose}
            className="shrink-0 w-8 h-8 rounded-full bg-[var(--surface2)] border border-[var(--border)] text-xl leading-none font-bold"
          >
            ×
          </button>
        </div>
        <p className="font-display text-2xl font-extrabold mt-2 whitespace-nowrap">
          {sign}
          {money2(p.total)}
        </p>
        {p.hiddenCount > 0 && (
          <p className="text-xs text-[var(--dim)] mt-1">
            No se muestran {p.hiddenCount} movimiento(s) privado(s) de otros
            integrantes del hogar.
          </p>
        )}
        {p.kind === "income" && p.accumulated && (
          <button
            type="button"
            aria-label="Ver el acumulado desglosado por mes"
            aria-haspopup="dialog"
            onClick={() => setShowAccumulated(true)}
            className="block w-full text-left mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-3"
          >
            <span className="flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Acumulado</span>
                {accGrid(p.accumulated.totalIncome, p.accumulated.totalExpense)}
                <span className="block text-xs text-[var(--dim)] mt-2">Toca para ver por mes</span>
              </span>
              <span aria-hidden="true" className="text-xl font-bold text-[var(--dim)] shrink-0">›</span>
            </span>
          </button>
        )}
        {p.movementCount > 0 && (
          <div
            className="grid grid-cols-2 gap-1.5 mt-3"
            role="group"
            aria-label="Orden del detalle"
          >
            {(["cuenta", "fecha"] as const).map((v) => (
              <button
                type="button"
                key={v}
                aria-label={
                  v === "cuenta" ? "Ordenar por cuenta" : "Ordenar por fecha"
                }
                aria-pressed={p.view === v}
                onClick={() => p.onViewChange(v)}
                className={`rounded-full py-2 text-[12px] font-bold ${
                  p.view === v
                    ? "bg-[var(--accent)] text-[var(--accent-text)]"
                    : "border border-[var(--border)]"
                }`}
              >
                {v === "cuenta" ? "Por cuenta" : "Por fecha"}
              </button>
            ))}
          </div>
        )}
        <div className="mt-2">
          {p.loading ? (
            <p className="text-sm text-[var(--dim)]">Cargando movimientos…</p>
          ) : p.movementCount === 0 && (
            <p className="text-sm text-[var(--dim)]">
              {p.kind === "income"
                ? "Sin ingresos registrados este mes."
                : "Sin gastos registrados este mes."}
            </p>
          )}
          {p.view === "cuenta" &&
            p.groups.map((g) => {
              const open = openAcc.has(g.key);
              return (
                <div key={g.key} className="mt-3">
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-label={`${open ? "Cerrar" : "Abrir"} los movimientos de ${g.name}`}
                    onClick={() => toggleKey(openAcc, setOpenAcc, g.key)}
                    className="w-full flex items-center justify-between gap-2 py-2 text-sm text-left"
                  >
                    <span className="font-bold min-w-0">
                      <span className="text-[var(--dim)] font-normal mr-1">
                        {open ? "⌄" : "›"}
                      </span>
                      {g.name}
                      <span className="text-[var(--dim)] font-normal">
                        {" "}
                        · {g.movs.length} movimiento(s)
                      </span>
                    </span>
                    <b className="whitespace-nowrap shrink-0">
                      {money2(g.total)}
                    </b>
                  </button>
                  {open && g.movs.map((m) => movRow(m, false, false))}
                </div>
              );
            })}
          {p.view === "fecha" && p.movementCount > 0 && (
            <div className="mt-3">
              <p className="text-sm text-[var(--dim)]">
                {accountTotalsLine(p.groups, money2)}
              </p>
              {monthGroups.map((mg) => {
                const mOpen = openMonths.has(mg.key);
                return (
                  <div key={mg.key} className="mt-3">
                    <button
                      type="button"
                      aria-expanded={mOpen}
                      aria-label={`${mOpen ? "Cerrar" : "Abrir"} los días de ${mg.label}`}
                      onClick={() =>
                        toggleKey(openMonths, setOpenMonths, mg.key)
                      }
                      className="w-full flex items-center justify-between gap-2 py-2 text-sm text-left"
                    >
                      <span className="font-bold min-w-0">
                        <span className="text-[var(--dim)] font-normal mr-1">
                          {mOpen ? "⌄" : "›"}
                        </span>
                        {mg.label}
                        <span className="text-[var(--dim)] font-normal">
                          {" "}
                          · {mg.count} movimiento(s)
                        </span>
                      </span>
                      <b className="whitespace-nowrap shrink-0">
                        {sign}
                        {money2(mg.total)}
                      </b>
                    </button>
                    {mOpen &&
                      mg.days.map((dg) => {
                        const dOpen = openDays.has(dg.key);
                        return (
                          <div key={dg.key}>
                            <button
                              type="button"
                              aria-expanded={dOpen}
                              aria-label={`${dOpen ? "Cerrar" : "Abrir"} los movimientos del ${dg.label}`}
                              onClick={() =>
                                toggleKey(openDays, setOpenDays, dg.key)
                              }
                              className="w-full flex items-center justify-between gap-2 py-2 pl-3 text-sm text-left"
                            >
                              <span className="font-bold min-w-0">
                                <span className="text-[var(--dim)] font-normal mr-1">
                                  {dOpen ? "⌄" : "›"}
                                </span>
                                {dg.label}
                                <span className="text-[var(--dim)] font-normal">
                                  {" "}
                                  · {dg.count} movimiento(s)
                                </span>
                              </span>
                              <b className="whitespace-nowrap shrink-0">
                                {sign}
                                {money2(dg.total)}
                              </b>
                            </button>
                            {dOpen && dg.movs.map((m) => movRow(m, true, true))}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex gap-2 mt-4">
          <button
            type="button"
            className={btnPrimary + " flex-1"}
            onClick={p.onGoMovements}
          >
            Ver todos los movimientos
          </button>
          <button type="button" className={btnGhost} onClick={p.onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
    {showAccumulated && p.kind === "income" && p.accumulated && (
      <AccumulatedPopup data={p.accumulated} onClose={() => setShowAccumulated(false)} />
    )}
    </>
  );
}
