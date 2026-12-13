// Ayudantes puros del Concepto autollenado y del desglose editable (#4,
// mejora del lector, 2026-12-05). Sin estado ni red: se prueban en node.
//
// Reglas del Concepto, en orden:
//   1) comercio limpio del ticket;
//   2) sin comercio, el artículo de mayor importe (empate: el primero);
//   3) sin comercio ni artículos, el nombre de la categoría resuelta;
//   4) sin nada, el respaldo al guardar: la categoría elegida, si no la
//      etiqueta del tipo («Gasto», «Ingreso», «Transferencia»,
//      «Pago de deuda»). El servidor exige concept min(1), así que el
//      cliente nunca manda el Concepto vacío: manda lo escrito o el
//      respaldo.
import type { ReceiptItem, ReceiptRead } from "./smart";

export function biggestReceiptItem(items: ReceiptItem[]): ReceiptItem | null {
  if (items.length === 0) return null;
  return items.reduce((a, b) => (b.amount > a.amount ? b : a));
}

export function conceptFromReceipt(parsed: ReceiptRead, categoryName: string | null): string | null {
  if (parsed.store) return parsed.store;
  const biggest = biggestReceiptItem(parsed.items);
  if (biggest) return biggest.name;
  if (categoryName) return categoryName;
  return null;
}

export function conceptFallback(categoryName: string | null, typeLabel: string): string {
  return categoryName ?? typeLabel;
}

export function conceptToSave(typed: string, categoryName: string | null, typeLabel: string): string {
  return typed.trim() || conceptFallback(categoryName, typeLabel);
}

// Suma de los artículos editados (2 decimales, sin error de flotante).
export function editedItemsSum(items: ReceiptItem[]): number {
  return Math.round(items.reduce((a, it) => a + it.amount, 0) * 100) / 100;
}

// Si la suma editada cuadra con el total leído (misma tolerancia que el
// analizador: |suma − total| ≤ 0.51). Sin artículos o sin total, no hay
// cuadre que evaluar.
export function editedSumsMatch(items: ReceiptItem[], total: number | null): boolean | null {
  if (items.length === 0 || total == null) return null;
  return Math.abs(editedItemsSum(items) - total) <= 0.51;
}

// Total corregido a mano (2026-12-12): el lector puede leer mal el total
// (p. ej. tomó el importe del último artículo porque no encontró la línea
// de TOTAL legible) y el panel solo dejaba corregir los artículos, así
// que el aviso «No cuadra» no se podía quitar sin falsearlos. El total
// corregido manda sobre el leído y sobre el derivado de los artículos;
// sin corrección (null), todo como antes.
export function effectiveReceiptTotal(detail: ReceiptRead, items: ReceiptItem[] | undefined, correctedTotal: number | null): number | null {
  if (correctedTotal != null) return correctedTotal;
  const hasItems = items !== undefined && items.length > 0;
  if (detail.totalFromItems && hasItems) return editedItemsSum(items);
  return detail.total;
}

// Cuadre contra el total vigente (corregido o leído). Sin corrección, el
// comportamiento es el de antes: con total derivado de los artículos el
// cuadre se cumple por construcción; editable compara la suma editada con
// el total leído; solo lectura usa el cuadre del analizador.
export function receiptSumsMatch(detail: ReceiptRead, items: ReceiptItem[] | undefined, correctedTotal: number | null): boolean | null {
  if (correctedTotal != null) return items !== undefined ? editedSumsMatch(items, correctedTotal) : detail.sumsMatch;
  const hasItems = items !== undefined && items.length > 0;
  if (detail.totalFromItems && hasItems) return true;
  if (items !== undefined) return editedSumsMatch(items, detail.total);
  return detail.sumsMatch;
}
