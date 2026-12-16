// Tarjeta «Apartados 50/30/20» (idea de Rebeca, 2026-12-15): tablero
// de referencia calculado en el servidor (getApartados). Opción A
// aprobada por Heriberto (2026-12-16): en Inicio va compacta y
// expandible (tres porcentajes y «Ver detalle») para no amontonar la
// pantalla, y solo aparece si el hogar activó el interruptor en
// Configuración (apagado por defecto). El detalle completo con
// selector quincena/mes vive en Análisis. Selector de periodo:
// mes completo o quincena del mes calendario (1-15 / 16-fin de mes),
// como cobra Rebeca. Barra neutra con marca en la meta, diferencia en
// pesos, sin alarma. El ahorro se mide por lo apartado a metas y
// fondos; negocio y sin clasificar van aparte, fuera de los
// porcentajes. Sin ingreso registrado en el periodo: importes sin
// porcentajes y aviso.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { money } from "../lib/format";

export type ApartadoPeriod = "mes" | "q1" | "q2";
type ApartadosData = NonNullable<Awaited<ReturnType<typeof api.getApartados>>>;

function fmtPct(pct: number | null): string {
  if (pct == null) return "—";
  const r = Math.round(pct * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
}
function ApartadoBar({ label, line, note }: { label: string; line: { amount: number; pct: number | null; goalPct: number; goalAmount: number | null; diff: number | null }; note?: string }) {
  const width = line.pct == null ? 0 : Math.max(0, Math.min(100, line.pct));
  const diffText = line.diff == null || line.goalAmount == null
    ? null
    : Math.abs(line.diff) < 0.5
      ? `Meta ${money(line.goalAmount)} · en la meta`
      : line.diff > 0
        ? `Meta ${money(line.goalAmount)} · ${money(line.diff)} arriba de la meta`
        : `Meta ${money(line.goalAmount)} · ${money(-line.diff)} abajo de la meta`;
  return (
    <div>
      <div className="flex justify-between gap-2 text-sm">
        <span className="font-semibold">{label} · meta {line.goalPct}%</span>
        <span className="font-bold">{money(line.amount)}{line.pct != null ? ` · ${fmtPct(line.pct)}` : ""}</span>
      </div>
      <div className="relative mt-1.5 h-3 rounded-full bg-[var(--surface2)]" role="img" aria-label={`${label}: ${money(line.amount)}${line.pct != null ? `, ${fmtPct(line.pct)} del ingreso` : ""}, meta ${line.goalPct}%`}>
        <div className="absolute inset-y-0 left-0 rounded-full bg-[var(--accent)]" style={{ width: `${width}%` }} />
        <div className="absolute -inset-y-0.5 w-0.5 bg-[var(--text)]" style={{ left: `${line.goalPct}%` }} />
      </div>
      {diffText && <p className="text-xs text-[var(--dim)] mt-1">{diffText}{note ? ` · ${note}` : ""}</p>}
      {!diffText && note && <p className="text-xs text-[var(--dim)] mt-1">{note}</p>}
    </div>
  );
}

const PERIODS: { id: ApartadoPeriod; label: string }[] = [
  { id: "q1", label: "Quincena 1–15" },
  { id: "q2", label: "Quincena 16–fin de mes" },
  { id: "mes", label: "Mes" },
];

export function ApartadosCard({ householdId, month, defaultPeriod, onOpenDetail, compact }: {
  householdId: number;
  month: string;
  defaultPeriod?: ApartadoPeriod;
  onOpenDetail?: () => void;
  compact?: boolean;
}) {
  const [period, setPeriod] = useState<ApartadoPeriod>(defaultPeriod ?? "mes");
  const [expanded, setExpanded] = useState(false);
  const q = useQuery({
    queryKey: ["apartados", householdId, month, period],
    queryFn: () => api.getApartados({ householdId, month, period }),
  });
  const b: ApartadosData | undefined = q.data;
  const periodWord = period === "mes" ? "del mes" : "de la quincena";
  if (compact) {
    const mini = b ? [
      { label: "Necesidades", line: b.necesidades },
      { label: "Entretenimiento", line: b.entretenimiento },
      { label: "Ahorro", line: b.ahorro },
    ] : [];
    return (
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="font-display font-bold text-lg">Apartados 50/30/20</p>
          <span className="text-sm text-[var(--dim)]">{period === "mes" ? "Mes" : "Quincena"}</span>
        </div>
        {q.isLoading && <p className="text-sm text-[var(--dim)] mt-2">Cargando apartados…</p>}
        {(q.error || (!q.isLoading && !b)) && (
          <div className="mt-2">
            <p className="text-sm">No se pudieron cargar los apartados. Inténtelo de nuevo.</p>
            <button type="button" onClick={() => void q.refetch()} className="mt-2 px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Reintentar</button>
          </div>
        )}
        {b && (<>
          <div className="grid grid-cols-3 gap-2 mt-3">
            {mini.map(({ label, line }) => (
              <div key={label} className="rounded-xl bg-[var(--surface2)] px-2 py-2.5 text-center">
                <p className="font-display font-extrabold text-lg text-[var(--accent)]">{fmtPct(line.pct)}</p>
                <p className="text-xs text-[var(--dim)] leading-tight">{label}<br />meta {line.goalPct}%</p>
              </div>
            ))}
          </div>
          {expanded && (
            <div className="mt-4 space-y-4">
              {b.hasIncome ? (
                <p className="text-sm"><span className="font-bold">Ingreso {periodWord}: {money(b.base)}</span> <span className="text-[var(--dim)]">Sin contar el ingreso del negocio.</span></p>
              ) : (
                <p className="rounded-xl border border-[var(--gold)] bg-[var(--surface2)] p-3 text-sm font-bold" role="note">
                  Registre su ingreso {periodWord} para ver los porcentajes. Por ahora se muestran solo los importes.
                </p>
              )}
              <ApartadoBar label="Necesidades" line={b.necesidades} />
              <ApartadoBar label="Entretenimiento" line={b.entretenimiento} />
              <ApartadoBar label="Ahorro" line={b.ahorro} note="apartado a metas y fondos" />
              <p className="text-xs text-[var(--dim)]">Necesidades y entretenimiento clasifican su gasto; solo el ahorro aparta dinero a sus metas y fondos, descontado de la cuenta elegida.</p>
              {(b.negocio.expense > 0 || b.negocio.income > 0) && (
                <p className="text-sm text-[var(--dim)]">Negocio (aparte): gasto {money(b.negocio.expense)} · ingreso {money(b.negocio.income)} · neto {money(b.negocio.net)}. No entra en los porcentajes.</p>
              )}
              {b.sinClasificar.amount > 0 && (
                <p className="text-sm">Sin clasificar: <span className="font-bold">{money(b.sinClasificar.amount)}</span>{b.sinClasificar.pct != null ? ` · ${fmtPct(b.sinClasificar.pct)}` : ""}</p>
              )}
              {onOpenDetail && (
                <button type="button" onClick={onOpenDetail} className="text-sm font-bold underline">
                  Ver el detalle en Análisis
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="mt-3 w-full px-3 py-2 rounded-xl border border-[var(--border)] text-sm font-bold"
          >
            {expanded ? "Ver menos" : "Ver detalle"}
          </button>
        </>)}
      </div>
    );
  }
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4">
      <div>
        <p className="font-display font-bold text-lg">Apartados 50/30/20</p>
        <p className="text-sm text-[var(--dim)] mt-1">Referencia 50/30/20: de cada ingreso, 50% necesidades, 30% entretenimiento y 20% ahorro. Es una guía, no una regla: vea cuánto se desvía cada apartado.</p>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Periodo de los apartados">
        {PERIODS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={period === p.id}
            onClick={() => setPeriod(p.id)}
            className={period === p.id
              ? "px-3 py-1.5 rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold"
              : "px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold"}
          >
            {p.label}
          </button>
        ))}
      </div>
      {q.isLoading && <p className="text-sm text-[var(--dim)]">Cargando apartados…</p>}
      {(q.error || (!q.isLoading && !b)) && (
        <div>
          <p className="text-sm">No se pudieron cargar los apartados. Inténtelo de nuevo.</p>
          <button type="button" onClick={() => void q.refetch()} className="mt-2 px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Reintentar</button>
        </div>
      )}
      {b && (<>
        {b.hasIncome ? (
          <div>
            <p className="font-bold">Ingreso {periodWord}: {money(b.base)}</p>
            <p className="text-sm text-[var(--dim)]">Sin contar el ingreso del negocio.</p>
          </div>
        ) : (
          <p className="rounded-xl border border-[var(--gold)] bg-[var(--surface2)] p-3 text-sm font-bold" role="note">
            Registre su ingreso {periodWord} para ver los porcentajes. Por ahora se muestran solo los importes.
          </p>
        )}
        <ApartadoBar label="Necesidades" line={b.necesidades} />
        <ApartadoBar label="Entretenimiento" line={b.entretenimiento} />
        <ApartadoBar label="Ahorro" line={b.ahorro} note="apartado a metas y fondos" />
        <div className="border-t border-[var(--border)] pt-3 space-y-1 text-sm">
          <p>Sin clasificar: <span className="font-bold">{money(b.sinClasificar.amount)}</span>{b.sinClasificar.pct != null ? ` · ${fmtPct(b.sinClasificar.pct)}` : ""}</p>
          {b.sinClasificar.amount > 0 && <p className="text-xs text-[var(--dim)]">Estos gastos aún no tienen apartado. Clasifique sus categorías para que el tablero los cuente.</p>}
          {(b.negocio.expense > 0 || b.negocio.income > 0) && (
            <p className="text-[var(--dim)]">Negocio (aparte): gasto {money(b.negocio.expense)} · ingreso {money(b.negocio.income)} · neto {money(b.negocio.net)}. No entra en los porcentajes.</p>
          )}
          {b.excludedIncome > 0 && (
            <p className="text-[var(--dim)]">Fuera de la base: {money(b.excludedIncome)} de reembolsos o entregas de tanda, que no son ingreso nuevo.</p>
          )}
          <p className="text-xs text-[var(--dim)]">Gasto {periodWord}: {money(b.monthExpense)}. El ahorro se mide por lo apartado a sus metas y fondos en el periodo; no lo registre también como gasto.</p>
        </div>
        {onOpenDetail && (
          <button type="button" onClick={onOpenDetail} className="text-sm font-bold underline">
            Ver el detalle en Análisis
          </button>
        )}
      </>)}
    </div>
  );
}
