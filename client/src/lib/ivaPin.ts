// Pin «Fijar en Inicio» de la declaración de IVA (pista #7):
// preferencia del dispositivo (localStorage), no se sincroniza entre
// dispositivos y no toca el servidor. Mismo patrón que los atajos de la
// barra rápida (quickBar.ts). La tarjeta fijada se quita sola después
// del día de la fecha límite.
import { ivaDeadlineDate, shiftMonthYm } from "./ivaReminder";

export const IVA_PIN_KEY = "sf-iva-pin";

export type IvaPin = { householdId: number; month: string };

export function readIvaPin(): IvaPin | null {
  try {
    const raw = localStorage.getItem(IVA_PIN_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<IvaPin>;
    if (typeof p.householdId !== "number" || typeof p.month !== "string" || !/^\d{4}-\d{2}$/.test(p.month)) return null;
    return { householdId: p.householdId, month: p.month };
  } catch { return null; }
}

export function writeIvaPin(householdId: number, month: string): void {
  try { localStorage.setItem(IVA_PIN_KEY, JSON.stringify({ householdId, month })); } catch { /* sin almacenamiento no se puede recordar */ }
}

export function clearIvaPin(): void {
  try { localStorage.removeItem(IVA_PIN_KEY); } catch { /* nada que borrar */ }
}

/** ¿El pin ya caducó? El mes declarado queda cerrado después del día
 *  de la fecha límite (día 17 del mes siguiente al declarado, o el
 *  siguiente día hábil): la tarjeta se quita sola al abrir la app. */
export function isIvaPinExpired(pin: IvaPin, todayIso: string): boolean {
  const deadline = ivaDeadlineDate(shiftMonthYm(pin.month, 1));
  return todayIso > deadline;
}
