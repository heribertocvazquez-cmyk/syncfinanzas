import { useEffect, useState } from "react";
import { CollapsibleCard } from "./CollapsibleCard";
import { MonthPicker } from "./MonthPicker";
import { money, money2 } from "../lib/format";
import type { HomeMovGroup, HomeMovGroupRow } from "../lib/movementsList";

// Tarjeta Movimientos de Inicio: título, selector de mes compacto (icono
// pequeño de calendario + mes corto), lista del mes agrupada por
// categoría y el símbolo «+» / «−» en blanco arriba a la derecha del
// título, dentro del encabezado fijo (CollapsibleCard). La lista
// empieza TOTALMENTE oculta (decisión de Heriberto 2026-11-18: las
// tarjetas con lista empiezan cerradas); al tocar «+» se despliegan
// los movimientos del mes y al tocar «−» se esconden por completo. Los
// botones + Gasto / + Ingreso quedan como estaban, abajo de la
// tarjeta, siempre visibles.
//
// Agrupación por categoría (decisión de Heriberto 2026-12-08): cada
// categoría es un grupo plegable con su punto de color (el mismo que
// su rebanada de la dona; verde para los ingresos), su total y su %;
// dentro, las subcategorías con sus movimientos (fecha, concepto,
// importe, cuenta). Solo aparecen las categorías con movimientos.
// Por defecto abre el primer grupo de ingreso y el primer grupo de
// gasto (ejemplo aprobado); los demás nacen cerrados y cada grupo abre
// independiente de los demás. Al cambiar de mes se vuelve a ese
// estado por defecto. La lista compacta NO muestra la etiqueta
// «Deducible» (decisión abierta de Heriberto, preexistente).
// Sin movimientos (o sin movimientos en el mes), la tarjeta es simple,
// sin símbolo «+», para que no aparezca un control sin nada que mostrar.
const btnPrimary =
  "rounded-full bg-[var(--accent)] text-[var(--accent-text)] font-bold px-5 py-2.5 text-sm disabled:opacity-50";
// Las dos acciones son principales (agregar gasto / agregar ingreso):
// las dos llevan la píldora turquesa con texto oscuro como MODO PERSONAL
// (corrección 2026-11-20: la fantasma con borde quedaba vacía, su texto
// heredaba marfil sobre la tarjeta marfil).
const btnAccent = btnPrimary;

/** Grupos abiertos por defecto: el primer grupo de ingreso y el primer grupo de gasto. */
function defaultOpenKeys(groups: HomeMovGroup[]): Set<string> {
  const keys = new Set<string>();
  const firstIncome = groups.find((g) => g.isIncome);
  if (firstIncome) keys.add(firstIncome.key);
  const firstExpense = groups.find((g) => !g.isIncome);
  if (firstExpense) keys.add(firstExpense.key);
  return keys;
}

export function HomeMovementsCard(p: {
  month: string;
  monthLabel: string;
  onMonthChange: (ym: string) => void;
  /** Meses «YYYY-MM» con movimientos; el selector solo habilita esos. */
  monthsWithMovements?: Set<string> | null;
  /** Resumen visible sin abrir la tarjeta, p. ej. «Entradas $5,500 · Salidas $2,576». */
  summary?: string;
  /** Grupos por categoría del mes (ingresos primero, luego gastos de mayor a menor). */
  groups: HomeMovGroup[];
  hasAnyMovements: boolean;
  showAll: boolean;
  onToggleShowAll: () => void;
  onNewMovement: (type: "expense" | "income") => void;
}) {
  const header = (
    <div className="relative flex items-center justify-between gap-2 flex-wrap">
      <h2 className="font-display font-bold text-lg">Movimientos</h2>
      <MonthPicker
        value={p.month}
        onChange={p.onMonthChange}
        enabledMonths={p.monthsWithMovements}
      />
    </div>
  );
  const buttons = (
    <div className="flex gap-2 mt-3">
      <button
        type="button"
        aria-label="Agregar gasto"
        className={btnPrimary + " flex-1 min-h-12 sm:min-h-0"}
        onClick={() => p.onNewMovement("expense")}
      >
        + Gasto
      </button>
      <button
        type="button"
        aria-label="Agregar ingreso"
        className={btnAccent + " flex-1 min-h-12 sm:min-h-0"}
        onClick={() => p.onNewMovement("income")}
      >
        + Ingreso
      </button>
    </div>
  );
  const [openGroups, setOpenGroups] = useState<Set<string>>(() =>
    defaultOpenKeys(p.groups),
  );
  useEffect(() => {
    setOpenGroups(defaultOpenKeys(p.groups));
  }, [p.month]);
  const toggleGroup = (key: string) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const renderRow = (r: HomeMovGroupRow) => (
    <div
      key={r.key}
      className="py-2 border-b border-[var(--border)] last:border-0 text-sm"
    >
      <div className="flex justify-between gap-2">
        <span className="min-w-0">
          {r.title}
          <span className="text-[var(--dim)] block text-[13px]">
            {r.detail}
          </span>
        </span>
        <b
          className={`text-base whitespace-nowrap ${r.isIncome ? "text-[var(--green)]" : ""} ${r.struck ? "line-through opacity-60" : ""}`}
        >
          {r.isIncome ? "+" : "−"}
          {money(r.amount)}
        </b>
      </div>
    </div>
  );
  const groups = (
    <>
      {p.groups.map((g) => {
        const open = openGroups.has(g.key);
        return (
          <div
            key={g.key}
            className="py-2 border-b border-[var(--border)] last:border-0 text-sm"
          >
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "Ocultar" : "Ver"} los movimientos de ${g.name}`}
              onClick={() => toggleGroup(g.key)}
              className="w-full flex justify-between gap-2 text-left"
            >
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  <span aria-hidden="true">{open ? "▾" : "▸"}</span>
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ background: g.color }}
                    aria-hidden="true"
                  />
                  <b>{g.name}</b>
                </span>
                <span className="text-[var(--dim)] block text-[13px]">
                  {g.count} {g.count === 1 ? "movimiento" : "movimientos"}
                </span>
              </span>
              <b
                className={`text-base whitespace-nowrap ${g.isIncome ? "text-[var(--green)]" : ""}`}
              >
                {g.isIncome ? "+" : "−"}
                {money2(g.total)} · {g.pct}%
              </b>
            </button>
            {open && (
              <div className="mt-1 pl-3 border-l-2 border-[var(--border)]">
                {g.subGroups.map((sg) => (
                  <div key={sg.key}>
                    <div className="flex justify-between gap-2 py-1 text-[13px]">
                      <b>{sg.name}</b>
                      <b className="whitespace-nowrap">{money(sg.total)}</b>
                    </div>
                    {sg.rows.map(renderRow)}
                  </div>
                ))}
                {g.rows.map(renderRow)}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
  if (!p.hasAnyMovements || p.groups.length === 0) {
    return (
      <div className="mt-4 md:mt-6">
        {header}
        <p className="text-sm text-[var(--dim)] mt-2">
          {!p.hasAnyMovements
            ? "Sin movimientos todavía."
            : `Sin movimientos en ${p.monthLabel}.`}
        </p>
        {buttons}
      </div>
    );
  }
  return (
    <CollapsibleCard
      flat
      className="mt-4 md:mt-6"
      open={p.showAll}
      onToggle={p.onToggleShowAll}
      toggleLabel="movimientos del mes"
      title={header}
      above={p.summary ? <p className="text-sm text-[var(--dim)] mt-1">{p.summary}</p> : undefined}
      below={buttons}
    >
      {groups}
    </CollapsibleCard>
  );
}
