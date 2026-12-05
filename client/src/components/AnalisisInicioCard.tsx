// Tarjeta «Análisis financiero» en Inicio (2026-12-05): resumen del mes
// con datos reales, toda tocable, abre el Análisis en Resumen. Va
// inmediatamente después del héroe del mes y antes de la dona. Muestra:
// «Neto del mes» (de getOverview, se recibe ya calculado por prop),
// la línea de IVA (de getFinancialAnalysis: acreditable con facturas,
// pagado sin facturas, «IVA no disponible» sin columnas de IVA) y la
// primera sugerencia en una línea. No repite «Te queda del mes».
// Pide getFinancialAnalysis del mes actual con la MISMA clave de caché
// que la pestaña (["analisis", householdId, month]): entrar al módulo
// después es instantáneo. getOverview no se toca.
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { money2 } from "../lib/format";
import { computeSuggestions } from "../lib/analysisSuggestions";

interface Props {
  householdId: number;
  month: string;
  monthNet: number;
  onOpen: () => void;
}

export function AnalisisInicioCard({ householdId, month, monthNet, onOpen }: Props) {
  const q = useQuery({
    queryKey: ["analisis", householdId, month],
    queryFn: () => api.getFinancialAnalysis({ householdId, month }),
  });
  const d = q.data;

  let ivaLine: string;
  if (q.isPending) {
    ivaLine = "Cargando el análisis…";
  } else if (q.isError || !d) {
    ivaLine = "No se pudo cargar el análisis.";
  } else if (!d.taxAvailable) {
    ivaLine = "IVA no disponible";
  } else if (d.invoicesAvailable && d.invoices.count > 0) {
    ivaLine = `IVA acreditable: ${money2(d.invoices.creditableVat)} en ${d.invoices.count === 1 ? "1 factura" : `${d.invoices.count} facturas`}`;
  } else {
    ivaLine = `IVA pagado: ${money2(d.summary.tax)}`;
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
    <button
      type="button"
      onClick={onOpen}
      aria-label="Ver el análisis financiero"
      className="w-full text-left rounded-xl border border-[var(--border)] p-3 space-y-2"
    >
      <span className="flex items-center justify-between">
        <span className="font-bold">Análisis financiero</span>
        <span aria-hidden="true" className="text-[var(--dim)]">›</span>
      </span>
      <span className="block text-sm">
        Neto del mes: <span className="font-bold">{money2(monthNet)}</span>
      </span>
      <span className="block text-sm">{ivaLine}</span>
      <span className="block text-sm text-[var(--dim)]">{sugLine}</span>
      <span className="block text-sm font-bold text-[var(--accent)]">Ver el análisis</span>
    </button>
  );
}
