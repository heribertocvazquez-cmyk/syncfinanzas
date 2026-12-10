// Borrador del gasto del día (M08, #6, 2026-12-09): vive en el
// dispositivo (localStorage), mismo patrón que el borrador del asistente
// del plan financiero (PlanFinancieroWizard, «sf-plan-wizard-borrador»)
// y las preferencias (backupReminderPref.ts). Sin servidor, sin SQL.
// Se restaura solo si es del mismo hogar y de hoy; si no, se descarta.
// El gasto del día siempre es de hoy, así que un borrador de otro día
// nunca se restaura.
export const PERS_DRAFT_KEY = "sf-pers-borrador";
// Tope de la foto en el borrador (~1 MB en base64): si la foto pasa del
// tope, se guarda el texto sin la foto.
export const PERS_DRAFT_MAX_PHOTO_BYTES = 1_000_000;

export type PersDraft = {
  householdId: number;
  date: string; // YYYY-MM-DD de la captura
  amt: string;
  concept: string;
  cat: string;
  account: string;
  step: number;
  receiptBase64?: string;
  receiptMime?: string;
};

export function readPersDraft(): PersDraft | null {
  try {
    const raw = localStorage.getItem(PERS_DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<PersDraft>;
    if (typeof d.householdId !== "number" || typeof d.date !== "string") return null;
    return {
      householdId: d.householdId,
      date: d.date,
      amt: typeof d.amt === "string" ? d.amt : "",
      concept: typeof d.concept === "string" ? d.concept : "",
      cat: typeof d.cat === "string" ? d.cat : "",
      account: typeof d.account === "string" ? d.account : "",
      step: typeof d.step === "number" ? d.step : 1,
      receiptBase64: typeof d.receiptBase64 === "string" ? d.receiptBase64 : undefined,
      receiptMime: typeof d.receiptMime === "string" ? d.receiptMime : undefined,
    };
  } catch { return null; }
}

export function writePersDraft(d: PersDraft): void {
  try { localStorage.setItem(PERS_DRAFT_KEY, JSON.stringify(d)); } catch { /* sin almacenamiento no se puede guardar */ }
}

export function clearPersDraft(): void {
  try { localStorage.removeItem(PERS_DRAFT_KEY); } catch { /* sin almacenamiento no hay nada que borrar */ }
}
