// Botón compacto «Análisis financiero» primero en Inicio + pop-up
// (2026-12-05, previo aprobado por Heriberto): una sola fila con borde
// turquesa grueso, arriba de todo en Inicio; al tocarlo se abre un
// pop-up con el detalle del mes (neto, IVA, primera sugerencia). La
// tarjeta grande que vivía después del héroe deja de existir.
// Muestra: «Neto del mes» (de getOverview, se recibe ya calculado por
// prop), la línea de IVA (de getFinancialAnalysis: acreditable con
// facturas, pagado sin facturas, «IVA no disponible» sin columnas de
// IVA) y la primera sugerencia en una línea. No repite «Te queda del
// mes». Pide getFinancialAnalysis del mes actual con la MISMA clave de
// caché que la pestaña (["analisis", householdId, month]): entrar al
// módulo después es instantáneo. getOverview no se toca.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { money2 } from "../lib/format";
import { computeSuggestions } from "../lib/analysisSuggestions";
import { btnPrimary } from "../lib/uiShared";

const btnOutlineAccent =
  "rounded-full border-2 border-[var(--accent)] text-[var(--accent)] font-bold px-5 py-2.5 text-sm w-full";

function fmtMonthLabel(ym: string): string {
  if (!ym) return "";
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const s = new Date(y, (m || 1) - 1, 1).toLocaleDateString("es-MX", {
    month: "long",
    year: "numeric",
  });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

interface Props {
  householdId: number;
  month: string;
  monthNet: number;
  onOpen: () => void;
  // M07 (2026-12-09): el botón nace apagado mientras el hogar tenga
  // menos de 10 movimientos; totalMovements es data.totalMovements de
  // getOverview (el mismo conteo que usa la guía «Empiece aquí»).
  disabled?: boolean;
  totalMovements?: number;
}

export function AnalisisInicioButton({ householdId, month, monthNet, onOpen, disabled, totalMovements }: Props) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["analisis", householdId, month],
    queryFn: () => api.getFinancialAnalysis({ householdId, month }),
  });
  const d = q.data;

  // Fila de IVA del pop-up: etiqueta a la izquierda, monto en negrita
  // a la derecha, como en la previa. Sin columnas de IVA la fila es la
  // frase entera «IVA no disponible».
  let ivaRow: React.ReactNode;
  if (q.isPending) {
    ivaRow = (
      <>
        <span>IVA</span>
        <b className="whitespace-nowrap">Cargando el análisis…</b>
      </>
    );
  } else if (q.isError || !d) {
    ivaRow = (
      <>
        <span>IVA</span>
        <b className="whitespace-nowrap">No se pudo cargar el análisis.</b>
      </>
    );
  } else if (!d.taxAvailable) {
    ivaRow = <span>IVA no disponible</span>;
  } else if (d.invoicesAvailable && d.invoices.count > 0) {
    ivaRow = (
      <>
        <span>IVA acreditable:</span>
        <b className="whitespace-nowrap">
          {money2(d.invoices.creditableVat)} en{" "}
          {d.invoices.count === 1 ? "1 factura" : `${d.invoices.count} facturas`}
        </b>
      </>
    );
  } else {
    ivaRow = (
      <>
        <span>IVA pagado:</span>
        <b className="whitespace-nowrap">{money2(d.summary.tax)}</b>
      </>
    );
  }

  let sugLine: string;
  if (q.isPending) {
    sugLine = "Cargando el análisis…";
  } else if (q.isError || !d) {
    sugLine = "No se pudo cargar el análisis.";
  } else {
    const first = computeSuggestions(d)[0];
    sugLine = first ? first.line : "Este mes no hay sugerencias nuevas.";
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        aria-label="Ver el análisis financiero"
        className="w-full text-left rounded-xl border-2 border-[var(--accent)] bg-[var(--surface)] px-3 py-2.5 flex items-center justify-between gap-2 disabled:opacity-50"
      >
        <span className="font-bold">Análisis financiero</span>
        <span aria-hidden="true" className="text-[var(--accent)] font-bold text-lg leading-none">›</span>
      </button>
      {disabled && (
        <div className="mt-2">
          <p className="text-sm text-[var(--dim)]">Registre 10 movimientos para ver su análisis.</p>
          <p className="text-sm text-[var(--dim)]">Lleva {totalMovements ?? 0} de 10 movimientos.</p>
        </div>
      )}
      {open && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3"
          role="dialog"
          aria-modal="true"
          aria-label="Análisis financiero"
          onClick={() => setOpen(false)}
        >
          <div
            className="bg-[var(--surface)] text-[var(--text)] rounded-2xl w-full max-w-md max-h-[85vh] overflow-y-auto p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display font-bold text-lg leading-tight">Análisis financiero</p>
                <p className="text-sm text-[var(--dim)] mt-1">{fmtMonthLabel(month)}</p>
              </div>
              <button
                type="button"
                aria-label="Cerrar el análisis financiero"
                onClick={() => setOpen(false)}
                className="shrink-0 w-8 h-8 rounded-full bg-[var(--surface2)] border border-[var(--border)] text-xl leading-none font-bold"
              >
                ×
              </button>
            </div>
            <div className="border-t border-[var(--border)] mt-3 pt-3 space-y-2">
              <p className="flex items-center justify-between gap-2 text-sm">
                <span>Neto del mes:</span>
                <b className="whitespace-nowrap">{money2(monthNet)}</b>
              </p>
              <p className="flex items-center justify-between gap-2 text-sm">{ivaRow}</p>
              <p className="text-sm text-[var(--dim)]">{sugLine}</p>
            </div>
            <div className="flex flex-col gap-2 mt-4">
              <button
                type="button"
                className={btnPrimary + " w-full"}
                onClick={() => {
                  setOpen(false);
                  onOpen();
                }}
              >
                Ver el análisis completo
              </button>
              <button type="button" className={btnOutlineAccent} onClick={() => setOpen(false)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
