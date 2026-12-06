// Preferencia del recordatorio de IVA (recorte del paquete contable,
// §5): el interruptor «Recordatorio del día 17» y la elección del mes
// (Fijar / Descartar) viven en el dispositivo (localStorage), mismo
// patrón que el pin de la tarjeta (ivaPin.ts). Sin servidor, sin SQL:
// el servidor es quien decide si crea el aviso, y el interruptor solo
// decide si el cliente llama a la revisión diaria.
export const IVA_REMINDER_ON_KEY = "sf-iva-reminder-on";
export const IVA_REMINDER_CHOICE_KEY = "sf-iva-reminder-choice";

export function readIvaReminderOn(): boolean {
  try { return localStorage.getItem(IVA_REMINDER_ON_KEY) === "1"; }
  catch { return false; }
}

export function writeIvaReminderOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(IVA_REMINDER_ON_KEY, "1");
    else localStorage.removeItem(IVA_REMINDER_ON_KEY);
  } catch { /* sin almacenamiento no se puede recordar */ }
}

export type IvaReminderChoice = "fijar" | "descartar";

export function readIvaReminderChoice(householdId: number, month: string): IvaReminderChoice | null {
  try {
    const raw = localStorage.getItem(IVA_REMINDER_CHOICE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Partial<{ householdId: number; month: string; choice: string }>;
    if (typeof c.householdId !== "number" || c.householdId !== householdId || typeof c.month !== "string" || c.month !== month) return null;
    if (c.choice !== "fijar" && c.choice !== "descartar") return null;
    return c.choice;
  } catch { return null; }
}

export function writeIvaReminderChoice(householdId: number, month: string, choice: IvaReminderChoice): void {
  try { localStorage.setItem(IVA_REMINDER_CHOICE_KEY, JSON.stringify({ householdId, month, choice })); } catch { /* sin almacenamiento no se puede recordar */ }
}

export function clearIvaReminderChoice(householdId: number, month: string): void {
  try {
    const raw = localStorage.getItem(IVA_REMINDER_CHOICE_KEY);
    if (!raw) return;
    const c = JSON.parse(raw) as Partial<{ householdId: number; month: string }>;
    if (c.householdId === householdId && c.month === month) localStorage.removeItem(IVA_REMINDER_CHOICE_KEY);
  } catch { /* nada que borrar */ }
}
