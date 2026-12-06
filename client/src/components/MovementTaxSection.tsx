// Sección «IVA (opcional)» del formulario de gasto e ingreso (2026-12-05;
// mejora #3 del pull de 1,000: el ingreso lleva la misma sección que el
// gasto, con el texto en «cobró»). Presentacional: recibe el importe y
// el IVA elegido y avisa cuando la persona toca un chip. El importe
// total NUNCA cambia: el IVA es una parte del total que usted pagó (o
// cobró, en un ingreso).
// - Sin IVA: sin tasa y sin importe (predeterminado).
// - Tasa 16/8/0 sin importe leído: IVA = importe − importe/(1+tasa/100),
//   en vivo, redondeado a centavos.
// - Importe leído del comprobante (o guardado del gasto): manda el
//   ticket; la tasa solo se muestra si la línea la decía.
// - Tocar un chip desbloquea y borra el importe leído (la persona toma
//   el control); tocar «Sin IVA» borra tasa e importe.
import { money2 } from "../lib/format";

export const IVA_RATES = [16, 8, 0] as const;

export function taxFromRate(amount: number, rate: number): number {
  return Math.round((amount - amount / (1 + rate / 100)) * 100) / 100;
}

export function MovementTaxSection({
  amount,
  rate,
  taxAmount,
  readFromReceipt,
  onChange,
  kind = "expense",
}: {
  /** Importe del gasto en la moneda de la cuenta. */
  amount: number;
  /** Tasa elegida (16/8/0) o nulo = Sin IVA. */
  rate: number | null;
  /** Importe de IVA leído del comprobante o guardado; nulo si no hay. */
  taxAmount: number | null;
  /** El importe viene del comprobante (se marca «Leído del comprobante»). */
  readFromReceipt: boolean;
  /** (tasa, importe, leído del comprobante) tras tocar un chip. */
  onChange: (rate: number | null, taxAmount: number | null, readFromReceipt: boolean) => void;
  /** «expense» (pagó) o «income» (cobró): solo cambia el texto. */
  kind?: "expense" | "income";
}) {
  const iva = taxAmount ?? (rate != null ? taxFromRate(amount, rate) : null);
  const subtotal = iva == null ? null : Math.round((amount - iva) * 100) / 100;
  const chip = (label: string, active: boolean, onClick: () => void) => (
    <button
      key={label}
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`px-3 py-1.5 rounded-full border text-sm ${active ? "bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)] font-bold" : "border-[var(--border)] text-[var(--text)]"}`}
    >
      {label}
    </button>
  );
  return (
    <div>
      <label className="text-sm font-bold">IVA (opcional)</label>
      <div className="mt-1 flex flex-wrap gap-2">
        {chip("Sin IVA", rate == null && taxAmount == null, () => onChange(null, null, false))}
        {IVA_RATES.map((r) =>
          chip(r === 0 ? "0% (exento)" : `${r}%`, rate === r, () => onChange(r, null, false)),
        )}
      </div>
      {iva != null && subtotal != null && (
        <p className="mt-1 text-sm text-[var(--dim)]" data-testid="iva-calc">
          Subtotal {money2(subtotal)} · IVA {money2(iva)}
          {readFromReceipt && taxAmount != null && <span className="ml-1 font-bold text-[var(--accent)]">· Leído del comprobante</span>}
        </p>
      )}
      <p className="mt-1 text-xs text-[var(--dim)]">El importe no cambia: el IVA es una parte del total que usted {kind === "income" ? "cobró" : "pagó"}.</p>
    </div>
  );
}
