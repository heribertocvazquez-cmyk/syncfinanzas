import { fmtDate, money2 } from "../lib/format";
import type { ReceiptItem, ReceiptRead } from "../lib/smart";
import { editedItemsSum, effectiveReceiptTotal, receiptSumsMatch } from "../lib/receiptConcept";

// Detalle leído del comprobante (solo lectura, no se guarda): lo que el
// lector propio encontró en el ticket para que la persona lo revise antes
// de guardar. Si la suma de artículos no cuadra con el total, el total
// queda marcado «Por revisar». Antes vivía en App.tsx; se mueve aquí
// porque el detalle de tanda también lo muestra (revisión del comprobante
// de pago de tanda).
//
// Desglose editable (#4, 2026-12-05): cuando se pasan `items` (los
// artículos editados) con `onRemoveItem` / `onCorrectItemAmount`, la lista
// se puede corregir (importe) y quitar artículos; la línea de cuadre se
// recalcula con los artículos editados. Sin esas props (tanda, gasto del
// día) sigue siendo solo lectura, como hoy.
//
// Total editable (2026-12-12): con `onCorrectTotal` el Total también se
// puede corregir a mano. El lector puede leer mal el total (p. ej. tomó
// el importe del último artículo porque no encontró la línea de TOTAL
// legible) y antes el aviso «No cuadra» no se podía quitar sin falsear
// los artículos, porque el cuadre comparaba contra el total leído. El
// total corregido se pasa como `correctedTotal` y manda en el Total
// mostrado y en el cuadre; sin corrección, todo como antes. Si se quitan
// todos los artículos, se muestra el total leído original.
export function OcrDetail({ detail, items, onRemoveItem, onCorrectItemAmount, correctedTotal, onCorrectTotal }: {
  detail: ReceiptRead;
  items?: ReceiptItem[];
  onRemoveItem?: (index: number) => void;
  onCorrectItemAmount?: (index: number, amount: number) => void;
  correctedTotal?: number | null;
  onCorrectTotal?: (total: number) => void;
}) {
  const editable = items !== undefined;
  const totalEditable = editable && onCorrectTotal !== undefined;
  const shownItems = items ?? detail.items;
  const shownSum = editable ? editedItemsSum(shownItems) : detail.itemsSum;
  const effectiveTotal = effectiveReceiptTotal(detail, items, correctedTotal ?? null);
  const shownMatch = receiptSumsMatch(detail, items, correctedTotal ?? null);
  return (
    <div className="mt-2 border border-[var(--border)] rounded-xl p-3 bg-[var(--surface2)]">
      <p className="text-sm font-bold">Detalle leído del comprobante</p>
      <p className="text-xs text-[var(--dim)]">Solo para revisar; no se guarda con el movimiento.</p>
      <dl className="mt-2 space-y-1 text-sm">
        {detail.store && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Comercio</dt><dd className="font-semibold text-right">{detail.store}</dd></div>}
        {detail.date && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Fecha del ticket</dt><dd className="font-semibold text-right">{fmtDate(detail.date)}</dd></div>}
        {detail.rfc && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">RFC</dt><dd className="font-semibold text-right">{detail.rfc}</dd></div>}
        {detail.payment && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Forma de pago</dt><dd className="font-semibold text-right">{detail.payment}</dd></div>}
        {detail.subtotal != null && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Subtotal</dt><dd className="font-semibold text-right">{money2(detail.subtotal)}</dd></div>}
        {detail.ivaAmount != null && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IVA{detail.ivaRate != null ? ` (${detail.ivaRate}%)` : ""}</dt><dd className="font-semibold text-right">{money2(detail.ivaAmount)}</dd></div>}
        <div className="flex justify-between gap-2 items-center"><dt className="text-[var(--dim)]">Total</dt><dd className="font-semibold text-right">{totalEditable ? (
          <input
            type="number" min="0.01" step="0.01"
            aria-label="Total del comprobante"
            className="w-24 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-right text-sm font-bold"
            key={effectiveTotal ?? "none"}
            defaultValue={effectiveTotal ?? 0}
            onBlur={(e) => {
              const v = parseFloat(e.target.value);
              if (Number.isFinite(v) && v > 0) onCorrectTotal?.(Math.round(v * 100) / 100);
              else e.target.value = String(effectiveTotal ?? 0);
            }}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          />
        ) : money2(effectiveTotal ?? 0)}{shownMatch === false && <span className="ml-1 font-bold text-[var(--red)]">· Por revisar</span>}</dd></div>
      </dl>
      {shownItems.length > 0 && (
        <div className="mt-2">
          <p className="text-xs font-bold text-[var(--dim)]">Artículos ({shownItems.length})</p>
          <ul className="mt-1 space-y-1 text-sm">
            {shownItems.map((it, i) => (
              <li key={`${it.name}-${it.amount}-${i}`} className="flex justify-between gap-2 items-center">
                <span className="min-w-0">{it.name}</span>
                {editable ? (
                  <span className="flex items-center gap-1 shrink-0">
                    <input
                      type="number" min="0.01" step="0.01"
                      aria-label={`Importe de ${it.name}`}
                      className="w-24 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-right text-sm font-bold"
                      defaultValue={it.amount}
                      onBlur={(e) => {
                        const v = parseFloat(e.target.value);
                        if (Number.isFinite(v) && v > 0) onCorrectItemAmount?.(i, Math.round(v * 100) / 100);
                        else e.target.value = String(it.amount);
                      }}
                      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    />
                    <button type="button" aria-label={`Quitar ${it.name}`} className="w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--red)] font-bold" onClick={() => onRemoveItem?.(i)}>×</button>
                  </span>
                ) : (
                  <b className="whitespace-nowrap shrink-0">{money2(it.amount)}</b>
                )}
              </li>
            ))}
          </ul>
          {shownSum != null && effectiveTotal != null && (
            <p className={`text-xs mt-2 ${shownMatch ? "text-[var(--green)]" : "font-bold text-[var(--red)]"}`}>
              {shownMatch
                ? `Los artículos suman ${money2(shownSum)} y cuadran con el total.`
                : `Los artículos suman ${money2(shownSum)} y el total ${correctedTotal != null ? "corregido" : "leído"} es ${money2(effectiveTotal)}. No cuadra: revise el total antes de guardar.`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
