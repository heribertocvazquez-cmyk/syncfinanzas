// Tarjeta fijada «Declaración de IVA» en Inicio (pista #7): aparece
// solo si el usuario tocó «Fijar en Inicio» en la vista IVA, con las
// cifras en vivo del mes declarado. Se quita sola después del día de
// la fecha límite, o con «Quitar». Directamente después del botón
// compacto de Análisis financiero, antes del héroe mensual. Mientras
// carga no se muestra nada (sin parpadeo): la tarjeta solo aparece
// cuando ya trae sus cifras.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { money2, todayISO } from "../lib/format";
import { clearIvaPin, readIvaPin } from "../lib/ivaPin";
import { formatDeadlineLong, formatMonthEs, ivaDeadlineDate, shiftMonthYm } from "../lib/ivaReminder";

export function IvaPinnedCard({ householdId, onOpenDeclaration }: { householdId: number; onOpenDeclaration: () => void }) {
  const [, setTick] = useState(0);
  const today = todayISO();
  const pin = readIvaPin();
  const active = pin != null && pin.householdId === householdId;
  const deadline = active ? ivaDeadlineDate(shiftMonthYm(pin.month, 1)) : "";
  const expired = active && today > deadline;
  const q = useQuery({
    queryKey: ["analisis", householdId, pin?.month ?? ""],
    queryFn: () => api.getFinancialAnalysis({ householdId, month: pin!.month }),
    enabled: active && !expired,
  });
  if (!active || expired) {
    if (expired) clearIvaPin();
    return null;
  }
  const d = q.data;
  if (q.isPending || q.isError || !d) return null;
  const s = d.summary;
  if (s.taxCollected == null || s.taxPayable == null) return null;
  const monthLabel = formatMonthEs(pin.month);
  const monthLower = monthLabel.charAt(0).toLowerCase() + monthLabel.slice(1);
  const facturaLine = d.invoices.unlinkedCount > 0
    ? `${d.invoices.unlinkedCount} ${d.invoices.unlinkedCount === 1 ? "factura recibida sin ligar" : "facturas recibidas sin ligar"}`
    : null;
  const review = d.deductibleReview;
  const dedLine = review && review.reviewCount > 0
    ? `${review.reviewCount} ${review.reviewCount === 1 ? "deducible por revisar" : "deducibles por revisar"}`
    : null;
  const lines = [facturaLine, dedLine].filter((x): x is string => x != null);
  return (
    <div className="rounded-xl border-2 border-[var(--gold)] p-3 mb-4 md:mb-6">
      <p className="font-bold">Declaración de IVA — {monthLower}</p>
      <p className="text-lg font-extrabold mt-2">{s.taxPayable >= 0 ? `IVA a pagar ${money2(s.taxPayable)}` : `Saldo a favor ${money2(-s.taxPayable)}`}</p>
      <p className="text-sm mt-1">Vence el {formatDeadlineLong(deadline)}</p>
      {lines.length > 0 && <p className="text-sm text-[var(--dim)] mt-1">{lines.join(" · ")}</p>}
      <div className="mt-3 flex items-center gap-2">
        <button type="button" onClick={onOpenDeclaration} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Ver la declaración</button>
        <button type="button" aria-label="Quitar la tarjeta de la declaración de IVA" onClick={() => { clearIvaPin(); setTick((t) => t + 1); }} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Quitar</button>
      </div>
    </div>
  );
}
