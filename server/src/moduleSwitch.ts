// Paso 3 de los dos seguros (2026-12-08): el switch para apagar módulos.
// El dueño apaga un módulo en Desarrollador y eso vale para todos los
// hogares (lista global, no por hogar): un módulo apagado se esconde en
// la interfaz Y se rechaza en el servidor, para que nadie lo use llamando
// directo a la API.
//
// Dónde vive la lista: una sola fila de configuración global en la tabla
// `app_settings` (clave `disabled_modules`, valor JSON con la lista de
// módulos apagados, por ejemplo `["tandas"]`). No había ninguna tabla de
// configuración global que reutilizar (los hogares son por hogar y
// `usage_events` no es configuración), así que es una tabla nueva mínima.
// El SQL está en `supabase/add-disabled-modules.sql` y lo corre Heriberto
// desde su Mac. TODO lo que lee la lista es tolerante a que la tabla aún
// no exista (mismo patrón que getOverview con SQL directo tolerante):
// sin tabla, ningún módulo está apagado y la app sigue como hoy.
//
// Módulos que NO se pueden apagar: Inicio (es la pantalla principal),
// Seguridad (guarda el borrado de cuenta, las passkeys y el respaldo) y
// Desarrollador (ahí vive el propio switch).
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

type Db = PostgresJsDatabase<typeof schema>;

export type ModuleId =
  | "personal"
  | "movimientos"
  | "cuentas"
  | "categorias"
  | "presupuestos"
  | "fondos"
  | "aportaciones"
  | "metas"
  | "acuerdos"
  | "patrimonio"
  | "perfiles"
  | "hogar"
  | "tandas"
  | "recurrentes"
  | "analisis"
  | "guia"
  | "legales";

/** Módulos que el dueño puede apagar desde Desarrollador. */
export const SWITCHABLE_MODULE_IDS: readonly ModuleId[] = [
  "personal",
  "movimientos",
  "cuentas",
  "categorias",
  "presupuestos",
  "fondos",
  "aportaciones",
  "metas",
  "acuerdos",
  "patrimonio",
  "perfiles",
  "hogar",
  "tandas",
  "recurrentes",
  "analisis",
  "guia",
  "legales",
] as const;

/** Nombre que se muestra de cada módulo (mismo que el cajón). */
export const MODULE_LABELS: Record<ModuleId, string> = {
  personal: "Personal",
  movimientos: "Movimientos",
  cuentas: "Cuentas",
  categorias: "Categorías",
  presupuestos: "Presupuestos",
  fondos: "Fondos",
  aportaciones: "Aportaciones",
  metas: "Metas",
  acuerdos: "Acuerdos",
  patrimonio: "Patrimonio",
  perfiles: "Perfiles",
  hogar: "Hogar",
  tandas: "Tandas",
  recurrentes: "Recurrentes",
  analisis: "Análisis financiero",
  guia: "Guía de uso",
  legales: "Documentos legales",
};

// ---- Qué acciones pertenecen a cada módulo (lista explícita y completa) ----
// El despachador rechaza con 400 toda acción de un módulo apagado. Las
// acciones que NO están aquí nunca se bloquean: getOverview (es la que
// devuelve la lista), createHousehold, la puerta legal
// (getLegalAcceptance, acceptLegalDocuments), deleteMyAccount, las
// passkeys, logUsage, las notificaciones (leer/marcar), la analítica y
// los usuarios de la app (Desarrollador), las invitaciones generales,
// setModuleDisabled (el propio switch) y las revisiones diarias de
// avisos (checkPeriodicAlerts, checkBackupReminder): el recordatorio de
// respaldo no pertenece a ningún módulo que se apague, así que sigue
// funcionando aunque el dueño apague módulos (paso 7).
export const MODULE_OF_ACTION: Record<string, ModuleId> = {
  // Personal
  updatePersonalSalary: "personal",
  // Movimientos
  saveMovement: "movimientos",
  deleteMovement: "movimientos",
  reverseMovement: "movimientos",
  listMovements: "movimientos",
  scanReceipt: "movimientos",
  importMovements: "movimientos",
  listMovementKeys: "movimientos",
  // Cuentas
  saveAccount: "cuentas",
  deleteAccount: "cuentas",
  saveCashCount: "cuentas",
  listCashCounts: "cuentas",
  // Categorías
  saveCategory: "categorias",
  countCategoryUsage: "categorias",
  addSubcategory: "categorias",
  removeSubcategory: "categorias",
  listCategoryRules: "categorias",
  saveCategoryRule: "categorias",
  deleteCategoryRule: "categorias",
  // Presupuestos
  saveBudget: "presupuestos",
  deleteBudget: "presupuestos",
  snoozeBudgetSuggestion: "presupuestos",
  listBudgetSnoozes: "presupuestos",
  // Fondos
  saveFund: "fondos",
  setFundImportance: "fondos",
  deleteFund: "fondos",
  addFundMovement: "fondos",
  // Aportaciones: sin acciones propias (solo lectura desde getOverview).
  // Metas
  saveGoal: "metas",
  setGoalImportance: "metas",
  saveGoalWithPlan: "metas",
  deleteGoal: "metas",
  addGoalSaving: "metas",
  analyzeGoalPlan: "metas",
  acceptGoalPlan: "metas",
  cancelGoalPlan: "metas",
  analyzeSpendingAdjustment: "metas",
  proposeSpendingAdjustment: "metas",
  acceptSpendingAdjustment: "metas",
  rejectSpendingAdjustment: "metas",
  // Acuerdos
  saveAgreement: "acuerdos",
  voteAgreement: "acuerdos",
  deleteAgreement: "acuerdos",
  // Patrimonio
  savePatrimony: "patrimonio",
  deletePatrimony: "patrimonio",
  // Perfiles
  saveProfile: "perfiles",
  deleteProfile: "perfiles",
  // Hogar
  updateHousehold: "hogar",
  resetAllData: "hogar",
  createInvitation: "hogar",
  deleteInvitation: "hogar",
  resendInvitation: "hogar",
  respondInvitation: "hogar",
  findInvitations: "hogar",
  createGenericHouseholdInvite: "hogar",
  getGenericHouseholdInvite: "hogar",
  createHouseholdCode: "hogar",
  getHouseholdCode: "hogar",
  requestHouseholdJoinByCode: "hogar",
  getJoinRequestStatusByCode: "hogar",
  respondJoinRequest: "hogar",
  // Tandas
  saveTanda: "tandas",
  deleteTanda: "tandas",
  addTandaParticipant: "tandas",
  addSecondNumber: "tandas",
  setTandaStartDate: "tandas",
  transferTandaNumber: "tandas",
  removeTandaParticipant: "tandas",
  setParticipantCard: "tandas",
  drawTanda: "tandas",
  setTandaPayment: "tandas",
  createMercadoPagoOrder: "tandas",
  checkMercadoPagoOrder: "tandas",
  verifyTandaPayment: "tandas",
  createTandaInvitation: "tandas",
  respondTandaInvitation: "tandas",
  cancelTandaInvitation: "tandas",
  rateOrganizer: "tandas",
  sendTandaReminder: "tandas",
  setTandaRole: "tandas",
  setTandaImportance: "tandas",
  setTandaFixedNumber: "tandas",
  addTandaFine: "tandas",
  payTandaFine: "tandas",
  verifyTandaFine: "tandas",
  voteExcludeParticipant: "tandas",
  reassignExcludedTurn: "tandas",
  addReplacementParticipant: "tandas",
  confirmTandaDelivery: "tandas",
  addTandaFundEntry: "tandas",
  listMyTandas: "tandas",
  markTandaParticipantNotificationsRead: "tandas",
  // Recurrentes
  listRecurringRules: "recurrentes",
  saveRecurringRule: "recurrentes",
  deleteRecurringRule: "recurrentes",
  setRecurringRuleActive: "recurrentes",
  checkDueRecurring: "recurrentes",
  confirmRecurringOccurrence: "recurrentes",
  skipRecurringOccurrence: "recurrentes",
  // Análisis financiero e impuestos (pista #7 y paquete contable)
  getFinancialAnalysis: "analisis",
  getApartados: "analisis",
  saveInvoices: "analisis",
  suggestInvoiceLinks: "analisis",
  linkInvoice: "analisis",
  unlinkInvoice: "analisis",
  getDiotProviders: "analisis",
  saveDiotProvider: "analisis",
  deleteInvoice: "analisis",
  validateSatMetadata: "analisis",
  confirmSatValidation: "analisis",
  setTaxRegime: "analisis",
  checkIvaReminder: "analisis",
  // Guía
  loadDemo: "guia",
  // Legales: sin acciones propias (la puerta legal nunca se bloquea).
};

const SETTINGS_KEY = "disabled_modules";

/** Mensaje del 400 cuando una acción pertenece a un módulo apagado
 * (mismo patrón que la DIOT sin premium). */
export function moduleDisabledMessage(moduleId: ModuleId): string {
  return `El módulo ${MODULE_LABELS[moduleId]} está apagado por el dueño de la app.`;
}

/** Lee la lista global de módulos apagados. Tolerante: sin la tabla
 * (SQL aún no corrido) o sin la fila, devuelve la lista vacía. */
export async function readDisabledModules(db: Db): Promise<ModuleId[]> {
  try {
    const rows = await db.execute(
      sql`SELECT value FROM app_settings WHERE key = ${SETTINGS_KEY}`,
    );
    const raw = (rows as unknown as { value?: unknown }[])[0]?.value;
    if (typeof raw !== "string") return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const known = new Set<string>(SWITCHABLE_MODULE_IDS);
    return parsed.filter((m): m is ModuleId => typeof m === "string" && known.has(m));
  } catch {
    // Sin tabla, la app sigue como hoy.
    return [];
  }
}

export async function isModuleDisabled(db: Db, moduleId: ModuleId): Promise<boolean> {
  const list = await readDisabledModules(db);
  return list.includes(moduleId);
}

/** Enciende o apaga un módulo y devuelve la lista nueva. Exige que la
 * tabla exista: si falta, el dueño debe correr primero
 * supabase/add-disabled-modules.sql; el error lo dice así. */
export async function setModuleDisabled(
  db: Db,
  moduleId: ModuleId,
  disabled: boolean,
): Promise<ModuleId[]> {
  const current = await readDisabledModules(db);
  const next = disabled
    ? Array.from(new Set([...current, moduleId]))
    : current.filter((m) => m !== moduleId);
  const value = JSON.stringify(next);
  try {
    const existing = await db.execute(
      sql`SELECT key FROM app_settings WHERE key = ${SETTINGS_KEY}`,
    );
    if ((existing as unknown as unknown[]).length > 0) {
      await db.execute(
        sql`UPDATE app_settings SET value = ${value}, updated_at = now() WHERE key = ${SETTINGS_KEY}`,
      );
    } else {
      await db.execute(
        sql`INSERT INTO app_settings (key, value) VALUES (${SETTINGS_KEY}, ${value})`,
      );
    }
  } catch {
    throw new Error(
      "Falta correr supabase/add-disabled-modules.sql en el SQL Editor de Supabase para activar el interruptor de módulos.",
    );
  }
  return next;
}
