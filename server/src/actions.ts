import { defineAction, rateLimitDb, z, type ActionsModule, type Ctx } from "./space-shim.js";
import { MODULE_LABELS, SWITCHABLE_MODULE_IDS, isModuleDisabled, readDisabledModules, setModuleDisabled, type ModuleId } from "./moduleSwitch.js";
import {
  mpCreateOrder,
  mpExternalReference,
  mpGetOrder,
  mpMarkPaidFromReference,
  parseMpExternalReference,
  requireMpToken,
} from "./mercadopago.js";
import { and, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { getRate, listStoredRates, toHousehold } from "./exchange.js";
import { ART96_MONTHLY, ART152_ANNUAL, applyTariff, resicoMonthIsr } from "./lib/isrTables.js";
import { randomUUID } from "node:crypto";
import * as schema from "./schema.js";
import { fmtDateEs, notifyTandaNoReadAuthorization, notifyTandaOrganizer, notifyTandaOrganizerAcceptOtherEmail, notifyTandaOrganizerFine } from "./tandaNotify.js";
import { supabaseAdmin } from "./supabase.js";
import { findHouseholdCodeToken, findHouseholdGenericToken, GENERIC_HOUSEHOLD_INVITE_TTL_DAYS, isHouseholdCodeToken, isHouseholdGenericToken, issueHouseholdCodeToken, issueInviteToken, inviteUrl, markToken, markTokensForInvitation, normalizeHouseholdCode, replaceHouseholdGenericTokens, resolveInviteToken, tokenIsUsable, type InviteKind } from "./invites.js";
import { mailConfigured, sendInviteEmail } from "./mail.js";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import {
  buildRegistrationOptions,
  checkCurrentPassword,
  deleteCredential,
  isMissingTableError,
  listUserCredentials,
  registrationResponseSchema,
  verifyRegistration,
} from "./webauthn.js";

const vis = z.enum(["private", "shared"]);
const okRes = z.object({ ok: z.literal(true), id: z.number().optional() });
type Ok = z.infer<typeof okRes>;

// ---- Seguridad (checklist aplicado: validación en el servidor, permisos por hogar,
// límites de peticiones, registro de actividad; sin claves ni secretos en el código) ----
// Límite de peticiones por operación, en memoria del proceso: frena abusos y errores en
// cadena. Las operaciones costosas (lectura automática con IA) tienen el límite más estricto.
async function rateLimit(key: string, max: number, windowMs: number) {
  await rateLimitDb(key, max, windowMs);
}
// Registro de actividad (auditoría): nunca debe bloquear la operación principal.
async function logActivity(ctx: Ctx, householdId: number, action: string, detail: string) {
  try { const db = ctx.db; await db.insert(schema.activityLog).values({ householdId, action, detail: detail.slice(0, 300) }); } catch { /* sin registro antes que sin operación */ }
}
// H-01 (hardening idea #22): al actualizar por id, la fila debe existir y
// pertenecer al hogar de quien llama. El despachador solo valida ser miembro
// del hogar que el cliente afirma; sin esta comprobación, un usuario de otro
// hogar podía sobrescribir cuentas, metas, presupuestos, patrimonio,
// categorías y perfiles ajenos (incluido degradar al admin con saveProfile).
// Mismo patrón que saveMovement/saveFund.
async function requireRowHousehold(db: Ctx["db"], table: any, id: number, householdId: number, label: string): Promise<void> {
  const rows = await db.select({ householdId: table.householdId }).from(table).where(eq(table.id, id)).limit(1);
  if (!rows[0] || rows[0].householdId !== householdId) throw new Error(`${label} no pertenece a este hogar.`);
}
// M-02 (hardening idea #22): la lectura privada ya se respeta
// (canSeeMovement: el admin ve todo; un integrante ve solo los
// Compartidos y los suyos), pero la escritura no. Un integrante que
// adivinara el id de un movimiento privado ajeno podía editarlo (y
// volverlo compartido: bypass completo de la privacidad), borrarlo o
// reversarlo. La escritura exige lo mismo que la lectura: admin, o
// movimiento compartido, o propio. Devuelve la fila para seguir con
// las comprobaciones propias de cada acción (reversión, etc.).
async function requireMovementVisibleRow(ctx: Ctx, db: Ctx["db"], row: typeof schema.movements.$inferSelect | undefined, householdId: number | null): Promise<typeof schema.movements.$inferSelect> {
  if (!row || (householdId != null && row.householdId !== householdId)) throw new Error("El movimiento indicado no pertenece a este hogar.");
  if (ctx.userRole === "admin") return row;
  if (row.visibility === "shared") return row;
  const hid = householdId ?? row.householdId;
  const profs = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(and(eq(schema.profiles.householdId, hid), eq(schema.profiles.userId, ctx.user.id)));
  if (row.profileId != null && profs.some((p) => p.id === row.profileId)) return row;
  throw new Error("Este movimiento es privado y no le pertenece.");
}
async function requireMovementVisible(ctx: Ctx, db: Ctx["db"], movementId: number, householdId: number | null): Promise<typeof schema.movements.$inferSelect> {
  const rows = await db.select().from(schema.movements).where(eq(schema.movements.id, movementId)).limit(1);
  return requireMovementVisibleRow(ctx, db, rows[0], householdId);
}

// ---- Avisos dentro de la app (campanita + insignia del icono) ----
// Un aviso por integrante del hogar (user_id destinatario). Nunca bloquea
// la operación principal: si la tabla aún no existe (falta correr
// supabase/notifications.sql), la inserción falla en silencio y la app
// sigue funcionando sin avisos.
type NotifInput = { type: "nuevo_integrante" | "gasto_umbral" | "presupuesto_excedido" | "presupuesto_80" | "gasto_anomalo" | "suscripcion_sube" | "tarjeta_corte" | "tarjeta_pago" | "plan_aporte" | "plan_mes_sin_aporte" | "plan_en_riesgo" | "meta_cumplida" | "ajuste_gasto" | "ajuste_sobrante" | "pago_tanda" | "nueva_opinion" | "respuesta_opinion" | "aceptacion_otro_correo" | "recordatorio_tanda" | "presupuesto_sugerido" | "gasto_recurrente" | "exclusion_tanda" | "recordatorio_iva" | "recordatorio_respaldo"; title: string; body: string; amount?: number | null; target: string };
async function notifyHousehold(ctx: Ctx, householdId: number, n: NotifInput, excludeUserId?: string | null) {
  try {
    const members = await ctx.db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, householdId));
    const targets = members.filter(m => m.userId !== excludeUserId);
    if (targets.length === 0) return;
    await ctx.db.insert(schema.notifications).values(targets.map(m => ({ householdId, userId: m.userId, type: n.type, title: n.title, body: n.body, amount: n.amount ?? null, target: n.target, isRead: 0 })));
  } catch { /* tabla aún no creada: la operación principal sigue */ }
}
// Aviso de una tanda a TODOS sus participantes: notifyHousehold solo llega
// a los miembros del hogar, así que un participante invitado solo de tanda
// (sin membresía desde d85c1bc) no se enteraba de lo de SU tanda — por
// ejemplo, de que alguien nuevo se unió. Aquí se suman los participantes
// de la tanda (resueltos por su perfil en el hogar o por su cuenta) a los
// miembros del hogar, sin duplicados. Nunca bloquea la operación
// principal: si la tabla aún no existe, la inserción falla en silencio.
async function notifyTandaParticipants(ctx: Ctx, householdId: number, tandaId: number, n: NotifInput, excludeUserId?: string | null) {
  try {
    const members = await ctx.db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, householdId));
    const userIds = new Set(members.map(m => m.userId));
    const parts = await ctx.db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, tandaId));
    const profs = await ctx.db.select().from(schema.profiles).where(eq(schema.profiles.householdId, householdId));
    for (const p of parts) {
      if ((p as unknown as { excluded?: number }).excluded === 1) continue;
      const email = (p.email || "").trim().toLowerCase();
      if (!email) continue;
      const uid = profs.find(pr => (pr.email || "").trim().toLowerCase() === email)?.userId ?? await findUserIdByEmail(ctx.db, email);
      if (uid) userIds.add(uid);
    }
    if (excludeUserId) userIds.delete(excludeUserId);
    if (userIds.size === 0) return;
    await ctx.db.insert(schema.notifications).values([...userIds].map(uid => ({ householdId, userId: uid, type: n.type, title: n.title, body: n.body, amount: n.amount ?? null, target: n.target, isRead: 0 })));
  } catch { /* tabla aún no creada: la operación principal sigue */ }
}
// Hogares de tandas en las que el usuario participa por correo sin ser
// miembro de verdad de ese hogar (invitado solo de tanda, sin membresía
// desde d85c1bc): sus avisos de esas tandas también deben llegarle a su
// campanilla aunque su hogar activo sea su Personal. Sin esto, un aviso
// creado con el hogar del invitador es invisible para el invitado, porque
// listNotifications se acota al hogar activo. Solo hogares de invitado:
// si es miembro de verdad del hogar, sus avisos ya se ven al cambiar a
// ese hogar y no se agregan aquí (el comportamiento de miembros no
// cambia). Solo devuelve hogares; los avisos siempre se acotan además por
// userId, así que nunca se filtra un aviso ajeno.
async function guestTandaHouseholdIds(db: Ctx["db"], userId: string, userEmail: string): Promise<number[]> {
  const email = (userEmail || "").trim().toLowerCase();
  if (!email) return [];
  const myParts = await db.select().from(schema.tandaParticipants).where(sql`lower(${schema.tandaParticipants.email}) = ${email}`);
  const active = myParts.filter(p => (p as unknown as { excluded?: number }).excluded !== 1);
  if (active.length === 0) return [];
  const tandaIds = [...new Set(active.map(p => p.tandaId))];
  const tds = await db.select().from(schema.tandas).where(inArray(schema.tandas.id, tandaIds));
  const out: number[] = [];
  for (const hid of [...new Set(tds.map(t => t.householdId))]) {
    const mems = await db.select().from(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, hid), eq(schema.householdMembers.userId, userId)));
    if (mems.length > 0 && !(await isTandaOnlyMember(db, userId, userEmail, hid))) continue;
    out.push(hid);
  }
  return out;
}
const moneyShort = (n: number) => `$${Math.round(n * 100) / 100}`;
// Dinero con dos decimales y separador de miles («$1,346.62»): el
// formato del cuerpo del aviso del recordatorio de IVA (pista #7).
const money2s = (n: number) => `$${n.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Texto del aviso de sugerencia de presupuesto: el promedio es honesto —
// sin meses con datos no hay promedio que mostrar (con 18 días de
// historia, el promedio de 3 meses sería $0 y no dice nada); con 1-2
// meses se dice cuántos; con 3 se mantiene el texto de siempre.
const budgetSuggestionBody = (catName: string, monthTotal: number, threshold: number, suggested: number, avg: number, monthsWithData: number) => {
  const avgText = monthsWithData === 0
    ? "Aún no hay promedio de meses anteriores"
    : monthsWithData === 3
      ? `Promedio 3 meses: ${moneyShort(avg)}`
      : `Promedio de ${monthsWithData} ${monthsWithData === 1 ? "mes" : "meses"}: ${moneyShort(avg)}`;
  return `${catName} lleva ${moneyShort(monthTotal)} este mes y superó su límite de ${moneyShort(threshold)}. ¿Quiere crearle un presupuesto? Límite sugerido: ${moneyShort(suggested)} · ${avgText}.`;
};
// Crea el aviso `presupuesto_sugerido` para una categoría sin presupuesto
// en un mes, si no hay ya uno vivo para esa categoría+mes (clave: el
// nombre de la categoría en el cuerpo + mes, vía unreadAlertExists).
// Devuelve true si lo creó. La usan la rama (f) de checkMovementAlerts
// (al cruzar el umbral con un gasto nuevo) y la reparación al abrir la
// campanilla (categorías que ya estaban arriba del umbral antes de que
// existiera la regla).
async function createBudgetSuggestion(ctx: Ctx, householdId: number, args: { categoryId: number; catName: string; month: string; monthTotal: number; threshold: number; active: { categoryId: number | null; date: string; type: string; amount: number }[] }): Promise<boolean> {
  const prevMonths = [ymAdd(args.month, -1), ymAdd(args.month, -2), ymAdd(args.month, -3)];
  const prevTotals = prevMonths.map((ym) => args.active.filter((m) => m.categoryId === args.categoryId && m.date.startsWith(ym) && (m.type === "expense" || m.type === "debt_payment")).reduce((s, m) => s + m.amount, 0));
  const monthsWithData = prevTotals.filter((t) => t > 0).length;
  const avg = monthsWithData > 0 ? prevTotals.reduce((s, t) => s + t, 0) / monthsWithData : 0;
  const suggested = Math.ceil(Math.max(args.monthTotal, avg) / 100) * 100;
  // Posposición: si el hogar dijo «No por ahora» para esta categoría+mes
  // y el total aún no llega al monto guardado, no se crea aviso nuevo.
  const snoozedUntil = await getBudgetSnooze(ctx.db, householdId, args.categoryId, args.month);
  if (snoozedUntil != null && args.monthTotal < snoozedUntil) return false;
  if (await unreadAlertExists(ctx, householdId, "presupuesto_sugerido", `${args.catName} lleva`, args.month)) return false;
  await notifyHousehold(ctx, householdId, { type: "presupuesto_sugerido", title: `${args.catName} no tiene presupuesto`, body: budgetSuggestionBody(args.catName, args.monthTotal, args.threshold, suggested, avg, monthsWithData), amount: suggested, target: "presupuestos" });
  return true;
}
// Posposición del aviso de sugerencia de presupuesto (tabla
// budget_suggestion_snoozes, supabase/add-budget-suggestion-snooze.sql):
// «Avísame de nuevo cuando el total del mes llegue a $X», una fila por
// hogar, categoría y mes. Acceso por SQL directo (lección Drizzle): la
// tabla NO está en el esquema de Drizzle; si el SQL aún no se ha corrido,
// la lectura devuelve null (sin posposición) y la escritura devuelve false
// (el cliente lo avisa), y el aviso con sus dos botones sigue funcionando.
async function getBudgetSnooze(db: Ctx["db"], householdId: number, categoryId: number, month: string): Promise<number | null> {
  try {
    const res = (await db.execute(sql`SELECT next_threshold FROM budget_suggestion_snoozes WHERE household_id = ${householdId} AND category_id = ${categoryId} AND month = ${month} LIMIT 1`)) as unknown as { rows?: { next_threshold: number }[] } | { next_threshold: number }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    return rows[0]?.next_threshold ?? null;
  } catch { return null; }
}
async function listBudgetSnoozeMap(db: Ctx["db"], householdId: number, month: string): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const res = (await db.execute(sql`SELECT category_id, next_threshold FROM budget_suggestion_snoozes WHERE household_id = ${householdId} AND month = ${month}`)) as unknown as { rows?: { category_id: number; next_threshold: number }[] } | { category_id: number; next_threshold: number }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) out.set(row.category_id, row.next_threshold);
  } catch { /* tabla aún no creada */ }
  return out;
}
async function saveBudgetSnooze(db: Ctx["db"], householdId: number, categoryId: number, month: string, nextThreshold: number): Promise<boolean> {
  try {
    await db.execute(sql`INSERT INTO budget_suggestion_snoozes (household_id, category_id, month, next_threshold) VALUES (${householdId}, ${categoryId}, ${month}, ${nextThreshold}) ON CONFLICT (household_id, category_id, month) DO UPDATE SET next_threshold = EXCLUDED.next_threshold, created_at = now()`);
    return true;
  } catch { return false; }
}
// Campos nuevos de budgets (supabase/add-budget-subcategory.sql):
// subcategory (NULL = toda la categoría), include_prior_expenses
// (FALSE = nace «como nuevo»: solo cuentan los gastos registrados desde
// su creación) y created_at (corte del «como nuevo»). La fecha de inicio
// elegida (supabase/add-budget-start-date.sql) vive aparte: start_date
// (NULL = sin fecha elegida, el corte es created_at). NO van en el
// esquema de Drizzle — se leen y escriben solo con SQL directo en
// try/catch, con listas de columnas explícitas: si el SQL aún no se
// corrió, la lectura dice «comportamiento viejo» y la escritura devuelve
// false (el cliente avisa), en vez de romper — mismo patrón que las
// posposiciones de presupuesto y la importancia de metas.
// La fecha de inicio se lee en su propia consulta: si solo se corrió el
// primer SQL y falta el segundo, la lectura de start_date falla sola y
// no arrastra la de subcategoría y previos.
type BudgetExtra = { subcategory: string | null; includePrior: boolean; createdAt: number | null; startDate: string | null };
function toDateStr(v: string | Date | null): string | null {
  if (v == null) return null;
  if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}$/.test(v.slice(0, 10)) ? v.slice(0, 10) : null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return null;
}
async function readBudgetExtras(db: Ctx["db"], householdId: number): Promise<Map<number, BudgetExtra>> {
  const out = new Map<number, BudgetExtra>();
  try {
    const res = (await db.execute(sql`SELECT id, subcategory, include_prior_expenses, created_at FROM budgets WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; subcategory: string | null; include_prior_expenses: boolean | null; created_at: string | Date | null }[] } | { id: number; subcategory: string | null; include_prior_expenses: boolean | null; created_at: string | Date | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) out.set(row.id, { subcategory: row.subcategory ?? null, includePrior: row.include_prior_expenses ?? true, createdAt: row.created_at == null ? null : (row.created_at instanceof Date ? row.created_at.getTime() : new Date(String(row.created_at)).getTime()), startDate: null });
  } catch { /* columnas aún no creadas: comportamiento viejo */ }
  return out;
}
async function readBudgetStartDates(db: Ctx["db"], householdId: number): Promise<Map<number, string | null>> {
  const out = new Map<number, string | null>();
  try {
    const res = (await db.execute(sql`SELECT id, start_date FROM budgets WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; start_date: string | Date | null }[] } | { id: number; start_date: string | Date | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) { const d = toDateStr(row.start_date); if (d != null) out.set(row.id, d); }
  } catch { /* columna aún no creada: sin fecha elegida */ }
  return out;
}
async function writeBudgetExtra(db: Ctx["db"], budgetId: number, subcategory: string | null, includePrior: boolean): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE budgets SET subcategory = ${subcategory}, include_prior_expenses = ${includePrior} WHERE id = ${budgetId}`);
    return true;
  } catch { return false; }
}
async function writeBudgetStartDate(db: Ctx["db"], budgetId: number, startDate: string | null): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE budgets SET start_date = ${startDate} WHERE id = ${budgetId}`);
    return true;
  } catch { return false; }
}
// Asignación de un gasto a un presupuesto (pregunta al meter el gasto,
// supabase/add-movement-budget-assignment.sql): columna nueva
// movements.budget_id (INTEGER, sin clave foránea a propósito: si el
// presupuesto se borra, la asignación queda vieja y el gasto cae en las
// reglas de reclamo). Acceso por SQL directo (lección Drizzle): la
// columna NO está en el esquema de Drizzle; si el SQL aún no se ha
// corrido, la lectura devuelve un mapa vacío y la escritura false, en
// vez de romper — mismo patrón que los extras de presupuesto.
async function readMovementBudgetIds(db: Ctx["db"], householdId: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const res = (await db.execute(sql`SELECT id, budget_id FROM movements WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; budget_id: number | null }[] } | { id: number; budget_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) if (row.budget_id != null) out.set(row.id, row.budget_id);
  } catch { /* columna aún no creada: sin asignaciones */ }
  return out;
}
async function readMovementBudgetId(db: Ctx["db"], movementId: number): Promise<number | null> {
  try {
    const res = (await db.execute(sql`SELECT budget_id FROM movements WHERE id = ${movementId} LIMIT 1`)) as unknown as { rows?: { budget_id: number | null }[] } | { budget_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    return rows[0]?.budget_id ?? null;
  } catch { return null; }
}
async function writeMovementBudgetId(db: Ctx["db"], movementId: number, budgetId: number | null): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE movements SET budget_id = ${budgetId} WHERE id = ${movementId}`);
    return true;
  } catch { return false; }
}
// División de un gasto entre categorías (supabase/split-movements.sql):
// las partes de un gasto dividido comparten movements.split_group_id
// (TEXT, sin clave foránea: el grupo es solo una etiqueta que une las
// partes; borrar una parte no deja al resto inválido porque el servidor
// borra el grupo completo junto). Acceso por SQL directo (lección
// Drizzle, igual que movements.budget_id): la columna NO está en el
// esquema de Drizzle; sin el SQL, la lectura devuelve vacío y la
// escritura false, en vez de romper. La foto del comprobante se adjunta
// solo a la primera parte del grupo (el comprobante es uno solo; la
// entrada agrupada lo muestra una vez).
async function readMovementSplitGroups(db: Ctx["db"], householdId: number): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  try {
    const res = (await db.execute(sql`SELECT id, split_group_id FROM movements WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; split_group_id: string | null }[] } | { id: number; split_group_id: string | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) if (row.split_group_id != null) out.set(row.id, row.split_group_id);
  } catch { /* columna aún no creada: sin grupos */ }
  return out;
}
async function readMovementSplitGroupId(db: Ctx["db"], movementId: number): Promise<string | null> {
  try {
    const res = (await db.execute(sql`SELECT split_group_id FROM movements WHERE id = ${movementId} LIMIT 1`)) as unknown as { rows?: { split_group_id: string | null }[] } | { split_group_id: string | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    return rows[0]?.split_group_id ?? null;
  } catch { return null; }
}
async function readSplitGroupPartIds(db: Ctx["db"], groupId: string, householdId: number): Promise<number[]> {
  try {
    const res = (await db.execute(sql`SELECT id FROM movements WHERE split_group_id = ${groupId} AND household_id = ${householdId} ORDER BY id`)) as unknown as { rows?: { id: number }[] } | { id: number }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    return rows.map((r) => r.id);
  } catch { return []; }
}
// ---- Conversión de moneda (alcance B, supabase/exchange-rates.sql) ----
// movements.amount sigue siendo SIEMPRE el equivalente en la moneda del
// hogar: todo el código existente (totales, presupuestos, fondos, tandas,
// saldos) funciona sin cambios. Los campos nuevos son solo informativos,
// salvo transfer_to_amount (el lado destino de un traspaso). Las columnas
// NO están en el esquema Drizzle (lección Drizzle): acceso por SQL directo
// con listas explícitas, tolerante — sin el SQL, las lecturas devuelven
// vacío y las escrituras false, y la app sigue como hoy. La conversión
// queda CONGELADA al registrar: importe original + moneda + equivalente +
// tasa usada y su fecha. Solo hay conversión cuando la moneda difiere de
// la del hogar; en cualquier otro caso no hay aviso ni campos nuevos.
// La dirección es siempre base=moneda original, destino=moneda del hogar:
// equivalente = round2(importe * tasa) (toHousehold, en exchange.ts).
export type MovementFx = { originalAmount: number | null; originalCurrency: string | null; exchangeRate: number | null; exchangeRateDate: string | null; transferToAmount: number | null };
async function readMovementFx(db: Ctx["db"], householdId: number): Promise<Map<number, MovementFx>> {
  const out = new Map<number, MovementFx>();
  try {
    const res = (await db.execute(sql`SELECT id, original_amount, original_currency, exchange_rate, exchange_rate_date, transfer_to_amount FROM movements WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; original_amount: number | null; original_currency: string | null; exchange_rate: number | null; exchange_rate_date: string | null; transfer_to_amount: number | null }[] } | { id: number; original_amount: number | null; original_currency: string | null; exchange_rate: number | null; exchange_rate_date: string | null; transfer_to_amount: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const r of rows) out.set(r.id, { originalAmount: r.original_amount, originalCurrency: r.original_currency, exchangeRate: r.exchange_rate, exchangeRateDate: r.exchange_rate_date, transferToAmount: r.transfer_to_amount });
  } catch { /* columnas aún no creadas */ }
  return out;
}
async function writeMovementFx(db: Ctx["db"], movementId: number, fx: MovementFx): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE movements SET original_amount = ${fx.originalAmount}, original_currency = ${fx.originalCurrency}, exchange_rate = ${fx.exchangeRate}, exchange_rate_date = ${fx.exchangeRateDate}, transfer_to_amount = ${fx.transferToAmount} WHERE id = ${movementId}`);
    return true;
  } catch { return false; }
}
// ---- IVA de un gasto (supabase/add-movements-iva.sql, 2026-12-05) ----
// movements.tax_rate (16/8/0/NULL; 0 = exento, distinto de NULL) y
// movements.tax_amount (moneda del hogar, NULL = sin registrar). El IVA
// es una parte del importe ya registrado, no un cargo extra: ningún
// total, saldo ni presupuesto cambia por él. Las columnas NO están en el
// esquema Drizzle (lección Drizzle): acceso por SQL directo con listas
// explícitas, tolerante — sin el SQL, las lecturas devuelven vacío y las
// escrituras false, y la app sigue como hoy.
export type MovementTax = { taxRate: number | null; taxAmount: number | null };
async function readMovementTax(db: Ctx["db"], householdId: number): Promise<Map<number, MovementTax>> {
  const out = new Map<number, MovementTax>();
  try {
    const res = (await db.execute(sql`SELECT id, tax_rate, tax_amount FROM movements WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; tax_rate: number | null; tax_amount: number | null }[] } | { id: number; tax_rate: number | null; tax_amount: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const r of rows) out.set(r.id, { taxRate: r.tax_rate, taxAmount: r.tax_amount });
  } catch { /* columnas aún no creadas */ }
  return out;
}
async function writeMovementTax(db: Ctx["db"], movementId: number, tax: MovementTax): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE movements SET tax_rate = ${tax.taxRate}, tax_amount = ${tax.taxAmount} WHERE id = ${movementId}`);
    return true;
  } catch { return false; }
}
// ¿Existen las columnas de IVA? Una sola sonda: si la consulta falla, el
// SQL aún no se corrió y el módulo muestra «IVA no disponible» en vez de
// romperse (misma degradación que budget_id/split_group_id).
async function taxColumnsExist(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    await db.execute(sql`SELECT tax_rate, tax_amount FROM movements WHERE household_id = ${householdId} LIMIT 1`);
    return true;
  } catch { return false; }
}
// ---- Marca deducible de un gasto (supabase/add-movements-deductible.sql,
// mejora #6 del pull de 1,000, 2026-12-06) ----
// movements.is_deductible (TRUE = deducible, FALSE = marcado como no
// deducible, NULL = sin marca). Solo en gastos: la validación vive en
// saveMovement. Mismo patrón que el IVA: la columna NO está en el esquema
// Drizzle, acceso por SQL directo con listas explícitas, tolerante — sin
// el SQL, las lecturas devuelven vacío y las escrituras false, y el
// análisis muestra «Deducibles no disponibles» en vez de romperse.
async function readMovementDeductible(db: Ctx["db"], householdId: number): Promise<Map<number, boolean | null>> {
  const out = new Map<number, boolean | null>();
  try {
    const res = (await db.execute(sql`SELECT id, is_deductible FROM movements WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; is_deductible: boolean | null }[] } | { id: number; is_deductible: boolean | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const r of rows) out.set(r.id, r.is_deductible);
  } catch { /* columna aún no creada */ }
  return out;
}
async function writeMovementDeductible(db: Ctx["db"], movementId: number, value: boolean | null): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE movements SET is_deductible = ${value} WHERE id = ${movementId}`);
    return true;
  } catch { return false; }
}
// ¿Existe la columna de la marca deducible? Una sola sonda: si la
// consulta falla, el SQL aún no se corrió y la tarjeta muestra
// «Deducibles no disponibles» en vez de romperse.
async function deductibleColumnsExist(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    await db.execute(sql`SELECT is_deductible FROM movements WHERE household_id = ${householdId} LIMIT 1`);
    return true;
  } catch { return false; }
}
// ---- Régimen fiscal y plan premium del hogar (supabase/
// add-households-tax-regime.sql, pista ISR del paquete contable,
// 2026-12-06) ----
// households.tax_regime ('resico' | 'actividad_empresarial', NULL = sin
// elegir), tax_regime_set_at, is_premium y premium_until. Las columnas
// NO están en el esquema Drizzle (lección Drizzle): acceso por SQL
// directo, tolerante — sin el SQL, todo nulo / isPremium false y la
// vista ISR muestra «ISR no disponible» en vez de romperse.
// Premium (contrato §2, reconciliación R1): modo 'familiar' Y
// is_premium IS TRUE Y (premium_until IS NULL O premium_until > now()).
// Un hogar Personal nunca es premium, aunque la marca esté puesta.
export type TaxRegime = "resico" | "actividad_empresarial";
export type HouseholdTaxSettings = {
  columnsExist: boolean;
  mode: string;
  taxRegime: TaxRegime | null;
  taxRegimeSetAt: string | null;
  isPremium: boolean;
  premiumUntil: string | null;
};
const toIsoString = (v: unknown): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  const s = String(v);
  return s === "" ? null : s;
};
async function readHouseholdTaxSettings(db: Ctx["db"], householdId: number): Promise<HouseholdTaxSettings> {
  const fallback: HouseholdTaxSettings = { columnsExist: false, mode: "familiar", taxRegime: null, taxRegimeSetAt: null, isPremium: false, premiumUntil: null };
  try {
    const rows = rowsOfSql<{ mode: string; tax_regime: string | null; tax_regime_set_at: string | Date | null; is_premium: boolean | null; premium_until: string | Date | null }>(await db.execute(sql`SELECT mode, tax_regime, tax_regime_set_at, is_premium, premium_until FROM households WHERE id = ${householdId} LIMIT 1`));
    const r = rows[0];
    if (!r) return fallback;
    const regime = r.tax_regime === "resico" || r.tax_regime === "actividad_empresarial" ? r.tax_regime : null;
    return {
      columnsExist: true,
      mode: r.mode ?? "familiar",
      taxRegime: regime,
      taxRegimeSetAt: toIsoString(r.tax_regime_set_at),
      isPremium: r.is_premium === true,
      premiumUntil: toIsoString(r.premium_until),
    };
  } catch { return fallback; }
}
function isPremiumHousehold(settings: HouseholdTaxSettings, now: Date = new Date()): boolean {
  if (settings.mode !== "familiar") return false;
  if (!settings.isPremium) return false;
  if (settings.premiumUntil == null) return true;
  const until = new Date(settings.premiumUntil);
  return !Number.isNaN(until.getTime()) && until.getTime() > now.getTime();
}
// Revisión de deducibles según las reglas generales del SAT (mejora
// #6, art. 27, fr. III, LISR): lista de revisión, no veredicto. Solo
// los gastos marcados deducibles del rango [start, end), mismos filtros
// que el resumen. R1: ¿tiene su CFDI ligado? R2: ¿efectivo y monto
// mayor a $2,000.00? La R2 solo se evalúa en MXN (el tope de la ley es
// en pesos). Se usa para el mes y para el acumulado del ejercicio.
export type DeductibleReviewItem = { movementId: number; concept: string; amount: number; date: string; hasInvoice: boolean; isCash: boolean; cashCheckSkipped: boolean; reasons: ("sin_factura" | "efectivo_mayor_2000")[] };
export type DeductibleReview = { okAmount: number; okCount: number; reviewAmount: number; reviewCount: number; items: DeductibleReviewItem[] };
async function computeDeductibleReview(db: Ctx["db"], hid: number, start: string, end: string, opts: { isAdmin: boolean; myProfileIds: Set<number>; accounts: { id: number; type: string; name: string }[]; allLinkedMovementIds: Set<number>; currency: string }): Promise<DeductibleReview> {
  const dedMap = await readMovementDeductible(db, hid);
  const movsR = await db.select().from(schema.movements).where(and(eq(schema.movements.householdId, hid), gte(schema.movements.date, start), lt(schema.movements.date, end)));
  const reversedIds = new Set(movsR.filter((mm) => mm.reversalOfId != null).map((mm) => mm.reversalOfId as number));
  const canSee = (mm: { visibility: string; profileId: number | null }): boolean => opts.isAdmin || mm.visibility === "shared" || (mm.profileId != null && opts.myProfileIds.has(mm.profileId));
  const accountById = new Map(opts.accounts.map((a) => [a.id, a]));
  const isCash = (accountId: number | null): boolean => {
    if (accountId == null) return false;
    const a = accountById.get(accountId);
    return a != null && (a.type === "cash" || a.name.trim().toLowerCase() === "efectivo");
  };
  const cashCheckSkipped = opts.currency !== "MXN";
  const items: DeductibleReviewItem[] = [];
  let okAmount = 0, okCount = 0, reviewAmount = 0, reviewCount = 0;
  for (const mm of movsR) {
    if (mm.type !== "expense" || mm.reversalOfId != null || reversedIds.has(mm.id)) continue;
    if (!canSee(mm)) continue;
    if (dedMap.get(mm.id) !== true) continue;
    const hasInvoice = opts.allLinkedMovementIds.has(mm.id);
    const cash = isCash(mm.accountId ?? null);
    const reasons: ("sin_factura" | "efectivo_mayor_2000")[] = [];
    if (!hasInvoice) reasons.push("sin_factura");
    if (!cashCheckSkipped && cash && mm.amount > 2000) reasons.push("efectivo_mayor_2000");
    items.push({ movementId: mm.id, concept: mm.concept, amount: round2(mm.amount), date: mm.date, hasInvoice, isCash: cash, cashCheckSkipped, reasons });
    if (reasons.length === 0) { okAmount = round2(okAmount + mm.amount); okCount++; }
    else { reviewAmount = round2(reviewAmount + mm.amount); reviewCount++; }
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.movementId - b.movementId);
  return { okAmount, okCount, reviewAmount, reviewCount, items };
}
// IVA de un importe con tasa, redondeado a centavos: el IVA es la parte
// del total que corresponde a la tasa (total − total/(1+tasa/100)).
// Ejemplo: $1,000.00 al 16% → subtotal $862.07, IVA $137.93.
const taxFromRate = (amount: number, rate: number): number => round2(amount - amount / (1 + rate / 100));
// ---- Facturas (CFDI) recibidas (supabase/add-invoices.sql, 2026-12-05) ----
// Tabla invoices: solo los campos extraídos de cada XML de CFDI 4.0 que
// el usuario sube. El XML crudo, los sellos y los certificados NO se
// guardan ni se envían al servidor: el XML se lee en el teléfono y solo
// viajan los campos extraídos. La tabla NO está en el esquema Drizzle
// (lección Drizzle): acceso por SQL directo con listas explícitas,
// tolerante — sin el SQL, las lecturas devuelven vacío y las escrituras
// fallan con mensaje formal, y la app sigue como hoy. El ligado vive en
// invoices.movement_id (movements no cambia). La tasa del XML SÍ se
// guarda en la factura desde la pista #8 (supabase/
// add-invoices-tax-rate.sql): al subir se escribe en invoices.tax_rate
// (16, 8, 0 o NULL = exento); al ligar después, la tasa queda nula
// (el XML ya no está en el teléfono) y la DIOT la recupera del gasto
// ligado o la deriva del cociente IVA/subtotal. Sin la columna, la
// lectura reintenta sin ella y taxRate llega nulo.
export type InvoiceRow = {
  id: number; householdId: number; uuid: string; issuedDate: string;
  issuerRfc: string; issuerName: string | null; receiverRfc: string; receiverName: string | null;
  cfdiType: string; serie: string | null; folio: string | null;
  subtotal: number; discount: number; total: number; currency: string;
  vatAmount: number; vatWithheld: number; iepsAmount: number;
  taxRate: number | null;
  cfdiUse: string | null; paymentForm: string | null; paymentMethod: string | null;
  conceptsCount: number; firstConcept: string | null;
  movementId: number | null; linkedAt: string | null; createdByProfileId: number | null; createdAt: string | null;
};
const INVOICE_COLUMNS = "id, household_id, uuid, issued_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, cfdi_type, serie, folio, subtotal, discount, total, currency, vat_amount, vat_withheld, ieps_amount, cfdi_use, payment_form, payment_method, concepts_count, first_concept, movement_id, linked_at, created_by_profile_id, created_at";
const INVOICE_COLUMNS_WITH_TAX_RATE = `${INVOICE_COLUMNS}, tax_rate`;
// postgres.js devuelve el bigint (int8) como TEXTO: id, household_id,
// movement_id y created_by_profile_id pueden llegar como "1" (mismo
// defecto que revocar passkeys, dfd8786); toInvoiceRow los convierte
// a número para que las comparaciones === y los Map/Set no fallen.
type InvoiceDbRow = {
  id: number | string; household_id: number | string; uuid: string; issued_date: string | Date;
  issuer_rfc: string; issuer_name: string | null; receiver_rfc: string; receiver_name: string | null;
  cfdi_type: string; serie: string | null; folio: string | null;
  subtotal: number; discount: number; total: number; currency: string;
  vat_amount: number; vat_withheld: number; ieps_amount: number;
  tax_rate?: number | string | null;
  cfdi_use: string | null; payment_form: string | null; payment_method: string | null;
  concepts_count: number; first_concept: string | null;
  movement_id: number | string | null; linked_at: string | Date | null; created_by_profile_id: number | string | null; created_at: string | Date | null;
};
function toInvoiceRow(r: InvoiceDbRow): InvoiceRow {
  const dstr = (v: string | Date | null): string | null => (v == null ? null : (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)));
  return {
    id: Number(r.id), householdId: Number(r.household_id), uuid: r.uuid, issuedDate: dstr(r.issued_date) ?? "",
    issuerRfc: r.issuer_rfc, issuerName: r.issuer_name, receiverRfc: r.receiver_rfc, receiverName: r.receiver_name,
    cfdiType: r.cfdi_type, serie: r.serie, folio: r.folio,
    subtotal: r.subtotal, discount: r.discount, total: r.total, currency: r.currency,
    vatAmount: r.vat_amount, vatWithheld: r.vat_withheld, iepsAmount: r.ieps_amount,
    taxRate: r.tax_rate == null ? null : Number(r.tax_rate),
    cfdiUse: r.cfdi_use, paymentForm: r.payment_form, paymentMethod: r.payment_method,
    conceptsCount: r.concepts_count, firstConcept: r.first_concept,
    movementId: r.movement_id == null ? null : Number(r.movement_id), linkedAt: r.linked_at == null ? null : (r.linked_at instanceof Date ? r.linked_at.toISOString() : String(r.linked_at)),
    createdByProfileId: r.created_by_profile_id == null ? null : Number(r.created_by_profile_id),
    createdAt: r.created_at == null ? null : (r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at)),
  };
}
async function invoicesTableExists(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    await db.execute(sql`SELECT id FROM invoices WHERE household_id = ${householdId} LIMIT 1`);
    return true;
  } catch { return false; }
}
// ¿Existe la columna de la tasa por factura? Una sola sonda: si la
// consulta falla, el SQL add-invoices-tax-rate.sql aún no se corrió y
// la DIOT deriva las tasas (la lectura reintenta sin la columna).
async function invoicesTaxRateColumnExists(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    await db.execute(sql`SELECT tax_rate FROM invoices WHERE household_id = ${householdId} LIMIT 1`);
    return true;
  } catch { return false; }
}
async function readInvoices(db: Ctx["db"], householdId: number): Promise<InvoiceRow[]> {
  try {
    const res = (await db.execute(sql`SELECT ${sql.raw(INVOICE_COLUMNS_WITH_TAX_RATE)} FROM invoices WHERE household_id = ${householdId} ORDER BY issued_date DESC, id DESC`)) as unknown as { rows?: InvoiceDbRow[] } | InvoiceDbRow[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    return rows.map(toInvoiceRow);
  } catch {
    // Sin la columna tax_rate (el SQL aún no se corrió): reintento con
    // la lista vieja; taxRate llega nulo y la DIOT deriva las tasas.
    try {
      const res = (await db.execute(sql`SELECT ${sql.raw(INVOICE_COLUMNS)} FROM invoices WHERE household_id = ${householdId} ORDER BY issued_date DESC, id DESC`)) as unknown as { rows?: InvoiceDbRow[] } | InvoiceDbRow[];
      const rows = Array.isArray(res) ? res : (res.rows ?? []);
      return rows.map(toInvoiceRow);
    } catch { return []; }
  }
}
// Campos extraídos de un CFDI que el cliente envía: exactamente los del
// §3 de la especificación, nada más. .strict() rechaza cualquier clave
// extra (el XML crudo, los sellos): la acción no acepta cargas que los
// incluyan.
const invoiceInputSchema = z.object({
  uuid: z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/),
  issuedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  issuerRfc: z.string().min(12).max(13),
  issuerName: z.string().max(250).nullable(),
  receiverRfc: z.string().min(12).max(13),
  receiverName: z.string().max(250).nullable(),
  cfdiType: z.literal("I"),
  serie: z.string().max(25).nullable(),
  folio: z.string().max(20).nullable(),
  subtotal: z.number().nonnegative().max(100_000_000),
  discount: z.number().nonnegative().max(100_000_000),
  total: z.number().positive().max(100_000_000),
  currency: z.literal("MXN"),
  vatAmount: z.number().nonnegative().max(100_000_000),
  vatWithheld: z.number().nonnegative().max(100_000_000),
  iepsAmount: z.number().nonnegative().max(100_000_000),
  taxRate: z.union([z.literal(16), z.literal(8), z.literal(0), z.null()]),
  cfdiUse: z.string().max(10).nullable(),
  paymentForm: z.string().max(10).nullable(),
  paymentMethod: z.string().max(10).nullable(),
  conceptsCount: z.number().int().min(0).max(10000),
  firstConcept: z.string().max(500).nullable(),
  movementId: z.number().int().positive().nullable(),
}).strict();
type InvoiceInput = z.infer<typeof invoiceInputSchema>;
// Valida que un gasto pueda ligarse a una factura: mismo hogar, tipo
// expense, sin reversión ni reversado, sin ser parte de un gasto dividido
// y sin otra factura ligada (uno a uno en v1). La visibilidad se comprueba
// aparte con requireMovementVisibleRow.
async function validateInvoiceLink(db: Ctx["db"], householdId: number, movementId: number): Promise<typeof schema.movements.$inferSelect> {
  const rows = await db.select().from(schema.movements).where(eq(schema.movements.id, movementId)).limit(1);
  const m = rows[0];
  if (!m || m.householdId !== householdId) throw new Error("El gasto indicado no pertenece a este hogar.");
  if (m.type !== "expense") throw new Error("Solo se pueden ligar gastos.");
  if (m.reversalOfId != null) throw new Error("Una reversión no se puede ligar a una factura.");
  const reversed = await db.select({ id: schema.movements.id }).from(schema.movements).where(eq(schema.movements.reversalOfId, movementId)).limit(1);
  if (reversed.length > 0) throw new Error("Ese gasto ya fue reversado.");
  const gid = await readMovementSplitGroupId(db, movementId);
  if (gid) throw new Error("Una parte de un gasto dividido no se puede ligar a una factura.");
  const linked = await readInvoices(db, householdId);
  if (linked.some((inv) => inv.movementId === movementId)) throw new Error("Ese gasto ya tiene una factura ligada.");
  return m;
}
function checkInvoiceAmountMatch(movement: { amount: number }, total: number): void {
  if (Math.abs(movement.amount - total) > 0.01) throw new Error("El importe del gasto no coincide con el total de la factura.");
}
// Al ligar, la factura manda: el IVA del gasto pasa a ser el IVA de la
// factura (nunca se suma). La tasa se guarda solo si se conoce (al
// guardar con el XML); al ligar después queda nula.
async function applyInvoiceTaxToMovement(db: Ctx["db"], movementId: number, vatAmount: number, taxRate: number | null): Promise<boolean> {
  const rows = await db.select({ amount: schema.movements.amount }).from(schema.movements).where(eq(schema.movements.id, movementId)).limit(1);
  const amount = rows[0]?.amount;
  if (amount == null) throw new Error("El gasto indicado no existe.");
  if (!(vatAmount >= 0 && vatAmount < amount)) throw new Error("El IVA de la factura debe ser menor que el importe del gasto.");
  return await writeMovementTax(db, movementId, { taxRate, taxAmount: round2(vatAmount) });
}
function invoicesMissingError(): Error {
  return new Error("Las facturas no están disponibles: falta aplicar la migración add-invoices.sql.");
}
// ---- DIOT (pista #8 del paquete contable, 2026-12-06) ----
// Archivo nuevo diot-YYYY-MM.txt: un renglón por proveedor y tipo de
// operación, 54 campos separados por |, sin encabezados, CRLF, layout
// del Instructivo SAT enero 2025. Base: lo pagado, no lo facturado
// (PUE entra en el mes de la factura; PPD queda fuera y se lista).
// Solo se descarga lo resuelto. La app no envía nada al SAT.
// Ajustes por proveedor en diot_providers (supabase/
// add-diot-providers.sql); sin la tabla, operación 85 por defecto.
// Sin candado premium (contrato §2: pistas sin candado #7, #8, #10).
export type DiotProviderSetting = { operationType: string; thirdPartyType: string; borderRegion: string | null };
export type DiotRowReason = "operacion_por_elegir" | "region_por_elegir" | "tasa_por_confirmar" | "proveedor_extranjero" | "iva_supera_tope";
export type DiotRow = {
  issuerRfc: string; issuerName: string; operationType: string; thirdPartyType: string; borderRegion: string | null;
  invoiceCount: number;
  value16: number; vat16: number; valueBorderN: number; vatBorderN: number; valueBorderS: number; vatBorderS: number;
  value0: number; valueExempt: number; withheld: number; manifest: string;
  status: "ok" | "revisar"; reasons: DiotRowReason[];
  // Adiciones de la pista (la vista las necesita): base sin tasa
  // resuelta que el usuario puede elegir como 0% o exento en la vista
  // (§4.4), base 8% sin región elegida, y facturas tomadas como
  // pagadas por no traer método de pago (§4.3).
  unresolvedCount: number; unresolvedBase: number; unresolvedVat: number;
  unplaced8Count: number; unplaced8Base: number;
  assumedPaidCount: number;
};
export type DiotBlock = {
  providersAvailable: boolean; taxRateAvailable: boolean;
  rows: DiotRow[];
  totals: { providers: number; invoices: number; transferred: number; withheld: number; creditable: number; readyRows: number; reviewRows: number; pendingPpdCount: number; pendingPpdAmount: number };
  pendingPpd: { issuerName: string; issuerRfc: string; total: number; issuedDate: string }[];
};
// Tipos de operación por tipo de tercero (instructivo SAT §3.4): para
// 04 valen 02, 03, 06, 08 y 85; para 15 solo 87.
const DIOT_OPERATIONS_04 = ["02", "03", "06", "08", "85"];
const DIOT_OPERATIONS_15 = ["87"];
const DIOT_FOREIGN_GENERIC_RFC = "XEXX010101000";
// Redondeo a pesos enteros (CFF art. 20, por confirmar con el
// contador): de .01 a .50 baja a la unidad inmediata anterior; de .51
// a .99 sube a la inmediata superior. Una sola vez por proveedor y por
// campo, sobre el total del mes; nunca factura por factura. Los
// importes aquí nunca son negativos.
const roundDiotPesos = (n: number): number => {
  const cents = Math.round(n * 100);
  const pesos = Math.floor(cents / 100);
  return cents % 100 > 50 ? pesos + 1 : pesos;
};
// El IVA acreditable de un bloque solo se escribe cuando el valor de
// los actos es mayor que cero y no puede exceder el 16% del valor del
// acto (redondeado): guarda defensiva del validador del SAT (§4.1).
function diotBlockCapOk(valueRounded: number, vatRounded: number): boolean {
  if (vatRounded === 0) return true;
  if (valueRounded <= 0) return false;
  return vatRounded <= roundDiotPesos(valueRounded * 0.16);
}
// ¿Existe la tabla de ajustes DIOT por proveedor? Una sola sonda: sin
// ella, operación 85 y tercero 04 por defecto y la vista avisa.
async function diotProvidersTableExists(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    await db.execute(sql`SELECT household_id FROM diot_providers WHERE household_id = ${householdId} LIMIT 1`);
    return true;
  } catch { return false; }
}
// Ajustes DIOT del hogar, por RFC en mayúsculas (el RFC no distingue
// mayúsculas de minúsculas y el XML no siempre lo trae en mayúsculas).
async function readDiotProviders(db: Ctx["db"], householdId: number): Promise<Map<string, DiotProviderSetting>> {
  const out = new Map<string, DiotProviderSetting>();
  try {
    const res = (await db.execute(sql`SELECT issuer_rfc, operation_type, third_party_type, border_region FROM diot_providers WHERE household_id = ${householdId}`)) as unknown as { rows?: { issuer_rfc: string; operation_type: string; third_party_type: string; border_region: string | null }[] } | { issuer_rfc: string; operation_type: string; third_party_type: string; border_region: string | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const r of rows) out.set(String(r.issuer_rfc).toUpperCase(), { operationType: r.operation_type, thirdPartyType: r.third_party_type, borderRegion: r.border_region });
  } catch { /* tabla aún no creada: ajustes por defecto */ }
  return out;
}
function diotProvidersMissingError(): Error {
  return new Error("Los ajustes de DIOT no están disponibles: falta aplicar la migración add-diot-providers.sql.");
}
// Tasa de una factura para la DIOT (§4.4), en orden: la columna nueva
// (el XML la trae de TasaOCuota); la del gasto ligado (al ligar al
// subir se escribe en movements.tax_rate); la derivación por cociente
// IVA/base con tolerancia de $0.05. Con IVA 0 no se distingue 0% de
// exento: queda «por confirmar» y no entra en el archivo hasta que se
// elija en la vista. La columna nueva con NULL e IVA 0 es exento: el
// XML no trajo traslados de IVA (cfdi.ts devuelve null solo entonces,
// o con tasas mezcladas; con IVA mayor que cero y sin tasa conocida se
// sigue por el gasto ligado y la derivación).
type DiotRateKind = "16" | "8" | "0" | "exento" | "revisar";
function resolveDiotRate(inv: InvoiceRow, movementTaxRate: number | null, taxRateAvailable: boolean): DiotRateKind {
  const base = round2(inv.subtotal - inv.discount);
  if (inv.taxRate === 16) return "16";
  if (inv.taxRate === 8) return "8";
  if (inv.taxRate === 0) return "0";
  // La tasa del gasto ligado va antes que «exento»: una factura vieja
  // ligada al subir trae su tasa en el gasto (applyInvoiceTaxToMovement
  // la escribió), y esa tasa manda sobre la suposición de exento.
  if (movementTaxRate === 16) return "16";
  if (movementTaxRate === 8) return "8";
  if (movementTaxRate === 0) return "0";
  if (taxRateAvailable && inv.taxRate == null && inv.vatAmount === 0) return "exento";
  if (base > 0) {
    if (Math.abs(inv.vatAmount - base * 0.16) <= 0.05) return "16";
    if (Math.abs(inv.vatAmount - base * 0.08) <= 0.05) return "8";
  }
  return "revisar";
}
// ---- Validación SAT por metadata (supabase/add-invoices-sat-status.sql
// y supabase/add-sat-validations.sql, pista #5 del paquete contable,
// 2026-12-06) ----
// La metadata del SAT la baja usted del portal («Consulta, cancela y
// recupera tus facturas») y la sube a la app: sin API del SAT, sin e.firma
// en la app, sin consulta en vivo. El archivo se lee en el teléfono y solo
// viajan los campos extraídos. El servidor cruza por UUID + total en 5
// estados (coincide / cancelada / no coincide / sin metadata / solo en
// SAT) y guarda la corrida en `pendiente`: subir no cambia ninguna cifra;
// solo «Confirmar y aplicar» (administrador) excluye las canceladas del
// acreditable. El análisis es un informe con plantillas fijas a partir del
// cruce (la app no tiene ningún servicio de IA y la regla es no generar
// costos): el cruce lo hacen reglas, determinista y reproducible.
// Candado premium (contrato compartido, §2; reconciliación R1 del
// consolidado): premium = hogar en modo `familiar` Y `is_premium IS TRUE`
// Y (`premium_until IS NULL` O `premium_until > now()`). Las columnas
// `is_premium` / `premium_until` las define el SQL unificado
// add-households-tax-regime.sql (pista ISR); aquí se leen por SQL directo
// con try/catch, como si existieran: sin ellas, no hay premium y nada se
// rompe. La activación es manual por Heriberto hasta que exista IAP: no
// hay ningún flujo de pago en la app.
export type SatStatus = "vigente" | "cancelada" | "sin_metadata" | "no_coincide" | "cancelada_confirmada";
type SatInvoiceMark = { status: SatStatus | null; cancelledAt: string | null; total: number | null };
async function readInvoiceSatMarks(db: Ctx["db"], householdId: number): Promise<Map<number, SatInvoiceMark>> {
  const out = new Map<number, SatInvoiceMark>();
  try {
    const res = (await db.execute(sql`SELECT id, sat_status, sat_cancelled_at, sat_total FROM invoices WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number | string; sat_status: string | null; sat_cancelled_at: string | Date | null; sat_total: number | null }[] } | { id: number | string; sat_status: string | null; sat_cancelled_at: string | Date | null; sat_total: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const r of rows) {
      const cancelledAt = r.sat_cancelled_at == null ? null : (r.sat_cancelled_at instanceof Date ? r.sat_cancelled_at.toISOString().slice(0, 10) : String(r.sat_cancelled_at).slice(0, 10));
      out.set(Number(r.id), { status: (r.sat_status as SatStatus | null) ?? null, cancelledAt, total: r.sat_total ?? null });
    }
  } catch { /* columnas aún no creadas */ }
  return out;
}
// ¿Existen las columnas de estado SAT en invoices? Una sola sonda: si la
// consulta falla, el SQL aún no se corrió y la validación muestra
// «Validación no disponible» en vez de romperse.
async function satColumnsExist(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    await db.execute(sql`SELECT sat_status FROM invoices WHERE household_id = ${householdId} LIMIT 1`);
    return true;
  } catch { return false; }
}
// ¿Existe la tabla de corridas de validación? Misma sonda tolerante.
async function satValidationsExist(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    await db.execute(sql`SELECT id FROM sat_validations WHERE household_id = ${householdId} LIMIT 1`);
    return true;
  } catch { return false; }
}
function satValidationsMissingError(): Error {
  return new Error("Validación no disponible: falta aplicar la migración en la base de datos (add-invoices-sat-status.sql y add-sat-validations.sql).");
}
// Premium del hogar (reconciliación R1): modo familiar, is_premium en
// TRUE y premium_until en NULL (sin vencimiento, activación manual del
// piloto) o en el futuro (prueba gratuita de 30 días: activación + 30
// días). Sin las columnas (el SQL unificado aún no se corrió), no hay
// premium: nunca rompe, solo cierra la puerta.
async function readHouseholdPremium(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    const res = (await db.execute(sql`SELECT mode, is_premium, premium_until FROM households WHERE id = ${householdId} LIMIT 1`)) as unknown as { rows?: { mode: string; is_premium: boolean | null; premium_until: string | Date | null }[] } | { mode: string; is_premium: boolean | null; premium_until: string | Date | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    const row = rows[0];
    if (!row) return false;
    if (row.mode !== "familiar") return false;
    if (row.is_premium !== true) return false;
    if (row.premium_until == null) return true;
    const until = row.premium_until instanceof Date ? row.premium_until : new Date(row.premium_until);
    return Number.isFinite(until.getTime()) && until.getTime() > Date.now();
  } catch { return false; }
}
async function requirePremiumHousehold(db: Ctx["db"], householdId: number): Promise<void> {
  if (!(await readHouseholdPremium(db, householdId))) throw new Error("La validación SAT es parte del plan Familiar.");
}
function requireSatAdmin(ctx: Ctx): void {
  if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede validar las facturas contra el SAT.");
}
async function myProfileIdOf(db: Ctx["db"], householdId: number, userId: string): Promise<number | null> {
  const profs = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(and(eq(schema.profiles.householdId, householdId), eq(schema.profiles.userId, userId)));
  return profs[0]?.id ?? null;
}
// Fila de metadata ya parseada en el teléfono: exactamente los campos
// extraídos, nada más. .strict() rechaza cualquier clave extra (el archivo
// crudo nunca sale del teléfono). El estado y el efecto se validan por
// fila en el handler (una fila con estado no válido se rechaza con su
// motivo sin abortar la corrida), así que aquí van como texto libre.
const satMetadataRowSchema = z.object({
  uuid: z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/),
  issuerRfc: z.string().min(12).max(13),
  issuerName: z.string().max(250).nullable(),
  total: z.number().positive().max(100_000_000),
  issuedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.string().min(1).max(20),
  cancelledAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  efecto: z.string().max(10).nullable(),
}).strict();
type SatMetadataRowInput = z.infer<typeof satMetadataRowSchema>;
// El análisis generado (plantillas fijas, §7.2 de la especificación): se
// guarda en sat_validations.analysis_json tal como se mostró, para que el
// exportar lo reproduzca exacto. Los importes son los del cruce; los
// textos son fijos y solo cambian las cifras, los nombres y las fechas.
const satValidationAnalysisSchema = z.object({
  summary: z.string(),
  counts: z.object({ rows: z.number(), matched: z.number(), vigente: z.number(), cancelada: z.number(), noCoincide: z.number(), sinMetadata: z.number(), soloSat: z.number() }),
  vigentes: z.array(z.object({ invoiceId: z.number(), issuerName: z.string(), total: z.number(), vat: z.number() })),
  canceladas: z.array(z.object({ invoiceId: z.number(), issuerName: z.string(), total: z.number(), vat: z.number(), cancelledAt: z.string().nullable(), alreadyExcluded: z.boolean() })),
  noCoinciden: z.array(z.object({ invoiceId: z.number(), issuerName: z.string(), appTotal: z.number(), satTotal: z.number(), vat: z.number() })),
  sinMetadata: z.array(z.object({ invoiceId: z.number(), issuerName: z.string(), total: z.number(), vat: z.number(), previouslyExcluded: z.boolean() })),
  soloSat: z.array(z.object({ uuid: z.string(), issuerName: z.string(), issuerRfc: z.string(), total: z.number(), issuedDate: z.string(), status: z.string(), efecto: z.string().nullable() })),
  efecto: z.object({ creditableBefore: z.number(), creditableAfter: z.number(), taxPayableBefore: z.number(), taxPayableAfter: z.number(), delta: z.number() }),
  checklist: z.array(z.string()),
});
type SatValidationAnalysis = z.infer<typeof satValidationAnalysisSchema>;
const satValidationCountsSchema = z.object({ rows: z.number(), matched: z.number(), vigente: z.number(), cancelada: z.number(), noCoincide: z.number(), sinMetadata: z.number(), soloSat: z.number() });
// Una corrida de validación tal como la ve el cliente: la última del mes
// (o la que devuelve validate/confirm). Sin premium o sin el SQL, el
// análisis responde satValidation: null.
const satValidationSchema = z.object({
  validationId: z.number(),
  status: z.enum(["pendiente", "confirmado"]),
  fileName: z.string(),
  uploadedAt: z.string(),
  confirmedAt: z.string().nullable(),
  counts: satValidationCountsSchema,
  creditableBefore: z.number(),
  creditableAfter: z.number(),
  taxPayableBefore: z.number(),
  taxPayableAfter: z.number(),
  excludedVat: z.number(),
  analysis: satValidationAnalysisSchema,
});
type SatValidationView = z.infer<typeof satValidationSchema>;
type SatValidationDbRow = {
  id: number | string; household_id: number | string; month: string; file_name: string;
  uploaded_at: string | Date; uploaded_by_profile_id: number | string | null; status: string;
  confirmed_at: string | Date | null; confirmed_by_profile_id: number | string | null;
  rows_count: number; matched_count: number; vigente_count: number; cancelada_count: number;
  no_coincide_count: number; sin_metadata_count: number; solo_sat_count: number;
  analysis_json: SatValidationAnalysis | string | null;
};
function satValidationFromRow(r: SatValidationDbRow): SatValidationView | null {
  const analysis = typeof r.analysis_json === "string" ? (JSON.parse(r.analysis_json) as SatValidationAnalysis) : r.analysis_json;
  if (analysis == null) return null;
  const dstr = (v: string | Date | null): string | null => (v == null ? null : (v instanceof Date ? v.toISOString() : String(v)));
  return {
    validationId: Number(r.id),
    status: r.status === "confirmado" ? "confirmado" : "pendiente",
    fileName: r.file_name,
    uploadedAt: dstr(r.uploaded_at) ?? "",
    confirmedAt: dstr(r.confirmed_at),
    counts: {
      rows: r.rows_count, matched: r.matched_count, vigente: r.vigente_count, cancelada: r.cancelada_count,
      noCoincide: r.no_coincide_count, sinMetadata: r.sin_metadata_count, soloSat: r.solo_sat_count,
    },
    creditableBefore: analysis.efecto.creditableBefore,
    creditableAfter: analysis.efecto.creditableAfter,
    taxPayableBefore: analysis.efecto.taxPayableBefore,
    taxPayableAfter: analysis.efecto.taxPayableAfter,
    excludedVat: round2(analysis.efecto.creditableBefore - analysis.efecto.creditableAfter),
    analysis,
  };
}
async function readLatestSatValidation(db: Ctx["db"], householdId: number, month: string): Promise<SatValidationView | null> {
  try {
    const res = (await db.execute(sql`SELECT * FROM sat_validations WHERE household_id = ${householdId} AND month = ${month} ORDER BY id DESC LIMIT 1`)) as unknown as { rows?: SatValidationDbRow[] } | SatValidationDbRow[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    const row = rows[0];
    if (!row) return null;
    return satValidationFromRow(row);
  } catch { return null; }
}
async function readSatValidationById(db: Ctx["db"], householdId: number, validationId: number): Promise<SatValidationDbRow | null> {
  const res = (await db.execute(sql`SELECT * FROM sat_validations WHERE household_id = ${householdId} AND id = ${validationId} LIMIT 1`)) as unknown as { rows?: SatValidationDbRow[] } | SatValidationDbRow[];
  const rows = Array.isArray(res) ? res : (res.rows ?? []);
  return rows[0] ?? null;
}
type SatMetadataDbRow = {
  id: number | string; validation_id: number | string; household_id: number | string; uuid: string;
  issuer_rfc: string; issuer_name: string | null; total: number; issued_date: string | Date;
  status: string; cancelled_at: string | Date | null; efecto: string | null;
  matched_invoice_id: number | string | null;
};
async function readSatMetadataRows(db: Ctx["db"], validationId: number): Promise<SatMetadataDbRow[]> {
  const res = (await db.execute(sql`SELECT * FROM sat_metadata_rows WHERE validation_id = ${validationId} ORDER BY id`)) as unknown as { rows?: SatMetadataDbRow[] } | SatMetadataDbRow[];
  return Array.isArray(res) ? res : (res.rows ?? []);
}
// Dinero para el resumen generado en el servidor ($1,453.38): mismo
// formato determinista que fmtMoney del cliente, sin depender de Intl.
function fmtMoneySat(n: number): string {
  const parts = Math.abs(Math.round(n * 100) / 100).toFixed(2).split(".");
  return `$${(parts[0] ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${parts[1] ?? "00"}`;
}
// Filas de una consulta SQL directa: postgres.js devuelve { rows } y
// pg-mem un arreglo; el mismo patrón que el resto del archivo.
function rowsOfSql<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  const rows = (res as { rows?: T[] } | null)?.rows;
  return rows ?? [];
}
// Filas de las consultas agrupadas de getFinancialAnalysis: los importes
// llegan como número (double precision) y los conteos como número.
type AnalysisMonthRow = { income: number; expense: number; expense_count: number; tax: number; with_tax_count: number; with_tax_amount: number; without_tax_count: number; without_tax_amount: number; tax_collected: number; collected_with_tax_count: number; collected_with_tax_amount: number; collected_without_tax_count: number; collected_without_tax_amount: number; total_income_count: number; deductible_amount: number; deductible_count: number; marked_expense_count: number; unmarked_expense_amount: number };
type AnalysisCategoryRow = { category_id: number | null; expense: number; tax: number };
type AnalysisTaxRateRow = { tax_rate: number | null; amount: number; tax: number; count: number };
type AnalysisSeriesRow = { month: string; income: number; expense: number; tax: number };
export type AccountFx = { currency: string | null; initialBalanceOriginal: number | null };
async function readAccountFx(db: Ctx["db"], householdId: number): Promise<Map<number, AccountFx>> {
  const out = new Map<number, AccountFx>();
  try {
    const res = (await db.execute(sql`SELECT id, currency, initial_balance_original FROM accounts WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; currency: string | null; initial_balance_original: number | null }[] } | { id: number; currency: string | null; initial_balance_original: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const r of rows) out.set(r.id, { currency: r.currency, initialBalanceOriginal: r.initial_balance_original });
  } catch { /* columnas aún no creadas */ }
  return out;
}
async function writeAccountFx(db: Ctx["db"], accountId: number, currency: string, initialBalanceOriginal: number | null): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE accounts SET currency = ${currency}, initial_balance_original = ${initialBalanceOriginal} WHERE id = ${accountId}`);
    return true;
  } catch { return false; }
}
async function readFundMovementFx(db: Ctx["db"], householdId: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const res = (await db.execute(sql`SELECT id, original_amount FROM fund_movements WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; original_amount: number | null }[] } | { id: number; original_amount: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const r of rows) if (r.original_amount != null) out.set(r.id, r.original_amount);
  } catch { /* columna aún no creada */ }
  return out;
}
async function writeFundMovementFx(db: Ctx["db"], fundMovementId: number, originalAmount: number | null): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE fund_movements SET original_amount = ${originalAmount} WHERE id = ${fundMovementId}`);
    return true;
  } catch { return false; }
}
// Moneda de una cuenta: la guardada; sin valor o sin columna, la del hogar.
async function accountCurrencyOf(db: Ctx["db"], householdId: number, accountId: number | null, householdCurrency: string): Promise<string> {
  if (accountId == null) return householdCurrency;
  const fx = await readAccountFx(db, householdId);
  return fx.get(accountId)?.currency ?? householdCurrency;
}
async function householdCurrencyOf(db: Ctx["db"], householdId: number): Promise<string> {
  const rows = await db.select({ currency: schema.households.currency }).from(schema.households).where(eq(schema.households.id, householdId)).limit(1);
  return rows[0]?.currency ?? "MXN";
}
// Resuelve la conversión de UN movimiento (no dividido). Devuelve el
// equivalente a guardar en movements.amount y los campos de conversión.
// Reglas: (a) misma moneda que el hogar -> sin conversión, amount tal cual;
// (b) al EDITAR sin cambiar importe ni moneda se conserva la conversión
// CONGELADA (no se reconvierte con la tasa de hoy); (c) un cliente sin
// selector que trae el equivalente guardado (amount igual al guardado y
// sin currency) también conserva lo congelado; (d) traspaso entre monedas
// distintas: toAmount explícito gana; si no viene, se calcula con la misma
// tasa; al editar sin cambiar destino se conserva el transfer_to_amount.
async function resolveMovementConversion(db: Ctx["db"], input: { householdId: number; householdCurrency: string; movementCurrency: string; amount: number; type: string; toAccountId: number | null; toAmount?: number | null; destCurrency: string | null; currencyProvided: boolean; existingId?: number }): Promise<{ equivalent: number; fx: MovementFx | null }> {
  const { householdId, householdCurrency, movementCurrency, amount, type, toAccountId, toAmount, destCurrency, currencyProvided, existingId } = input;
  let existingFx: MovementFx | null = null;
  let existingAmount: number | null = null;
  let existingToAccountId: number | null = null;
  if (existingId != null) {
    const row = (await db.select().from(schema.movements).where(eq(schema.movements.id, existingId)).limit(1))[0];
    if (row) { existingAmount = row.amount; existingToAccountId = row.toAccountId ?? null; }
    existingFx = (await readMovementFx(db, householdId)).get(existingId) ?? null;
  }
  const frozenUnchanged = existingFx != null && existingFx.originalAmount === amount && existingFx.originalCurrency === movementCurrency;
  if (!currencyProvided && existingFx != null && existingAmount != null && amount === existingAmount) {
    return { equivalent: existingAmount, fx: existingFx };
  }
  let equivalent = amount;
  let fx: MovementFx | null = null;
  if (frozenUnchanged && existingAmount != null && existingFx != null) {
    equivalent = existingAmount;
    fx = { ...existingFx };
  } else if (movementCurrency !== householdCurrency) {
    const rate = await getRate(db, movementCurrency, householdCurrency);
    equivalent = toHousehold(amount, rate.rate);
    fx = { originalAmount: amount, originalCurrency: movementCurrency, exchangeRate: rate.rate, exchangeRateDate: rate.rateDate, transferToAmount: null };
  }
  if (type === "transfer" && toAccountId != null && destCurrency != null && destCurrency !== movementCurrency) {
    if (!fx) fx = { originalAmount: amount, originalCurrency: movementCurrency, exchangeRate: 1, exchangeRateDate: new Date().toISOString().slice(0, 10), transferToAmount: null };
    const transferUnchanged = frozenUnchanged && existingToAccountId === toAccountId;
    if (toAmount != null) fx.transferToAmount = round2(toAmount);
    else if (transferUnchanged && existingFx?.transferToAmount != null) fx.transferToAmount = existingFx.transferToAmount;
    else fx.transferToAmount = toHousehold(amount, (await getRate(db, movementCurrency, destCurrency)).rate);
  }
  return { equivalent, fx };
}
// Conversión congelada de un grupo dividido: si al editar el grupo el
// total escrito y la moneda coinciden con lo guardado, se conserva la
// tasa del grupo (no se reconvierte con la tasa de hoy).
async function resolveSplitGroupConversion(db: Ctx["db"], householdId: number, householdCurrency: string, movementCurrency: string, totalAmount: number, existingId?: number): Promise<{ rate: number; rateDate: string } | null> {
  if (movementCurrency === householdCurrency || existingId == null) return null;
  const gid = await readMovementSplitGroupId(db, existingId);
  if (!gid) return null;
  const partIds = await readSplitGroupPartIds(db, gid, householdId);
  if (partIds.length === 0) return null;
  const fxMap = await readMovementFx(db, householdId);
  const partsFx = partIds.map((id) => fxMap.get(id)).filter((f): f is MovementFx => f != null);
  if (partsFx.length !== partIds.length) return null;
  if (!partsFx.every((f) => f.originalCurrency === movementCurrency)) return null;
  const totalOriginal = partsFx.reduce((sum, f) => sum + (f.originalAmount ?? 0), 0);
  if (Math.round(totalOriginal * 100) !== Math.round(totalAmount * 100)) return null;
  const rate = partsFx[0]?.exchangeRate;
  const rateDate = partsFx[0]?.exchangeRateDate;
  if (rate == null || rateDate == null) return null;
  return { rate, rateDate };
}
// Convierte un importe escrito en la moneda de una cuenta a la moneda del
// hogar (alcance B). El importe se escribe en la moneda de la cuenta: un
// aporte a un fondo o una regla recurrente se teclea como lo que sale de
// la cuenta. Devuelve el equivalente, el original y la tasa usada.
async function convertAccountAmount(db: Ctx["db"], householdId: number, accountId: number, typedAmount: number): Promise<{ equivalent: number; originalAmount: number; accountCurrency: string; householdCurrency: string; rate: number | null; rateDate: string | null }> {
  const householdCurrency = await householdCurrencyOf(db, householdId);
  const accountCurrency = await accountCurrencyOf(db, householdId, accountId, householdCurrency);
  if (accountCurrency === householdCurrency) return { equivalent: typedAmount, originalAmount: typedAmount, accountCurrency, householdCurrency, rate: null, rateDate: null };
  const r = await getRate(db, accountCurrency, householdCurrency);
  return { equivalent: toHousehold(typedAmount, r.rate), originalAmount: typedAmount, accountCurrency, householdCurrency, rate: r.rate, rateDate: r.rateDate };
}
// Importe en moneda de la cuenta que equivale a un importe en moneda del
// hogar (saldo inicial de una meta/fondo: la meta va en moneda del hogar,
// la cuenta aporta en la suya). Devuelve null si no hay conversión.
async function convertHouseholdAmountToAccount(db: Ctx["db"], householdId: number, accountId: number, householdAmount: number): Promise<number | null> {
  const householdCurrency = await householdCurrencyOf(db, householdId);
  const accountCurrency = await accountCurrencyOf(db, householdId, accountId, householdCurrency);
  if (accountCurrency === householdCurrency) return null;
  const r = await getRate(db, accountCurrency, householdCurrency);
  return round2(householdAmount / r.rate);
}
// Guarda un gasto dividido (crear o editar un grupo completo). La
// inserción es una sola sentencia con todas las partes: si una parte
// falla, no se inserta ninguna. La edición borra las partes viejas e
// inserta las nuevas con el mismo identificador de grupo.
async function saveSplitMovement(ctx: Ctx, args: { householdId: number; id?: number; type: string; amount: number; concept: string; accountId?: number | null; date: string; visibility: "private" | "shared"; profileId?: number | null; splits: { categoryId: number; amount: number; budgetId?: number | null }[] }, receiptBlobKey: string | null, conv?: { movementCurrency: string; householdCurrency: string; fx: MovementFx | null }): Promise<{ ok: true; id?: number; savedBudgetAssignment: boolean; splitGroupId: string; ids: number[]; savedConversion: boolean }> {
  const db = ctx.db;
  const splits = args.splits;
  if (args.type !== "expense") throw new Error("Solo un gasto se puede dividir entre categorías.");
  // La suma en centavos debe ser exacta (sin errores de coma flotante).
  const totalCents = Math.round(args.amount * 100);
  const sumCents = splits.reduce((acc, part) => acc + Math.round(part.amount * 100), 0);
  if (sumCents !== totalCents) throw new Error("Las partes deben sumar exactamente el total del gasto.");
  const month = args.date.slice(0, 7);
  const seenCats = new Set<number>();
  for (const part of splits) {
    if (seenCats.has(part.categoryId)) throw new Error("No repita la misma categoría en la división.");
    seenCats.add(part.categoryId);
    const cat = (await db.select().from(schema.categories).where(eq(schema.categories.id, part.categoryId)).limit(1))[0];
    if (!cat || cat.householdId !== args.householdId) throw new Error("La categoría indicada no pertenece a este hogar.");
    if (cat.isActive === 0) throw new Error("La categoría de este gasto se archivó. Elija otra categoría.");
    if (part.budgetId != null && part.budgetId !== -1) {
      const brow = (await db.select().from(schema.budgets).where(eq(schema.budgets.id, part.budgetId)).limit(1))[0];
      if (!brow || brow.householdId !== args.householdId) throw new Error("El presupuesto indicado no pertenece a este hogar.");
      if (brow.categoryId !== part.categoryId || brow.month !== month) throw new Error("El presupuesto indicado no corresponde a este gasto.");
    }
  }
  let groupId: string;
  if (args.id) {
    // Edición de un grupo: el id es una de sus partes; se reemplaza el
    // grupo completo con el mismo identificador. Si una parte ya fue
    // reversada, el grupo no se puede editar (igual que un movimiento
    // reversado no se puede editar).
    const row = await requireMovementVisible(ctx, db, args.id, args.householdId);
    if (row.reversalOfId != null) throw new Error("Una reversión no puede editarse; forma parte del registro de auditoría.");
    const gid = await readMovementSplitGroupId(db, args.id);
    if (!gid) throw new Error("Este movimiento no es un gasto dividido.");
    const partIds = await readSplitGroupPartIds(db, gid, args.householdId);
    if (partIds.length === 0) throw new Error("El gasto dividido ya no existe.");
    const reversed = await db.select().from(schema.movements).where(inArray(schema.movements.reversalOfId, partIds)).limit(1);
    if (reversed[0]) throw new Error("Una parte de este gasto ya fue reversada; no se puede editar el grupo.");
    await db.delete(schema.movements).where(inArray(schema.movements.id, partIds));
    groupId = gid;
  } else {
    groupId = randomUUID();
  }
  // Conversión por parte (alcance B): la moneda es del movimiento
  // entero, no por parte; cada parte convierte con la misma tasa y su
  // equivalente es lo que se guarda (movements.amount sigue siendo el
  // equivalente en moneda del hogar). Sin conversión, el equivalente es
  // el importe escrito.
  const partEquivalents = splits.map((part) => conv?.fx?.exchangeRate != null ? toHousehold(part.amount, conv.fx.exchangeRate) : Math.round(part.amount * 100) / 100);
  const valueRows = splits.map((part, i) => sql`(${args.householdId}, 'expense', ${partEquivalents[i]!}, ${args.concept}, ${args.accountId ?? null}, ${part.categoryId}, ${args.date}, ${args.visibility}, ${args.profileId ?? null}, ${i === 0 ? (receiptBlobKey ?? null) : null}, ${groupId})`);
  const inserted = (await db.execute(sql`INSERT INTO movements (household_id, type, amount, concept, account_id, category_id, date, visibility, profile_id, receipt_blob_key, split_group_id) VALUES ${sql.join(valueRows, sql`, `)} RETURNING id`)) as unknown as { rows?: { id: number }[] } | { id: number }[];
  const insertedRows = Array.isArray(inserted) ? inserted : (inserted.rows ?? []);
  const ids = insertedRows.map((r) => r.id);
  if (ids.length !== splits.length) throw new Error("No se pudo guardar el gasto dividido.");
  // Asignación a presupuesto por parte (tolerante: sin la columna
  // budget_id, la asignación queda pendiente y el cliente avisa, igual
  // que con un gasto único).
  let savedAssignment = true;
  for (let i = 0; i < splits.length; i++) {
    const b = splits[i]!.budgetId;
    if (b != null) { const okW = await writeMovementBudgetId(db, ids[i]!, b); if (!okW) savedAssignment = false; }
  }
  // Conversión por parte: el original de cada parte es su importe
  // escrito, con la misma tasa del movimiento (tolerante: sin las
  // columnas, el equivalente queda guardado pero el original no, y el
  // cliente avisa, igual que con la asignación a presupuesto).
  let savedConversion = true;
  if (conv?.fx) {
    for (let i = 0; i < splits.length; i++) {
      const okW = await writeMovementFx(db, ids[i]!, { originalAmount: splits[i]!.amount, originalCurrency: conv.fx.originalCurrency, exchangeRate: conv.fx.exchangeRate, exchangeRateDate: conv.fx.exchangeRateDate, transferToAmount: null });
      if (!okW) savedConversion = false;
    }
  }
  await logActivity(ctx, args.householdId, args.id ? "Gasto dividido editado" : "Gasto dividido registrado", `${args.concept} · $${args.amount}`);
  for (let i = 0; i < splits.length; i++) {
    await checkMovementAlerts(ctx, { householdId: args.householdId, movementId: ids[i]!, type: "expense", amount: partEquivalents[i]!, categoryId: splits[i]!.categoryId, visibility: args.visibility, date: args.date });
  }
  ctx.invalidateQueries();
  return { ok: true as const, id: ids[0], savedBudgetAssignment: savedAssignment, splitGroupId: groupId, ids, savedConversion };
}
// Corte de un presupuesto «como nuevo»: si el usuario eligió una fecha
// de inicio, desde el inicio de ese día (00:00 UTC); si no, desde su
// creación (la fecha de CAPTURA, no la fecha del gasto: un gasto fechado
// el mismo día pero capturado antes no se cuenta). Con «sí, incluirlos»
// no hay corte: el mes completo.
type BudgetCalc = { id: number; categoryId: number; month: string; subcategory: string | null; includePrior: boolean; createdAt: number | null; startDate: string | null };
const budgetCutoffOf = (b: BudgetCalc): number | null => b.includePrior ? null : (b.startDate != null ? new Date(`${b.startDate}T00:00:00Z`).getTime() : b.createdAt);
const capturedAtMs = (m: { createdAt: Date | string | number | null }): number | null => m.createdAt == null ? null : (m.createdAt instanceof Date ? m.createdAt.getTime() : new Date(String(m.createdAt)).getTime());
// Gastado de TODOS los presupuestos de un hogar en un solo pase (un
// gasto cuenta como máximo en UN presupuesto, 2026-11-24, decisión de
// Heriberto «Preguntar al meter cada gasto»): el presupuesto de
// subcategoría reclama el gasto si coinciden subcategoría y mes Y (fue
// asignado a él, O (sin asignar Y dentro de su ventana: «sí, incluirlos»
// → todo el mes; «como nuevo» → capturado desde su fecha de inicio));
// el presupuesto general (toda la categoría) cuenta los gastos de la
// categoría NO reclamados por ningún presupuesto de subcategoría y
// dentro de su propia ventana: si el general nació «como nuevo», un
// gasto capturado antes de su corte no cuenta en ningún presupuesto (si
// no, un general «como nuevo» contaría gastos previos y la fecha de
// inicio no serviría para él). Una asignación a un presupuesto que ya no
// coincide (otra categoría, subcategoría o mes, o presupuesto borrado o
// de otro hogar) se ignora y el gasto cae en las reglas de reclamo. La
// asignación explícita gana a la ventana: si el usuario eligió que el
// gasto aplica a un presupuesto, cuenta ahí aunque esté fuera de su
// ventana. Los gastos viejos sin asignar se reclaman según las ventanas;
// si ninguno los reclama, quedan en el general.
// El presupuesto al que cuenta UN gasto (conteo único: cada gasto
// cuenta como máximo en un presupuesto). Misma regla en los tres pasos;
// la usa computeBudgetSpents para el gastado y getFinancialAnalysis
// para el IVA de cada presupuesto, sin duplicar la lógica.
function claimBudgetForMovement(m: { categoryId: number | null; subcategory: string | null; date: string; type: string; budgetId?: number | null; createdAt: Date | string | number | null }, budgets: BudgetCalc[]): number | null {
  if (m.type !== "expense" && m.type !== "debt_payment") return null;
  const month = m.date.slice(0, 7);
  // 1. Asignación explícita (si sigue valiendo). budgetId -1 es la
  // exclusión explícita («gastos generales»): no cuenta en ningún
  // presupuesto aunque coincida con uno por categoría y mes.
  if (m.budgetId === -1) return null;
  if (m.budgetId != null) {
    const assigned = budgets.find(b => b.id === m.budgetId);
    if (assigned && assigned.categoryId === m.categoryId && assigned.month === month && (assigned.subcategory == null || m.subcategory === assigned.subcategory)) return assigned.id;
    // Asignación vieja: cae en las reglas de reclamo.
  }
  // 2. Reclamo del presupuesto de subcategoría (sin asignar, en ventana).
  if (m.subcategory != null) {
    const sub = budgets.find(b => b.categoryId === m.categoryId && b.month === month && b.subcategory != null && b.subcategory === m.subcategory);
    if (sub) {
      const cutoff = budgetCutoffOf(sub);
      const at = capturedAtMs(m);
      if (cutoff == null || (at != null && at >= cutoff)) return sub.id;
    }
  }
  // 3. Presupuesto general: lo no reclamado, dentro de su ventana.
  const gen = budgets.find(b => b.categoryId === m.categoryId && b.month === month && b.subcategory == null);
  if (gen) {
    const cutoff = budgetCutoffOf(gen);
    const at = capturedAtMs(m);
    if (cutoff == null || (at != null && at >= cutoff)) return gen.id;
  }
  return null;
}
function computeBudgetSpents(movs: { categoryId: number | null; subcategory: string | null; date: string; type: string; amount: number; createdAt: Date | string | number | null; budgetId?: number | null }[], budgets: BudgetCalc[]): Map<number, number> {
  const spent = new Map<number, number>(budgets.map(b => [b.id, 0]));
  for (const m of movs) {
    const claimed = claimBudgetForMovement(m, budgets);
    if (claimed != null) spent.set(claimed, Math.round(((spent.get(claimed) ?? 0) + m.amount) * 100) / 100);
  }
  return spent;
}
// Analítica de uso de la prueba (2026-11-24): módulos y acciones que
// logUsage acepta. Cualquier otro valor se rechaza: la lista es el límite
// que protege a los testers (solo módulo y botón, nunca importes ni
// contenido). Debe mantenerse igual que USAGE_MODULES/USAGE_ACTIONS en
// client/src/lib/usageLog.ts.
const USAGE_MODULES: string[] = ["inicio", "personal", "tandas", "movimientos", "cuentas", "categorias", "presupuestos", "fondos", "aportaciones", "metas", "acuerdos", "patrimonio", "perfiles", "hogar", "seguridad", "guia", "desarrollador", "legales", "recurrentes", "analisis"];
const USAGE_ACTIONS: string[] = ["ver_modulo", "guardar_movimiento", "guardar_cuenta", "guardar_presupuesto", "guardar_meta", "guardar_fondo", "aportar_meta", "retirar_meta", "subir_facturas", "validar_sat", "exportar_pdf", "exportar_excel", "copiar_resumen", "exportar_diot"];
// Versiones vigentes de los documentos legales y del apartado «Versión de
// prueba». La aceptación de un usuario vale solo si coincide con las
// cuatro: si cambia la versión de algún documento (o del apartado), la
// aceptación vieja ya no vale y la puerta vuelve a aparecer. El apartado
// «Versión de prueba» es informativo, no un cuarto documento para aceptar
// por separado: su versión queda registrada junto a las de los 3
// documentos, en la misma fila de aceptación.
export const LEGAL_DOC_VERSIONS = {
  privacy: "v2-2026-12-05",
  terms: "v1-2026-11-16",
  refunds: "v1-2026-11-16",
  notice: "v2-2026-11-24",
} as const;
type LegalAcceptanceRow = { acceptedAt: string; privacyVersion: string; termsVersion: string; refundsVersion: string; noticeVersion: string };
// Aceptación legal (tabla legal_acceptances,
// supabase/add-legal-acceptances.sql): una fila por usuario. Acceso por SQL
// directo (lección Drizzle): la tabla NO está en el esquema de Drizzle; si
// el SQL aún no se ha corrido, la lectura dice no aceptado (con
// tableMissing) y la escritura devuelve false, en vez de romper — mismo
// patrón que las posposiciones de presupuesto.
async function getLegalAcceptanceRow(db: Ctx["db"], userId: string): Promise<{ row: LegalAcceptanceRow | null; tableMissing: boolean }> {
  try {
    const res = (await db.execute(sql`SELECT accepted_at, privacy_version, terms_version, refunds_version, notice_version FROM legal_acceptances WHERE user_id = ${userId} LIMIT 1`)) as unknown as { rows?: { accepted_at: string | Date; privacy_version: string; terms_version: string; refunds_version: string; notice_version: string }[] } | { accepted_at: string | Date; privacy_version: string; terms_version: string; refunds_version: string; notice_version: string }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    const r = rows[0];
    if (!r) return { row: null, tableMissing: false };
    const at = r.accepted_at instanceof Date ? r.accepted_at.toISOString() : String(r.accepted_at);
    return { row: { acceptedAt: at, privacyVersion: r.privacy_version, termsVersion: r.terms_version, refundsVersion: r.refunds_version, noticeVersion: r.notice_version }, tableMissing: false };
  } catch { return { row: null, tableMissing: true }; }
}
async function saveLegalAcceptance(db: Ctx["db"], userId: string): Promise<boolean> {
  try {
    await db.execute(sql`INSERT INTO legal_acceptances (user_id, privacy_version, terms_version, refunds_version, notice_version) VALUES (${userId}, ${LEGAL_DOC_VERSIONS.privacy}, ${LEGAL_DOC_VERSIONS.terms}, ${LEGAL_DOC_VERSIONS.refunds}, ${LEGAL_DOC_VERSIONS.notice}) ON CONFLICT (user_id) DO UPDATE SET accepted_at = now(), privacy_version = EXCLUDED.privacy_version, terms_version = EXCLUDED.terms_version, refunds_version = EXCLUDED.refunds_version, notice_version = EXCLUDED.notice_version`);
    return true;
  } catch { return false; }
}
// Resuelve el aviso `presupuesto_sugerido` de una categoría+mes: se marca
// leído solo cuando se crea el presupuesto de esa categoría+mes
// (saveBudget) o se guarda la posposición (snoozeBudgetSuggestion). Es la
// única manera de que el aviso salga del panel: ni abrirlo ni «Marcar
// todas como leídas» lo tocan (regla de Heriberto 2026-11-21). El aviso es
// del hogar: se resuelven las copias sin leer de todos los integrantes.
async function resolveBudgetSuggestion(ctx: Ctx, householdId: number, categoryId: number, month: string) {
  try {
    const cat = (await ctx.db.select().from(schema.categories).where(eq(schema.categories.id, categoryId)).limit(1))[0];
    if (!cat) return;
    const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, householdId), eq(schema.notifications.type, "presupuesto_sugerido"), eq(schema.notifications.isRead, 0)));
    const ids = rows.filter((r) => r.body.startsWith(`${cat.name} lleva`) && (r.createdAt instanceof Date ? r.createdAt.toISOString().slice(0, 7) : String(r.createdAt).slice(0, 7)) === month).map((r) => r.id);
    if (ids.length > 0) await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(inArray(schema.notifications.id, ids));
  } catch { /* tabla aún no creada */ }
}
// Reparación al abrir la campanilla (lección del 78e6c11: la reparación va
// en la ruta de lectura, no en la de escritura): las categorías que ya
// estaban arriba del umbral ANTES de que existiera la regla nunca vuelven
// a cruzarlo, así que ningún gasto nuevo les crea el aviso (la rama (f)
// solo dispara al cruzar). Al listar las notificaciones se revisa el MES
// EN CURSO y se crea el aviso para cada categoría sin presupuesto cuyo
// total del mes ya esté arriba del umbral y que no tenga un aviso vivo.
// Idempotente: abrir la campanilla dos veces no duplica; al leer o
// eliminar el aviso, la siguiente apertura lo vuelve a crear si la
// categoría sigue arriba. «Desde el inicio» significa que el total del
// mes ya suma todos los gastos desde el primer día del mes, así que cubre
// todo el historial del mes en curso. Los meses pasados NO generan
// avisos: un presupuesto para un mes cerrado no se puede actuar. Nunca
// bloquea la lista: si algo falla, la campanilla sigue mostrando lo que
// hay.
async function ensureBudgetSuggestions(ctx: Ctx, householdId: number) {
  try {
    const db = ctx.db;
    const hh = await db.select().from(schema.households).where(eq(schema.households.id, householdId)).limit(1);
    const threshold = hh[0]?.approvalThreshold ?? 0;
    if (threshold <= 0) return;
    const month = ymOf(new Date());
    const movs = await db.select().from(schema.movements).where(eq(schema.movements.householdId, householdId));
    const reversedIds = new Set(movs.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
    const active = movs.filter(m => m.reversalOfId == null && !reversedIds.has(m.id));
    const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, householdId));
    const budgets = await db.select().from(schema.budgets).where(eq(schema.budgets.householdId, householdId));
    for (const cat of cats) {
      if (budgets.some((b) => b.categoryId === cat.id && b.month === month)) continue;
      const monthTotal = round2(active.filter((m) => m.categoryId === cat.id && m.date.startsWith(month) && (m.type === "expense" || m.type === "debt_payment")).reduce((s, m) => s + m.amount, 0));
      if (monthTotal <= threshold) continue;
      await createBudgetSuggestion(ctx, householdId, { categoryId: cat.id, catName: cat.name, month, monthTotal, threshold, active });
    }
  } catch { /* la reparación nunca bloquea la campanilla */ }
}
// Revisa si un gasto nuevo debe avisar: (b) supera el límite del hogar
// (umbral), (c) cruza el presupuesto de su categoría en el mes y (f) la
// categoría no tiene presupuesto y su total del mes cruzó el umbral, en
// cuyo caso se sugiere crearle un presupuesto con su límite real (la
// sugerencia reemplaza al gasto_umbral plano de ese mismo gasto). El aviso
// de presupuesto solo se crea al cruzar el límite (antes por debajo o
// igual, después por encima), para no repetirlo en cada gasto posterior.
// La rama (b) va DESPUÉS del bloque de categoría: solo así sabe si este
// gasto disparó la sugerencia (f) y debe suprimirse.
async function checkMovementAlerts(ctx: Ctx, args: { householdId: number; movementId: number; type: string; amount: number; categoryId: number | null; visibility: string; date: string }) {
  try {
    if (args.type !== "expense" && args.type !== "debt_payment") return;
    const db = ctx.db;
    const hh = await db.select().from(schema.households).where(eq(schema.households.id, args.householdId)).limit(1);
    const threshold = hh[0]?.approvalThreshold ?? 0;
    // (f) disparó la sugerencia de presupuesto para este gasto: el
    // gasto_umbral plano no se crea (un solo aviso por evento).
    let suggestedBudget = false;
    if (args.categoryId) {
      const month = args.date.slice(0, 7);
      const movs = await db.select().from(schema.movements).where(eq(schema.movements.householdId, args.householdId));
      const reversedIds = new Set(movs.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
      const active = movs.filter(m => m.reversalOfId == null && !reversedIds.has(m.id));
      const cat = await db.select().from(schema.categories).where(eq(schema.categories.id, args.categoryId)).limit(1);
      const catName = cat[0]?.name ?? "la categoría";
      const budgets = await db.select().from(schema.budgets).where(eq(schema.budgets.householdId, args.householdId));
      const mine = budgets.filter(b => b.categoryId === args.categoryId && b.month === month);
      // Un gasto cuenta como máximo en un presupuesto (2026-11-24): el
      // gastado de cada presupuesto se calcula con la misma regla que el
      // tablero (reclamo por subcategoría y asignación explícita), para
      // que el aviso de 80% o de excedido no se dispare por un gasto que
      // pertenece al otro presupuesto. El «antes» excluye el gasto nuevo.
      const mvBudgetIds = await readMovementBudgetIds(db, args.householdId);
      const activeB = active.map(m => ({ ...m, budgetId: mvBudgetIds.get(m.id) ?? null }));
      const extrasC = await readBudgetExtras(db, args.householdId);
      const startsC = await readBudgetStartDates(db, args.householdId);
      const calcBudgets: BudgetCalc[] = budgets.map(b => ({ id: b.id, categoryId: b.categoryId, month: b.month, ...(extrasC.get(b.id) ?? { subcategory: null, includePrior: true, createdAt: null }), startDate: startsC.get(b.id) ?? null }));
      const spentAfter = computeBudgetSpents(activeB, calcBudgets);
      const spentBefore = computeBudgetSpents(activeB.filter(m => m.id !== args.movementId), calcBudgets);
      for (const b of mine) {
        const after = spentAfter.get(b.id) ?? 0;
        const before = spentBefore.get(b.id) ?? 0;
        // (c1) Presupuesto al 80%: solo al cruzar ese nivel, para no repetir.
        if (b.amount > 0) {
          const pctBefore = before / b.amount;
          const pctAfter = after / b.amount;
          if (pctBefore <= 0.8 && pctAfter > 0.8 && pctAfter <= 1) {
            await notifyHousehold(ctx, args.householdId, { type: "presupuesto_80", title: "Presupuesto al 80%", body: `El gasto de ${catName} llegó a ${moneyShort(after)}, el 80% de su presupuesto de ${moneyShort(b.amount)}.`, amount: after, target: "presupuestos" });
          }
        }
        // (c2) Presupuesto excedido: solo al cruzarlo.
        if (before <= b.amount && after > b.amount) {
          // Deduplicación (regla 2026-11-20): un solo aviso vivo por
          // categoría y mes. Mientras haya uno sin leer para esa categoría
          // en este mes, no se crea otro (p. ej. al volver a cruzar tras
          // bajar, o si hay dos presupuestos de la misma categoría); al
          // leerlo o eliminarlo, el siguiente cruce avisa otra vez.
          if (!(await unreadAlertExists(ctx, args.householdId, "presupuesto_excedido", `El gasto de ${catName} llegó a`, month))) {
            await notifyHousehold(ctx, args.householdId, { type: "presupuesto_excedido", title: "Presupuesto excedido", body: `El gasto de ${catName} llegó a ${moneyShort(after)} y superó su presupuesto de ${moneyShort(b.amount)}.`, amount: after, target: "presupuestos" });
          }
        }
      }
      // (f) Categoría sin presupuesto cuyo TOTAL DEL MES cruzó el umbral:
      // se sugiere crearle un presupuesto con su límite real. El umbral
      // es por gasto, pero el disparador es el total del mes (antes ≤
      // umbral < después), para no proponer un presupuesto por un solo
      // gasto grande: un boleto de $1,200 en una categoría que cuesta
      // $300/mes no significa que el mes esté excedido. El límite
      // sugerido es máx(total del mes, promedio de los 3 meses completos
      // anteriores), redondeado hacia arriba a la centena: el presupuesto
      // debe cubrir todo el mes y el mes no ha terminado. Un solo aviso
      // vivo por categoría y mes (clave: el nombre de la categoría en el
      // cuerpo + mes), como presupuesto_excedido.
      const hasBudgetThisMonth = budgets.some((b) => b.categoryId === args.categoryId && b.month === month);
      if (!hasBudgetThisMonth && threshold > 0) {
        const monthTotal = round2(active.filter((m) => m.categoryId === args.categoryId && m.date.startsWith(month) && (m.type === "expense" || m.type === "debt_payment")).reduce((s, m) => s + m.amount, 0));
        const beforeTotal = round2(monthTotal - args.amount);
        if (beforeTotal <= threshold && monthTotal > threshold) {
          suggestedBudget = true;
          await createBudgetSuggestion(ctx, args.householdId, { categoryId: args.categoryId, catName, month, monthTotal, threshold, active });
        }
      }
      // (d) Gasto anómalo: más del doble del promedio mensual de los últimos
      // 3 meses completos en esa categoría y al menos $500. Una sola vez
      // por mes y categoría.
      const prevMonths = [ymAdd(month, -1), ymAdd(month, -2), ymAdd(month, -3)];
      const prevTotals = prevMonths.map(ym => active.filter(m => m.categoryId === args.categoryId && m.date.startsWith(ym) && (m.type === "expense" || m.type === "debt_payment")).reduce((s, m) => s + m.amount, 0));
      const monthsWithData = prevTotals.filter(t => t > 0).length;
      if (monthsWithData > 0) {
        const avg = prevTotals.reduce((s, t) => s + t, 0) / monthsWithData;
        if (avg > 0 && args.amount > 2 * avg && args.amount >= 500) {
          if (!(await planNotifExists(ctx, args.householdId, "gasto_anomalo", month, catName))) {
            await notifyHousehold(ctx, args.householdId, { type: "gasto_anomalo", title: "Gasto fuera de lo usual", body: `Un gasto de ${moneyShort(args.amount)} en ${catName} es más del doble de su promedio mensual (${moneyShort(avg)}). Revise que esté bien registrado.`, amount: args.amount, target: "movimientos" });
          }
        }
      }
      // (e) Suscripción que sube: mismo concepto que el mes pasado y más
      // cara (al menos 5% y $20 más). Una sola vez por mes y concepto.
      const mvRows = await db.select().from(schema.movements).where(eq(schema.movements.id, args.movementId)).limit(1);
      const concept = mvRows[0]?.concept ?? "";
      const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
      const conceptN = norm(concept);
      if (conceptN.length >= 3) {
        const prevYm = ymAdd(month, -1);
        const prev = active.filter(m => m.id !== args.movementId && m.type === args.type && m.date.startsWith(prevYm) && norm(m.concept) === conceptN).sort((a, b) => b.date.localeCompare(a.date));
        const last = prev[0];
        if (last && args.amount >= last.amount * 1.05 && args.amount - last.amount >= 20) {
          if (!(await planNotifExists(ctx, args.householdId, "suscripcion_sube", month, concept))) {
            await notifyHousehold(ctx, args.householdId, { type: "suscripcion_sube", title: "Suscripción que subió de precio", body: `${concept} subió de ${moneyShort(last.amount)} a ${moneyShort(args.amount)}. Revise si quiere conservarlo.`, amount: args.amount, target: "movimientos" });
          }
        }
      }
    }
    // (b) Gasto mayor que el límite del hogar (umbral), por gasto único.
    // No se crea si este mismo gasto disparó la sugerencia de
    // presupuesto (f): un solo aviso por evento.
    if (threshold > 0 && args.amount > threshold && !suggestedBudget) {
      // Deduplicación (regla 2026-11-20): un solo aviso vivo por umbral
      // superado. Mientras haya uno sin leer, no se crea otro; al leerlo
      // (sale del panel) o eliminarlo, el siguiente gasto mayor que el
      // límite avisa otra vez.
      if (!(await unreadAlertExists(ctx, args.householdId, "gasto_umbral", `superó el límite de ${moneyShort(threshold)}`))) {
        await notifyHousehold(ctx, args.householdId, { type: "gasto_umbral", title: "Gasto mayor que el límite", body: `Un gasto de ${moneyShort(args.amount)} superó el límite de ${moneyShort(threshold)}.`, amount: args.amount, target: "movimientos" });
      }
    }
    // Si un gasto cruzó un presupuesto, se propone el ajuste de gastos solo:
    // se avisa con la campanita antes de mover nada y nada se aplica sin
    // que el usuario lo acepte en Metas.
    await maybeAutoProposeRecorte(ctx, args.householdId);
  } catch { /* los avisos nunca bloquean el registro del gasto */ }
}

// Avisos periódicos sin banco: corte y pago de tarjetas de crédito. El
// cliente llama a checkPeriodicAlerts una vez por día. Un aviso por tarjeta
// y evento al mes, sin repetir. Nunca bloquea la app: si la tabla
// notifications aún no existe (falta correr el SQL), no pasa nada.
async function checkPeriodicAlerts(ctx: Ctx, householdId: number): Promise<{ created: number }> {
  let created = 0;
  try {
    const db = ctx.db;
    // Paso 3 de los dos seguros: con Cuentas apagado no se crean avisos
    // de corte de tarjeta.
    if (await isModuleDisabled(db, "cuentas")) return { created: 0 };
    const now = new Date();
    const curMonth = ymOf(now);
    const day = now.getDate();
    const hh = await db.select().from(schema.households).where(eq(schema.households.id, householdId)).limit(1);
    const cutoffDay = hh[0]?.cutoffDay ?? 1;
    const accounts = await db.select().from(schema.accounts).where(and(eq(schema.accounts.householdId, householdId), eq(schema.accounts.type, "credit")));
    if (accounts.length === 0) return { created: 0 };
    const daysInMonth = (y: number, m: number) => new Date(y, m, 0).getDate();
    const clampCut = (y: number, m: number) => Math.min(cutoffDay, daysInMonth(y, m));
    for (const acc of accounts) {
      const y = now.getFullYear(), m = now.getMonth() + 1;
      // Días hasta el próximo corte.
      let daysToCut: number;
      if (day <= clampCut(y, m)) daysToCut = clampCut(y, m) - day;
      else {
        const nm = m === 12 ? 1 : m + 1;
        const ny = m === 12 ? y + 1 : y;
        daysToCut = (daysInMonth(y, m) - day) + clampCut(ny, nm);
      }
      if (daysToCut <= 3) {
        if (!(await planNotifExists(ctx, householdId, "tarjeta_corte", curMonth, acc.name))) {
          await notifyHousehold(ctx, householdId, { type: "tarjeta_corte", title: "Se acerca el corte de su tarjeta", body: `${acc.name}: el corte es el día ${cutoffDay} de cada mes. Revise sus cargos antes del corte.`, target: "cuentas" });
          created++;
        }
      }
      // Días desde el último corte (para recordar el pago).
      let lastCutYm = curMonth;
      if (day < clampCut(y, m)) lastCutYm = ymAdd(curMonth, -1);
      const { y: ly, m: lm } = ymParts(lastCutYm);
      const lastCut = new Date(ly, lm - 1, Math.min(cutoffDay, daysInMonth(ly, lm)));
      const daysSinceCut = Math.floor((now.getTime() - lastCut.getTime()) / 86400000);
      if (daysSinceCut >= 0 && daysSinceCut <= 3) {
        if (!(await planNotifExists(ctx, householdId, "tarjeta_pago", curMonth, acc.name))) {
          await notifyHousehold(ctx, householdId, { type: "tarjeta_pago", title: "Ya pasó el corte de su tarjeta", body: `${acc.name}: el corte fue el día ${cutoffDay}. Revise su estado de cuenta y anote la fecha límite de pago.`, target: "cuentas" });
          created++;
        }
      }
    }
  } catch { /* los avisos nunca bloquean la app */ }
  return { created };
}

// ---- Recordatorio de la declaración mensual de IVA (pista #7) ----
// El cliente llama a checkIvaReminder una vez por día al abrir la
// app (con fecha guardada en localStorage, clave
// «sf-iva-reminder-date»), mismo patrón notify-and-wait que
// checkDueRecurring y checkPeriodicAlerts: el aviso llega con las
// cifras ya calculadas y nada se registra solo. Calendario: primer
// aviso el día 10, recordatorio el día 16, fecha límite el 17; el día
// 16 (o 17) el aviso anterior sin leer se marca como leído, así nunca
// hay dos avisos del mismo mes en la campana. El mes declarado es el
// anterior. Sin SQL nuevo: el tipo recordatorio_iva solo se añade a la
// lista del enum (la columna es TEXT).
// Las cifras salen de getFinancialAnalysis del mes declarado (misma
// llamada interna, sin duplicar la aritmética). La línea de facturas
// lee el resumen de validación de la pista 1 (#5) cuando existe; sin
// ella, usa el respaldo ya definido: facturas recibidas sin ligar. No
// se finge una revisión que no existe.
// El cuerpo siempre nombra el mes declarado («de noviembre de 2026»):
// esa frase es la clave de deduplicación, así que la primera línea la
// lleva («IVA a pagar de noviembre de 2026: …»).
const monthNameEs = (ym: string) => { const { y, m } = ymParts(ym); return new Date(y, m - 1, 1).toLocaleDateString("es-MX", { month: "long" }); };
const dayMonthEs = (y: number, m: number, d: number) => `${d} de ${new Date(y, m - 1, d).toLocaleDateString("es-MX", { month: "long" })}`;
const weekdayEs = (y: number, m: number, d: number) => new Date(y, m - 1, d).toLocaleDateString("es-MX", { weekday: "long" });
// Fecha límite de la declaración del mes declarado: día 17 del mes en
// curso; si cae en fin de semana, el siguiente día hábil (CFF art. 12,
// quinto párrafo). Los días inhábiles de la RMF 2026 no están
// verificados: quedan como pregunta para el contador.
function ivaDeadline(curYm: string): { y: number; m: number; d: number } {
  const { y, m } = ymParts(curYm);
  let d = 17;
  let wd = new Date(y, m - 1, d).getDay();
  while (wd === 0 || wd === 6) { d++; wd = new Date(y, m - 1, d).getDay(); }
  return { y, m, d };
}
// ¿Ya se creó hoy un aviso de este mes? (idempotencia dentro del día:
// el cliente solo llama una vez por día, pero una segunda llamada no
// debe duplicar el aviso del día 16 o 17, que reemplaza al anterior.)
async function ivaNotifCreatedToday(ctx: Ctx, householdId: number, key: string, todayUtc: string): Promise<boolean> {
  try {
    const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, householdId), eq(schema.notifications.type, "recordatorio_iva"), gte(schema.notifications.createdAt, new Date(`${todayUtc}T00:00:00.000Z`))));
    return rows.some(r => r.body.includes(key));
  } catch { return false; }
}
// Marca como leídos los avisos sin leer de este mes (el recordatorio
// del día 16 o 17 reemplaza al anterior: un solo aviso en la campana).
async function markIvaNotifsRead(ctx: Ctx, householdId: number, key: string): Promise<void> {
  try {
    const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, householdId), eq(schema.notifications.type, "recordatorio_iva"), eq(schema.notifications.isRead, 0)));
    for (const r of rows.filter(x => x.body.includes(key))) {
      await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(eq(schema.notifications.id, r.id));
    }
  } catch { /* el reemplazo nunca bloquea el aviso nuevo */ }
}
// ¿Ya hay un aviso leído de este mes? (participación, recorte del
// paquete contable §5.3: leer el aviso del día 10 sin fijar cierra el
// ciclo del mes — el recordatorio solo se repite mientras los avisos
// sigan sin leer.)
async function ivaNotifReadForMonth(ctx: Ctx, householdId: number, key: string): Promise<boolean> {
  try {
    const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, householdId), eq(schema.notifications.type, "recordatorio_iva"), eq(schema.notifications.isRead, 1)));
    return rows.some(r => r.body.includes(key));
  } catch { return false; }
}
type IvaReminderAnalysis = {
  summary: { taxCollected: number; taxPayable: number };
  invoices: { creditableVat: number; unlinkedCount: number; unlinkedVat: number; validation?: { pendientes: number; canceladas: number } };
  deductibleReview?: { reviewCount: number; reviewAmount: number };
};
async function checkIvaReminderInternal(ctx: Ctx, householdId: number): Promise<{ created: number }> {
  let created = 0;
  try {
    // Solo con premium (recorte del paquete contable §5.3, defensa en
    // profundidad): sin el plan Familiar pagado no se crea ningún aviso,
    // ningún día — ni aunque el cliente llame directo a la acción.
    if (!(await readHouseholdPremium(ctx.db, householdId))) return { created: 0 };
    const todayUtc = new Date().toISOString().slice(0, 10);
    const curMonth = todayUtc.slice(0, 7);
    const day = Number(todayUtc.slice(8, 10));
    if (day < 10 || day > 17) return { created: 0 };
    const declaredMonth = ymAdd(curMonth, -1);
    const a = (await Actions.getFinancialAnalysis.handler(ctx, { householdId, month: declaredMonth })) as unknown as IvaReminderAnalysis;
    const collected = a.summary.taxCollected;
    const creditable = a.invoices.creditableVat;
    const payable = a.summary.taxPayable;
    const reviewCount = a.deductibleReview?.reviewCount ?? 0;
    const reviewAmount = a.deductibleReview?.reviewAmount ?? 0;
    const pendientes = a.invoices.validation?.pendientes ?? 0;
    const canceladas = a.invoices.validation?.canceladas ?? 0;
    const unlinkedCount = a.invoices.unlinkedCount;
    const unlinkedVat = a.invoices.unlinkedVat;
    // Solo si hay algo que declarar: un mes vacío no tiene declaración
    // que recordar.
    if (!(collected > 0 || creditable > 0 || reviewCount > 0 || pendientes > 0 || canceladas > 0 || unlinkedCount > 0)) return { created: 0 };
    const monthLabel = monthLabelEs(declaredMonth);
    const monthName = monthNameEs(declaredMonth);
    const dl = ivaDeadline(curMonth);
    const deadlineShort = dayMonthEs(dl.y, dl.m, dl.d);
    const deadlineLong = `${weekdayEs(dl.y, dl.m, dl.d)} ${deadlineShort}`;
    const clave = `de ${monthLabel}`;
    const firstLineLong = payable >= 0
      ? `IVA a pagar de ${monthLabel}: ${money2s(payable)} (cobrado ${money2s(collected)} − acreditable ${money2s(creditable)}).`
      : `Saldo a favor de ${monthLabel}: ${money2s(-payable)} (acreditable ${money2s(creditable)} − cobrado ${money2s(collected)}).`;
    const firstLineShort = payable >= 0
      ? `IVA a pagar de ${monthLabel}: ${money2s(payable)}.`
      : `Saldo a favor de ${monthLabel}: ${money2s(-payable)}.`;
    const facturaLines: string[] = [];
    if (a.invoices.validation) {
      if (pendientes > 0) facturaLines.push(pendientes === 1 ? "1 factura por validar" : `${pendientes} facturas por validar`);
      if (canceladas > 0) facturaLines.push(canceladas === 1 ? "1 factura cancelada" : `${canceladas} facturas canceladas`);
    } else if (unlinkedCount > 0) {
      facturaLines.push(unlinkedCount === 1 ? `1 factura recibida sin ligar (${money2s(unlinkedVat)} de IVA sin ligar)` : `${unlinkedCount} facturas recibidas sin ligar (${money2s(unlinkedVat)} de IVA sin ligar)`);
    }
    const dedLine = reviewCount > 0
      ? (reviewCount === 1 ? `1 gasto deducible por revisar (${money2s(reviewAmount)})` : `${reviewCount} gastos deducibles por revisar (${money2s(reviewAmount)})`)
      : null;
    const middle = [...facturaLines.map(l => `${l}.`), ...(dedLine ? [`${dedLine}.`] : [])];
    let title: string;
    let body: string;
    if (day === 10) {
      title = `Declaración de IVA de ${monthName}: vence el ${deadlineShort}`;
      body = [firstLineLong, ...middle, `Revise las cifras antes del ${deadlineShort}.`].join(" ");
    } else if (day === 16) {
      title = `Recordatorio: la declaración de IVA de ${monthName} vence mañana`;
      body = [firstLineShort, ...middle, `La declaración vence el ${deadlineLong}.`].join(" ");
    } else {
      title = `Hoy vence la declaración de IVA de ${monthName}`;
      body = [firstLineShort, ...middle, `La declaración vence hoy, ${deadlineShort}.`].join(" ");
    }
    if (await ivaNotifCreatedToday(ctx, householdId, clave, todayUtc)) return { created: 0 };
    if (day === 10) {
      if (await unreadAlertExists(ctx, householdId, "recordatorio_iva", clave)) return { created: 0 };
      await notifyHousehold(ctx, householdId, { type: "recordatorio_iva", title, body, amount: Math.abs(payable), target: "analisis" });
      created++;
    } else if (day === 16 || day === 17) {
      // La participación termina el ciclo (recorte §5.3, revierte la
      // regla D4 de la especificación #7): si ya hay un aviso leído de
      // este mes, el recordatorio no se repite.
      if (await ivaNotifReadForMonth(ctx, householdId, clave)) return { created: 0 };
      await markIvaNotifsRead(ctx, householdId, clave);
      await notifyHousehold(ctx, householdId, { type: "recordatorio_iva", title, body, amount: Math.abs(payable), target: "analisis" });
      created++;
    }
    // Días 11–15: nada (solo se avisa el 10, el 16 y el 17).
  } catch { /* los avisos nunca bloquean la app */ }
  return { created };
}

// ---- Recordatorio mensual del respaldo (seguro 2, paso 7) ----
// El cliente llama a checkBackupReminder una vez por día al abrir la
// app (con fecha guardada en localStorage, clave
// «sf-backup-reminder-date»), mismo patrón notify-and-wait que
// checkPeriodicAlerts y checkIvaReminder: el aviso llega solo y nada
// se registra solo. Regla: si hace más de 30 días desde el último
// respaldo guardado (o nunca se guardó uno), se avisa UNA vez: solo
// mientras no haya un aviso igual sin leer (unreadAlertExists con la
// clave «respaldo de su hogar»). El aviso va SOLO a los administradores
// del hogar (un integrante sin permiso de exportar no debe recibirlo):
// inserción directa por usuario, como el recordatorio de tanda — NO
// notifyHousehold, que avisa a todos. Sin SQL nuevo: activity_log y
// notifications ya existen; el tipo recordatorio_respaldo solo se
// añade a la lista del enum (la columna es TEXT).
// Fecha del último respaldo: la createdAt de la última fila
// «Respaldo guardado» de activity_log (la escribe exportHouseholdBackup
// en cada exporte). Una sola consulta, tolerante: sin la tabla, null.
async function readLastBackupAt(db: Ctx["db"], householdId: number): Promise<string | null> {
  try {
    const rows = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.householdId, householdId), eq(schema.activityLog.action, "Respaldo guardado"))).orderBy(desc(schema.activityLog.id)).limit(1);
    const r = rows[0];
    if (!r) return null;
    return r.createdAt instanceof Date ? r.createdAt.toISOString() : new Date(Number(r.createdAt)).toISOString();
  } catch { return null; }
}
async function checkBackupReminderInternal(ctx: Ctx, householdId: number): Promise<{ created: number }> {
  let created = 0;
  try {
    const last = await readLastBackupAt(ctx.db, householdId);
    const days = last == null ? Number.POSITIVE_INFINITY : Math.floor((Date.now() - new Date(last).getTime()) / 86400000);
    if (days <= 30) return { created: 0 };
    if (await unreadAlertExists(ctx, householdId, "recordatorio_respaldo", "respaldo de su hogar")) return { created: 0 };
    const admins = await ctx.db.select().from(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, householdId), eq(schema.householdMembers.role, "admin")));
    if (admins.length === 0) return { created: 0 };
    const body = last == null
      ? "Aún no ha guardado un respaldo de su hogar. Guarde uno para no perder sus datos si se borran o se dañan."
      : `Hace ${days} días que no guarda un respaldo de su hogar. Guarde uno fresco para no perder sus datos si se borran o se dañan.`;
    await ctx.db.insert(schema.notifications).values(admins.map(m => ({ householdId, userId: m.userId, type: "recordatorio_respaldo" as const, title: "Guarde un respaldo de su hogar", body, amount: null, target: "seguridad", isRead: 0 })));
    created = admins.length;
  } catch { /* los avisos nunca bloquean la app */ }
  return { created };
}
// Al guardar un respaldo, el aviso de recordatorio se cierra (el
// aviso sin leer queda leído). Mismo patrón que markIvaNotifsRead.
// Nunca bloquea el exporte.
async function markBackupReminderNotifsRead(ctx: Ctx, householdId: number): Promise<void> {
  try {
    const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, householdId), eq(schema.notifications.type, "recordatorio_respaldo"), eq(schema.notifications.isRead, 0)));
    for (const r of rows) {
      await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(eq(schema.notifications.id, r.id));
    }
  } catch { /* el cierre del aviso nunca bloquea el exporte */ }
}

// ---- Plan de ahorro para una meta ----
// El plan se arma con la información financiera real del hogar: ingreso
// mensual, compromisos fijos y gasto promedio de los últimos 3 meses
// completos. El dinero se aparta en un fondo separado ligado a la meta
// (goal_plans.fund_id) y el avance de la meta es el saldo de ese fondo.
// Meses en formato YYYY-MM; las fechas de movimientos son YYYY-MM-DD.
const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
// Mes (YYYY-MM) en que se creó una cuenta, desde su created_at: el mes
// UTC del instante guardado (mismo criterio que la notificación por mes).
// La cadena ISO que viaja al cliente da el mismo mes con slice(0, 7),
// así que servidor y cliente atribuyen igual. null = sin fecha (no pasa
// en producción: created_at es NOT NULL).
const createdMonthOf = (v: unknown): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 7);
  if (typeof v === "number") { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 7); }
  const s = String(v);
  return /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : null;
};
// created_at como cadena ISO (o null): lo que viaja al cliente por cuenta.
const createdAtIso = (v: unknown): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "number") { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  const s = String(v);
  return s ? s : null;
};
const ymParts = (ym: string) => { const [y = 2026, m = 1] = ym.split("-").map(Number); return { y, m }; };
// ---- Arqueo de cuentas (auditoría) ----
// Saldos que dice la app, con la misma lógica que getOverview: movimientos
// activos (sin reversiones ni reversados), saldo inicial más movimientos por
// cuenta, y el efectivo como los movimientos sin cuenta (unassignedNet).
// El servidor calcula estos saldos: el cliente solo anota lo contado.
// Restante del sueldo para el renglón de efectivo del arqueo: ingreso
// registrado menos lo gastado en el mes en curso. En Personal es el sueldo
// del perfil; en Familiar, el ingreso conjunto de los adultos. Si no hay
// ingreso registrado, no hay restante que comparar y el efectivo se arquea
// como antes, contra los movimientos sin cuenta.
function salaryRemainingFor(mode: string, adults: { monthlyIncome: number }[], monthExpense: number) {
  const income = mode === "personal" ? (adults[0]?.monthlyIncome ?? 0) : adults.reduce((s, p) => s + p.monthlyIncome, 0);
  const salaryIncome = Math.round(income * 100) / 100;
  const salarySpent = Math.round(monthExpense * 100) / 100;
  return { salaryIncome, salarySpent, salaryRemaining: Math.round((salaryIncome - salarySpent) * 100) / 100, hasSalaryIncome: salaryIncome > 0 ? 1 : 0 };
}
async function appBalancesForHousehold(db: Ctx["db"], householdId: number) {
  const accountsR = await db.select().from(schema.accounts).where(eq(schema.accounts.householdId, householdId));
  const movsR = await db.select().from(schema.movements).where(eq(schema.movements.householdId, householdId));
  const fundMovsR = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.householdId, householdId));
  const hhR = await db.select().from(schema.households).where(eq(schema.households.id, householdId)).limit(1);
  const profsR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, householdId));
  const reversedIds = new Set(movsR.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
  const activeMovs = movsR.filter(m => m.reversalOfId == null && !reversedIds.has(m.id));
  const rows = accountsR.map(a => {
    let bal = a.initialBalance;
    for (const m of activeMovs) {
      if (m.accountId === a.id) {
        if (m.type === "income") bal += m.amount;
        else if (m.type === "expense" || m.type === "debt_payment") bal -= m.amount;
        else if (m.type === "transfer") bal -= m.amount;
      }
      if (m.toAccountId === a.id && m.type === "transfer") bal += m.amount;
    }
    for (const fm of fundMovsR) {
      const anyFm = fm as unknown as { accountId?: number | null };
      if (anyFm.accountId === a.id) { if (fm.type === "contribution") bal -= fm.amount; else bal += fm.amount; }
    }
    return { accountId: a.id, accountName: a.name, appBalance: Math.round(bal * 100) / 100 };
  });
  const cashApp = Math.round(activeMovs.filter(m => m.accountId == null).reduce((s, m) => s + (m.type === "income" ? m.amount : (m.type === "expense" || m.type === "debt_payment") ? -m.amount : 0), 0) * 100) / 100;
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const monthExpense = activeMovs.filter(m => m.date.startsWith(currentMonth) && (m.type === "expense" || m.type === "debt_payment")).reduce((s, m) => s + m.amount, 0);
  const salaryInfo = salaryRemainingFor(hhR[0]?.mode ?? "familiar", profsR.filter(p => p.kind === "adult"), monthExpense);
  return { rows, cashApp, ...salaryInfo };
}
// I14 (2026-12-20): apartar a una meta o fondo no deja la cuenta en
// negativo. El disponible es el saldo que muestra el tablero
// (appBalancesForHousehold: inicial + movimientos − aportes + retiros,
// moneda del hogar) y el importe a apartar también va en moneda del
// hogar (ya convertido si la cuenta es extranjera). Si la cuenta ya
// está en negativo por movimientos anteriores, cualquier aporte se
// rechaza hasta que el saldo vuelva a cubrirlo: el mensaje dice el
// disponible real, aunque sea negativo. El candado vive en el
// servidor; la pantalla solo avisa antes con el mismo texto.
async function assertContributionFitsAccount(db: Ctx["db"], householdId: number, accountId: number, householdAmount: number): Promise<number> {
  const bal = await appBalancesForHousehold(db, householdId);
  const accBal = bal.rows.find((r) => r.accountId === accountId)?.appBalance;
  if (accBal == null) throw new Error("La cuenta indicada no pertenece a este hogar.");
  if (round2(householdAmount) > accBal) throw new Error(`La cuenta tiene ${money2s(accBal)} disponibles; no se puede apartar ${money2s(round2(householdAmount))}.`);
  return accBal;
}
// Solo el administrador hace el arqueo en modo Familiar. En modo Personal
// el único perfil es el dueño (administrador), así que no se restringe.
async function requireCashCountAdmin(ctx: Ctx, householdId: number) {
  const hh = await ctx.db.select().from(schema.households).where(eq(schema.households.id, householdId)).limit(1);
  if (!hh[0]) throw new Error("No se encontró el hogar indicado.");
  if (hh[0].mode === "familiar" && ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede hacer el arqueo de cuentas.");
}
// Dueño de la app: solo su cuenta puede ver la lista global de usuarios de
// la app y las opiniones de los testers. Se verifica por correo y por id de
// usuario en el servidor; ser administrador del hogar no basta.
const APP_OWNER_EMAIL = "heribertocvazquez@gmail.com";
const APP_OWNER_USER_ID = "88531f08-8ec9-4486-87d1-0f6a5d67b06d";
function isAppOwner(ctx: Ctx): boolean {
  return ctx.user.id === APP_OWNER_USER_ID || (ctx.user.email || "").trim().toLowerCase() === APP_OWNER_EMAIL;
}
const monthDiff = (fromYm: string, toYm: string) => { const a = ymParts(fromYm); const b = ymParts(toYm); return (b.y - a.y) * 12 + (b.m - a.m); };
const ymAdd = (ym: string, n: number) => { const { y, m } = ymParts(ym); return ymOf(new Date(y, m - 1 + n, 1)); };
const monthLabelEs = (ym: string) => { const { y, m } = ymParts(ym); return new Date(y, m - 1, 1).toLocaleDateString("es-MX", { month: "long", year: "numeric" }); };
// ¿Ya existe un aviso de este tipo para esta meta desde el mes indicado?
// La tabla notifications no guarda la meta: se busca por el nombre dentro
// del texto, que siempre lo incluye. Si la tabla aún no existe, devuelve
// falso y el aviso se intenta crear (y falla en silencio, como los demás).
async function planNotifExists(ctx: Ctx, householdId: number, type: string, sinceYm: string, goalName: string) {
  try {
    const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, householdId), eq(schema.notifications.type, type as NotifInput["type"]), gte(schema.notifications.createdAt, new Date(`${sinceYm}-01T00:00:00.000Z`))));
    return rows.some(r => r.body.includes(goalName));
  } catch { return false; }
}
// ¿Ya existe un aviso SIN ATENDER de este tipo para esta situación?
// Regla de Heriberto 2026-11-20: no se crea un aviso igual mientras haya
// uno sin leer de la misma situación; cuando ese ya no está (se leyó y por
// tanto salió del panel, o se eliminó) o la situación se corrigió, sí puede
// crearse uno nuevo. A diferencia de planNotifExists (que bloquea aunque el
// anterior ya se leyera), aquí solo cuentan los sin leer (isRead = 0). La
// clave es el texto que identifica la situación dentro del cuerpo: para
// presupuesto_excedido, el nombre de la categoría (y el mes, por
// createdAt); para gasto_umbral, el umbral superado («superó el límite de
// $X», así que si el umbral cambia es otra situación). Si la tabla aún no
// existe, devuelve falso y el aviso se intenta crear (y falla en silencio,
// como los demás).
async function unreadAlertExists(ctx: Ctx, householdId: number, type: string, bodyKey: string, sinceYm?: string) {
  try {
    const conds = [eq(schema.notifications.householdId, householdId), eq(schema.notifications.type, type as NotifInput["type"]), eq(schema.notifications.isRead, 0)];
    if (sinceYm) conds.push(gte(schema.notifications.createdAt, new Date(`${sinceYm}-01T00:00:00.000Z`)));
    const rows = await ctx.db.select().from(schema.notifications).where(and(...conds));
    return rows.some(r => r.body.includes(bodyKey));
  } catch { return false; }
}
// Revisa todos los planes aceptados del hogar y crea los avisos que toquen:
// (a) se acerca la fecha de la aportación del mes, (b) un mes pasó sin
// aportar, (c) el plan está en riesgo de no llegar a la fecha, (d) la meta
// se cumplió. Cada aviso se crea una sola vez por mes y meta. Nunca bloquea
// la operación principal: si la tabla goal_plans o notifications aún no
// existe (falta correr el SQL), no pasa nada y la app sigue funcionando.
// Latencia (punto 3): getOverview pasa los planes, las metas y los
// movimientos de fondo ya leídos; la función devuelve los planes con su
// estado actualizado en memoria (espejo de cada UPDATE), para que el
// llamador no tenga que releerlos. Sin precarga se comporta como antes.
async function checkGoalPlanAlerts(ctx: Ctx, householdId: number, preloaded?: { plans: (typeof schema.goalPlans.$inferSelect)[]; goals: (typeof schema.goals.$inferSelect)[]; fundMovs: (typeof schema.fundMovements.$inferSelect)[] }): Promise<(typeof schema.goalPlans.$inferSelect)[] | undefined> {
  try {
    const db = ctx.db;
    // Paso 3 de los dos seguros: con Metas apagado no se crean avisos de
    // planes de ahorro (getOverview llama aquí en cada carga).
    if (await isModuleDisabled(db, "metas")) return preloaded?.plans;
    const plans = preloaded?.plans ?? await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, householdId));
    if (plans.length === 0) return plans;
    const goals = preloaded?.goals ?? await db.select().from(schema.goals).where(eq(schema.goals.householdId, householdId));
    const fundMovs = preloaded?.fundMovs ?? await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.householdId, householdId));
    const now = new Date();
    const curMonth = ymOf(now);
    const day = now.getDate();
    for (const plan of plans) {
      const goal = goals.find(g => g.id === plan.goalId);
      if (!goal || plan.status === "cancelado") continue;
      const saved = goal.savedAmount;
      // (d) Meta cumplida: una sola vez; al crearla, el plan queda "cumplido".
      if (saved >= goal.targetAmount && plan.status !== "cumplido") {
        if (!(await planNotifExists(ctx, householdId, "meta_cumplida", plan.startMonth, goal.name))) {
          await notifyHousehold(ctx, householdId, { type: "meta_cumplida", title: "Meta cumplida", body: `La meta ${goal.name} llegó a ${moneyShort(goal.targetAmount)}. Ya puede usar ese ahorro.`, amount: goal.targetAmount, target: "metas" });
        }
        await db.update(schema.goalPlans).set({ status: "cumplido" }).where(eq(schema.goalPlans.id, plan.id));
        plan.status = "cumplido";
        continue;
      }
      if (plan.status === "cumplido") continue;
      // Aportes netos del fondo por mes (aportes menos retiros). El «Saldo
      // inicial de la meta» SÍ cuenta como aporte del mes (M02,
      // 2026-12-09; ver contributedThisMonth en getOverview): es dinero
      // que salió de la cuenta el día que se creó el plan.
      const byMonth = new Map<string, number>();
      for (const fm of fundMovs) {
        if (fm.fundId !== plan.fundId) continue;
        const ym = fm.date.slice(0, 7);
        byMonth.set(ym, (byMonth.get(ym) ?? 0) + (fm.type === "contribution" ? fm.amount : -fm.amount));
      }
      const monthly = plan.monthlyAmount;
      // (b) Meses pasados sin aportar: un aviso por mes y meta.
      for (let k = monthDiff(plan.startMonth, curMonth) - 1; k >= 0; k--) {
        const ym = ymAdd(plan.startMonth, k);
        if ((byMonth.get(ym) ?? 0) < monthly) {
          const label = monthLabelEs(ym);
          if (!(await planNotifExists(ctx, householdId, "plan_mes_sin_aporte", ym, goal.name))) {
            await notifyHousehold(ctx, householdId, { type: "plan_mes_sin_aporte", title: "Aportación pendiente", body: `No se registró la aportación de ${label} para la meta ${goal.name}. Aporte ${moneyShort(monthly)} para ponerse al corriente.`, amount: monthly, target: "metas" });
          }
        }
      }
      // (a) Se acerca la fecha de la aportación de este mes: 3 días antes o el mismo día.
      const thisMonth = byMonth.get(curMonth) ?? 0;
      if (thisMonth < monthly && day >= Math.max(1, plan.dueDay - 3) && day <= plan.dueDay) {
        if (!(await planNotifExists(ctx, householdId, "plan_aporte", curMonth, goal.name))) {
          const falta = Math.round((monthly - thisMonth) * 100) / 100;
          await notifyHousehold(ctx, householdId, { type: "plan_aporte", title: "Aportación de la meta", body: `La aportación de ${monthLabelEs(curMonth)} para la meta ${goal.name} es de ${moneyShort(monthly)}. Faltan ${moneyShort(falta)} y toca el día ${plan.dueDay}.`, amount: monthly, target: "metas" });
        }
      }
      // (c) Plan en riesgo: con el ritmo actual, la meta se cumpliría después de la fecha objetivo.
      if (goal.targetDate) {
        const monthsSinceStart = Math.max(1, monthDiff(plan.startMonth, curMonth) + 1);
        const pace = saved / monthsSinceStart;
        if (pace > 0 && saved < goal.targetAmount) {
          const remainingMonths = Math.ceil((goal.targetAmount - saved) / pace);
          const projectedYm = ymAdd(curMonth, remainingMonths);
          const targetYm = goal.targetDate.slice(0, 7);
          if (projectedYm > targetYm) {
            if (!(await planNotifExists(ctx, householdId, "plan_en_riesgo", ymAdd(curMonth, -1), goal.name))) {
              await notifyHousehold(ctx, householdId, { type: "plan_en_riesgo", title: "Plan de ahorro en riesgo", body: `Con el ritmo actual, la meta ${goal.name} se cumpliría después de ${monthLabelEs(targetYm)}. Aporte más o revise el plan.`, amount: monthly, target: "metas" });
              await db.update(schema.goalPlans).set({ status: "en_riesgo" }).where(eq(schema.goalPlans.id, plan.id));
              plan.status = "en_riesgo";
            }
          } else if (plan.status === "en_riesgo") {
            await db.update(schema.goalPlans).set({ status: "aceptado" }).where(eq(schema.goalPlans.id, plan.id));
            plan.status = "aceptado";
          }
        }
      }
    }
    // Cerca de fin de mes, si se gastó menos de lo planeado, se propone
    // mover el sobrante al fondo de la meta. También se avisa antes de
    // mover nada y solo se aplica si el usuario lo acepta en Metas.
    await maybeAutoProposeSobrante(ctx, householdId, plans);
    return plans;
  } catch { /* los avisos nunca bloquean la operación principal */ return preloaded?.plans; }
}
// El avance de la meta es el saldo de su fondo: después de cada aporte o
// retiro al fondo del plan, el ahorro de la meta se pone igual al saldo.
async function syncGoalSavedFromFund(ctx: Ctx, householdId: number, fundId: number) {
  try {
    const db = ctx.db;
    const plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, householdId));
    const plan = plans.find(p => p.fundId === fundId);
    if (!plan) return;
    const movs = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.fundId, fundId));
    const balance = Math.round(movs.reduce((s, m) => s + (m.type === "contribution" ? m.amount : -m.amount), 0) * 100) / 100;
    await db.update(schema.goals).set({ savedAmount: Math.max(0, balance) }).where(eq(schema.goals.id, plan.goalId));
  } catch { /* la sincronización nunca bloquea el aporte */ }
}

// ---- Ajuste automático de gastos para llegar a la meta ----
// Cuando una categoría se pasa de su presupuesto del mes, el ajuste toma el
// excedente de otras categorías con margen (las de mayor holgura primero),
// para que la aportación a la meta casi no cambie. Si la aportación tiene
// que cambiar, cambia poco y repartida en los meses que quedan del plan, no
// de golpe. Al final todo queda cubierto: gastos fijos, presupuestos y la
// aportación; si no alcanza, se propone alargar el plazo de la meta en vez
// de dejar algo sin cubrir. Si un mes se gasta menos, el sobrante queda
// como propuesta aparte para moverlo al fondo de la meta. Nada de esto
// mueve dinero: solo calcula. La propuesta se guarda y se avisa con la
// campanita ANTES de mover nada, y solo se aplica si el usuario la acepta
// (y puede cambiar de dónde se recorta).
type AdjustmentCut = { budgetId: number; categoryId: number; name: string; slack: number; cut: number; newBudget: number };
// Fila «sin presupuesto»: una categoría de gasto sin presupuesto este mes
// que sí gastó. Lleva su gasto real del mes, su promedio de los 3 meses
// completos anteriores y su límite sugerido (máx(total, promedio),
// redondeado a la centena), para poder recomendar bajar al promedio y
// crearle su presupuesto desde el panel.
type NoBudgetRow = { categoryId: number; name: string; spent: number; avg3: number; suggested: number };
type AdjustmentComputation = {
  goalId: number; goalName: string; month: string;
  overruns: { budgetId: number; categoryId: number; name: string; budget: number; spent: number; over: number }[];
  totalOver: number;
  cuts: AdjustmentCut[];
  totalCut: number;
  uncovered: number;
  income: number; fixedCommitments: number; budgetsTotal: number; adjustedBudgetsTotal: number;
  monthlyAmount: number; monthsLeft: number;
  newMonthlyAmount: number; monthlyDelta: number;
  extendedMonths: number;
  affordable: number;
  coversAll: boolean;
  surplus: { budgetId: number; categoryId: number; name: string; slack: number }[];
  totalSurplus: number;
  noBudget: NoBudgetRow[];
  noBudgetTotal: number;
  noBudgetSavings: number;
};
type AdjustmentBase = {
  goalId: number; goalName: string; month: string;
  overruns: { budgetId: number; categoryId: number; name: string; budget: number; spent: number; over: number }[];
  totalOver: number;
  slacks: { budgetId: number; categoryId: number; name: string; budget: number; spent: number; slack: number }[];
  income: number; fixedCommitments: number; budgetsTotal: number;
  monthlyAmount: number; monthsLeft: number; remaining: number;
  planId: number; startMonth: string;
  noBudget: NoBudgetRow[];
  noBudgetTotal: number;
  noBudgetSavings: number;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
// Carga los números del mes en curso para una meta con plan: presupuestos
// contra gasto real (con la misma regla de visibilidad que los avisos de
// presupuesto), ingreso y compromisos fijos. Devuelve null si la meta no
// tiene plan aceptado o si ya está completa.
async function loadAdjustmentBase(ctx: Ctx, householdId: number, goalId: number): Promise<AdjustmentBase | null> {
  const db = ctx.db;
  const plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, householdId));
  const plan = plans.find(p => p.goalId === goalId && (p.status === "aceptado" || p.status === "en_riesgo"));
  if (!plan) return null;
  const goals = await db.select().from(schema.goals).where(eq(schema.goals.id, goalId)).limit(1);
  const goal = goals[0];
  if (!goal) return null;
  const remaining = round2(goal.targetAmount - goal.savedAmount);
  if (remaining <= 0) return null;
  const now = new Date();
  const curYm = ymOf(now);
  const budgets = await db.select().from(schema.budgets).where(eq(schema.budgets.householdId, householdId));
  const movs = await db.select().from(schema.movements).where(eq(schema.movements.householdId, householdId));
  const reversedIds = new Set(movs.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
  const active = movs.filter(m => m.reversalOfId == null && !reversedIds.has(m.id));
  const isExpense = (m: { type: string }) => m.type === "expense" || m.type === "debt_payment";
  const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, householdId));
  const catName = (id: number) => cats.find(c => c.id === id)?.name ?? "Sin categoría";
  const monthBudgets = budgets.filter(b => b.month === curYm);
  // El gastado de cada presupuesto usa la misma regla que el tablero
  // (2026-11-24): un gasto cuenta como máximo en un presupuesto (reclamo
  // por subcategoría y asignación explícita), para que el ajuste no
  // recorte dos veces el mismo gasto ni lo cuente en dos presupuestos.
  const mvBudgetIdsA = await readMovementBudgetIds(db, householdId);
  const activeA = active.map(m => ({ ...m, budgetId: mvBudgetIdsA.get(m.id) ?? null }));
  const extrasA = await readBudgetExtras(db, householdId);
  const startsA = await readBudgetStartDates(db, householdId);
  const calcBudgetsA: BudgetCalc[] = monthBudgets.map(b => ({ id: b.id, categoryId: b.categoryId, month: b.month, ...(extrasA.get(b.id) ?? { subcategory: null, includePrior: true, createdAt: null }), startDate: startsA.get(b.id) ?? null }));
  const spentsA = computeBudgetSpents(activeA, calcBudgetsA);
  const spentFor = (b: { id: number }) => spentsA.get(b.id) ?? 0;
  const overruns = monthBudgets.map(b => { const spent = spentFor(b); return { budgetId: b.id, categoryId: b.categoryId, name: catName(b.categoryId), budget: b.amount, spent, over: round2(spent - b.amount) }; }).filter(r => r.over > 0).sort((a, b) => b.over - a.over);
  const totalOver = round2(overruns.reduce((s, r) => s + r.over, 0));
  const slacks = monthBudgets.map(b => { const spent = spentFor(b); return { budgetId: b.id, categoryId: b.categoryId, name: catName(b.categoryId), budget: b.amount, spent, slack: round2(b.amount - spent) }; }).filter(s => s.slack > 0).sort((a, b) => b.slack - a.slack);
  const profiles = await householdMemberProfiles(db, householdId);
  const adults = profiles.filter(p => p.kind === "adult");
  const incomeProfiles = adults.reduce((s, p) => s + p.monthlyIncome, 0);
  const fixedCommitments = adults.reduce((s, p) => s + p.fixedCommitments, 0);
  const fullMonths: string[] = [];
  for (let k = 3; k >= 1; k--) fullMonths.push(ymAdd(curYm, -k));
  const avgIncomeMovs = Math.round(fullMonths.reduce((s, ym) => s + active.filter(m => m.date.startsWith(ym) && m.type === "income").reduce((t, m) => t + m.amount, 0), 0) / fullMonths.length * 100) / 100;
  const income = incomeProfiles > 0 ? round2(incomeProfiles) : avgIncomeMovs;
  const budgetsTotal = round2(monthBudgets.reduce((s, b) => s + b.amount, 0));
  const monthsElapsed = Math.max(0, monthDiff(plan.startMonth, curYm));
  const monthsLeft = Math.max(1, plan.months - monthsElapsed);
  // Categorías SIN presupuesto este mes que sí gastaron: hoy no aparecen
  // ni en excedentes ni en sobrantes, así que el panel dice «ninguna
  // categoría se pasó» aunque una pese $3,200, y `affordable` ignora su
  // gasto real y sobreestima lo que la meta puede tomar (la fórmula de
  // Rebe usa el gasto real: «Te queda del mes» = ingresos − gastos −
  // apartado). Se listan por total del mes desc., con su promedio de 3
  // meses y su límite sugerido (máx(total, promedio), a la centena).
  const budgetedCatIds = new Set(monthBudgets.map((b) => b.categoryId));
  const noBudget: NoBudgetRow[] = cats
    .filter((c) => c.kind === "expense" && !budgetedCatIds.has(c.id))
    .map((c) => {
      const spent = round2(active.filter((m) => m.categoryId === c.id && m.date.startsWith(curYm) && isExpense(m)).reduce((s, m) => s + m.amount, 0));
      const prevTotals = fullMonths.map((ym) => active.filter((m) => m.categoryId === c.id && m.date.startsWith(ym) && isExpense(m)).reduce((s, m) => s + m.amount, 0));
      const withData = prevTotals.filter((t) => t > 0);
      const avg3 = withData.length > 0 ? round2(withData.reduce((s, t) => s + t, 0) / withData.length) : 0;
      const suggested = Math.ceil(Math.max(spent, avg3) / 100) * 100;
      return { categoryId: c.id, name: catName(c.id), spent, avg3, suggested };
    })
    .filter((r) => r.spent > 0)
    .sort((a, b) => b.spent - a.spent);
  const noBudgetTotal = round2(noBudget.reduce((s, r) => s + r.spent, 0));
  // Lo que se liberaría para la meta si cada categoría sin presupuesto
  // bajara a su promedio de 3 meses.
  const noBudgetSavings = round2(noBudget.reduce((s, r) => s + Math.max(0, round2(r.spent - r.avg3)), 0));
  return { goalId, goalName: goal.name, month: curYm, overruns, totalOver, slacks, income, fixedCommitments, budgetsTotal, monthlyAmount: plan.monthlyAmount, monthsLeft, remaining, planId: plan.id, startMonth: plan.startMonth, noBudget, noBudgetTotal, noBudgetSavings };
}
// Con unos recortes dados, calcula el resto: lo que falta por cubrir, lo
// máximo que se puede aportar al mes sin dejar nada sin cubrir, si la
// aportación cambia (poco y repartida en los meses que quedan) y si hay que
// alargar el plazo. Puro cálculo, sin escribir nada.
function deriveAdjustment(base: AdjustmentBase, cuts: AdjustmentCut[]): AdjustmentComputation {
  const totalCut = round2(cuts.reduce((s, c) => s + c.cut, 0));
  const uncovered = round2(base.totalOver - totalCut);
  const adjustedBudgetsTotal = round2(base.budgetsTotal - totalCut);
  // Lo que se puede aportar al mes sin dejar nada sin cubrir: el gasto
  // real de las categorías sin presupuesto también se descuenta (antes se
  // ignoraba y `affordable` sobreestimaba lo que la meta puede tomar).
  const affordable = Math.max(0, round2(base.income - base.fixedCommitments - adjustedBudgetsTotal - base.noBudgetTotal));
  const surplus = base.slacks.map(s => ({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, slack: round2(s.slack - (cuts.find(c => c.budgetId === s.budgetId)?.cut ?? 0)) })).filter(s => s.slack > 0);
  const totalSurplus = round2(surplus.reduce((s, x) => s + x.slack, 0));
  // Lo que falta por cubrir se reparte en los meses que quedan: la
  // aportación sube poco, no de golpe.
  let newMonthlyAmount = base.monthlyAmount;
  let extendedMonths = 0;
  if (uncovered > 0) newMonthlyAmount = Math.ceil((base.remaining + uncovered) / base.monthsLeft);
  let coversAll = newMonthlyAmount <= affordable;
  if (!coversAll && affordable > 0) {
    // Alargar el plazo: con lo que se puede aportar al mes, ¿en cuántos
    // meses se llega? La aportación baja a lo que cabe en el mes.
    extendedMonths = Math.max(base.monthsLeft, Math.ceil((base.remaining + uncovered) / affordable));
    newMonthlyAmount = Math.ceil((base.remaining + uncovered) / extendedMonths);
    coversAll = newMonthlyAmount <= affordable;
  }
  const monthlyDelta = round2(newMonthlyAmount - base.monthlyAmount);
  return { goalId: base.goalId, goalName: base.goalName, month: base.month, overruns: base.overruns, totalOver: base.totalOver, cuts, totalCut, uncovered, income: base.income, fixedCommitments: base.fixedCommitments, budgetsTotal: base.budgetsTotal, adjustedBudgetsTotal, monthlyAmount: base.monthlyAmount, monthsLeft: base.monthsLeft, newMonthlyAmount, monthlyDelta, extendedMonths, affordable, coversAll, surplus, totalSurplus, noBudget: base.noBudget, noBudgetTotal: base.noBudgetTotal, noBudgetSavings: base.noBudgetSavings };
}
async function computeSpendingAdjustment(ctx: Ctx, householdId: number, goalId: number): Promise<AdjustmentComputation | null> {
  const base = await loadAdjustmentBase(ctx, householdId, goalId);
  if (!base) return null;
  // Recortes por defecto: de la categoría con más margen primero; el
  // presupuesto nuevo nunca baja de lo ya gastado.
  const cuts: AdjustmentCut[] = [];
  let remainingOver = base.totalOver;
  for (const s of base.slacks) {
    if (remainingOver <= 0) break;
    const cut = Math.min(s.slack, remainingOver);
    cuts.push({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, slack: s.slack, cut: round2(cut), newBudget: round2(s.budget - cut) });
    remainingOver = round2(remainingOver - cut);
  }
  return deriveAdjustment(base, cuts);
}
function adjustmentNote(comp: AdjustmentComputation, kind: "recorte" | "sobrante"): string {
  if (kind === "sobrante") return `Sobrante del mes en ${comp.surplus.map(s => s.name).join(", ")}.`;
  if (!comp.coversAll) return `No alcanza para cubrir todo: faltan ${moneyShort(comp.uncovered)} aun con los recortes. Se propone alargar el plazo de la meta.`;
  if (comp.extendedMonths > 0) return `El plazo de la meta se alarga a ${comp.extendedMonths} meses para que todo quede cubierto.`;
  if (comp.monthlyDelta > 0) return `La aportación sube ${moneyShort(comp.monthlyDelta)} al mes, repartida en los ${comp.monthsLeft} meses que quedan.`;
  return "La aportación a la meta no cambia.";
}
function adjustmentCutsJson(comp: AdjustmentComputation, kind: "recorte" | "sobrante"): string {
  return JSON.stringify(kind === "recorte"
    ? comp.cuts.map(c => ({ budgetId: c.budgetId, categoryId: c.categoryId, name: c.name, amount: c.cut, newBudget: c.newBudget }))
    : comp.surplus.map(s => ({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, amount: s.slack })));
}
// Aviso claro del ajuste, ANTES de mover nada: cuánto se pasó, de qué
// categorías se recorta y cuánto de cada una, qué se mantiene igual (la
// aportación a la meta) y qué pasa si no se acepta.
async function notifyAdjustmentProposal(ctx: Ctx, householdId: number, comp: AdjustmentComputation, kind: "recorte" | "sobrante") {
  if (kind === "recorte") {
    const cutsText = comp.cuts.map(c => `${moneyShort(c.cut)} de ${c.name}`).join(", ");
    const aporteText = comp.extendedMonths > 0
      ? `Su aportación a la meta cambia a ${moneyShort(comp.newMonthlyAmount)} al mes y el plazo se alarga a ${comp.extendedMonths} meses.`
      : comp.monthlyDelta > 0
        ? `Su aportación a la meta sube a ${moneyShort(comp.newMonthlyAmount)} al mes.`
        : `Su aportación a la meta sigue igual: ${moneyShort(comp.monthlyAmount)} al mes.`;
    const cubreText = comp.coversAll
      ? "Con este ajuste, sus gastos fijos, sus presupuestos y su aportación quedan cubiertos."
      : "Aun con este ajuste no alcanza para cubrir todo: se propone alargar el plazo de la meta.";
    await notifyHousehold(ctx, householdId, { type: "ajuste_gasto", title: "Ajuste de gastos propuesto", body: `En ${monthLabelEs(comp.month)}, ${comp.overruns[0]?.name ?? "una categoría"} se pasó ${moneyShort(comp.totalOver)} de su presupuesto. Para llegar a su meta ${comp.goalName} sin gastar de más, se propone recortar ${cutsText}. ${aporteText} ${cubreText} Nada se mueve sin que usted lo acepte: revise el ajuste en Metas. Si no lo acepta, la meta se atrasará.`, amount: comp.totalOver, target: "metas" });
  } else {
    const parts = comp.surplus.map(s => `${moneyShort(s.slack)} de ${s.name}`).join(", ");
    await notifyHousehold(ctx, householdId, { type: "ajuste_sobrante", title: "Sobrante para su meta", body: `Este mes gastó menos de lo planeado: sobran ${parts}. Puede mover ${moneyShort(comp.totalSurplus)} al fondo de su meta ${comp.goalName} para llegar antes. Nada se mueve sin que usted lo acepte: revise el ajuste en Metas.`, amount: comp.totalSurplus, target: "metas" });
  }
}
// Guarda (o actualiza) la propuesta pendiente de una meta y un mes. Si ya
// hay una propuesta pendiente, se actualizan los números en silencio, sin
// avisar de nuevo: el aviso ya existe y los números nuevos se ven en Metas.
// Si el usuario ya la rechazó este mes, no se vuelve a proponer solo
// (allowAfterRejection solo lo usa la propuesta manual). Nunca bloquea la
// operación principal: si la tabla aún no existe, devuelve null.
async function saveAdjustmentProposal(ctx: Ctx, householdId: number, comp: AdjustmentComputation, kind: "recorte" | "sobrante", notify: boolean, allowAfterRejection = false): Promise<number | null> {
  try {
    const db = ctx.db;
    const existing = await db.select().from(schema.spendingAdjustments).where(and(eq(schema.spendingAdjustments.householdId, householdId), eq(schema.spendingAdjustments.goalId, comp.goalId), eq(schema.spendingAdjustments.month, comp.month), eq(schema.spendingAdjustments.kind, kind)));
    const pending = existing.find(e => e.status === "propuesto");
    const values = {
      overCategoryId: kind === "recorte" ? (comp.overruns[0]?.categoryId ?? null) : (comp.surplus[0]?.categoryId ?? null),
      overCategoryName: kind === "recorte" ? (comp.overruns[0]?.name ?? "") : (comp.surplus[0]?.name ?? ""),
      overAmount: kind === "recorte" ? comp.totalOver : comp.totalSurplus,
      cuts: adjustmentCutsJson(comp, kind),
      newMonthlyAmount: kind === "recorte" ? comp.newMonthlyAmount : null,
      newMonths: kind === "recorte" && comp.extendedMonths > 0 ? comp.extendedMonths : null,
      extendedMonths: kind === "recorte" ? comp.extendedMonths : 0,
      coversAll: comp.coversAll ? 1 : 0,
      note: adjustmentNote(comp, kind),
    };
    if (pending) {
      await db.update(schema.spendingAdjustments).set(values).where(eq(schema.spendingAdjustments.id, pending.id));
      return pending.id;
    }
    if (existing.some(e => e.status === "rechazado") && !allowAfterRejection) return null;
    const [row] = await db.insert(schema.spendingAdjustments).values({ householdId, goalId: comp.goalId, month: comp.month, kind, status: "propuesto", ...values }).returning({ id: schema.spendingAdjustments.id });
    if (row && notify) await notifyAdjustmentProposal(ctx, householdId, comp, kind);
    return row?.id ?? null;
  } catch { return null; }
}
// Cuando un gasto cruza un presupuesto, se propone el ajuste solo. Nunca
// bloquea el registro del gasto.
async function maybeAutoProposeRecorte(ctx: Ctx, householdId: number) {
  try {
    const plans = await ctx.db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, householdId));
    for (const plan of plans) {
      if (plan.status !== "aceptado" && plan.status !== "en_riesgo") continue;
      const comp = await computeSpendingAdjustment(ctx, householdId, plan.goalId);
      if (!comp || comp.totalOver <= 0) continue;
      await saveAdjustmentProposal(ctx, householdId, comp, "recorte", true, false);
    }
  } catch { /* el ajuste automático nunca bloquea el registro del gasto */ }
}
// Cerca de fin de mes, si se gastó menos de lo planeado y no hay excedente
// que cubrir, se propone mover el sobrante al fondo de la meta.
async function maybeAutoProposeSobrante(ctx: Ctx, householdId: number, preloadedPlans?: (typeof schema.goalPlans.$inferSelect)[]) {
  try {
    if (new Date().getDate() < 25) return;
    const plans = preloadedPlans ?? await ctx.db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, householdId));
    for (const plan of plans) {
      if (plan.status !== "aceptado" && plan.status !== "en_riesgo") continue;
      const comp = await computeSpendingAdjustment(ctx, householdId, plan.goalId);
      if (!comp || comp.totalOver > 0 || comp.totalSurplus < 100) continue;
      await saveAdjustmentProposal(ctx, householdId, comp, "sobrante", true, false);
    }
  } catch { /* el ajuste automático nunca bloquea nada */ }
}
type StoredCut = { budgetId?: number | null; categoryId?: number | null; name: string; amount: number; newBudget?: number | null };
function parseAdjustmentCuts(raw: string): StoredCut[] {
  try { const v = JSON.parse(raw) as StoredCut[]; return Array.isArray(v) ? v.filter(c => c && typeof c.amount === "number" && c.amount > 0) : []; } catch { return []; }
}

// ---- Invitaciones por correo con enlace directo ----
// El correo se envía desde el servidor con Resend (plan gratuito). Si
// RESEND_API_KEY no está configurada, no se envía nada y la acción devuelve
// emailSent=false con el enlace para copiarlo como respaldo: nunca se falla
// en silencio ni se promete un correo que no salió.
async function inviterDisplayName(ctx: Ctx, householdId: number | null): Promise<string> {
  try {
    if (householdId == null) return ctx.user.email.split("@")[0] || "SyncFinanzas";
    const profs = await ctx.db.select().from(schema.profiles).where(eq(schema.profiles.householdId, householdId));
    const mine = profs.find(p => p.userId === ctx.user.id) || profs.find(p => p.role === "admin");
    if (mine) return `${mine.name} ${mine.lastName || ""}`.trim();
  } catch { /* nombre de respaldo */ }
  return ctx.user.email.split("@")[0] || "SyncFinanzas";
}

// ---- Permisos de tanda (Tandas v3): los roles se cumplen en el servidor.
// El cliente oculta los botones que no corresponden al rol, pero la
// autoridad es el servidor: cada acción de tanda verifica el rol de quien
// la llama antes de tocar nada.
// Mapeo usuario → participante: el perfil del hogar (profiles.userId =
// ctx.user.id) y la fila de participante por correo (tandaParticipants.email
// = ctx.user.email); también cuentan los campos organizerProfileId /
// treasurerProfileId / substituteProfileId de la tanda. Un participante
// excluido por votación ya no puede actuar (salvo el administrador del
// hogar). En modo Personal el único usuario es administrador, así que nada
// cambia para él.
type TandaRole = "organizador" | "tesorero" | "suplente" | "participante";
const TANDA_ROLE_RANK: Record<TandaRole, number> = { organizador: 3, tesorero: 2, suplente: 2, participante: 1 };
type TandaAccess = { tanda: typeof schema.tandas.$inferSelect; isAdmin: boolean; rank: number; participantId: number | null; participantIds: number[]; profileId: number | null; isParticipant: boolean };
async function tandaAccess(ctx: Ctx, tandaId: number): Promise<TandaAccess> {
  const db = ctx.db;
  const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, tandaId)).limit(1);
  const td = tdRows[0];
  if (!td) throw new Error("Tanda no encontrada");
  if (ctx.householdId != null && ctx.householdId !== td.householdId) throw new Error("No pertenece a este hogar.");
  const isAdmin = ctx.userRole === "admin";
  const profs = await db.select().from(schema.profiles).where(and(eq(schema.profiles.householdId, td.householdId), eq(schema.profiles.userId, ctx.user.id)));
  const profileId = profs[0]?.id ?? null;
  const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, tandaId));
  const email = ctx.user.email.trim().toLowerCase();
  // Dos números por persona (2026-12-15): la persona puede tener dos
  // filas con el mismo correo (la principal con su rol y la segunda como
  // participante). El acceso resuelve TODAS sus filas activas: si una
  // está excluida y la otra no, sigue actuando por la activa; si ambas
  // están excluidas, sin acceso, como hoy. participantId queda como la
  // primera fila activa, por compatibilidad.
  const myRows = email.length > 0 ? parts.filter(p => (p.email || "").trim().toLowerCase() === email) : [];
  const activeRows = myRows.filter(p => p.excluded !== 1);
  const excluded = myRows.length > 0 && activeRows.length === 0;
  let rank = 0;
  let participantId: number | null = null;
  const participantIds = activeRows.map(p => p.id);
  if (!excluded) {
    if (activeRows.length > 0) { rank = Math.max(...activeRows.map(p => TANDA_ROLE_RANK[(p.role as TandaRole) || "participante"])); participantId = activeRows[0]!.id; }
    if (profileId != null) {
      // El organizador, tesorero o suplente designados al crear la tanda
      // conservan su rol aunque su fila de participante diga otra cosa.
      if (td.organizerProfileId === profileId) rank = Math.max(rank, 3);
      else if (td.treasurerProfileId === profileId) rank = Math.max(rank, 2);
      else if (td.substituteProfileId === profileId) rank = Math.max(rank, 2);
    }
  }
  return { tanda: td, isAdmin, rank, participantId, participantIds, profileId, isParticipant: participantId != null };
}
// Exige un nivel mínimo de rol en la tanda (3 organizador, 2 tesorero o
// suplente, 1 participante). El administrador del hogar siempre puede.
function requireTandaRank(acc: TandaAccess, minRank: number) {
  if (!acc.isAdmin && acc.rank < minRank) throw new Error("No tiene permiso para esta acción.");
}
function requireTandaParticipant(acc: TandaAccess) {
  if (!acc.isAdmin && !acc.isParticipant) throw new Error("No tiene permiso para esta acción.");
}
function requireTandaHousehold(acc: TandaAccess, householdId: number) {
  if (acc.tanda.householdId !== householdId) throw new Error("La tanda no pertenece a este hogar.");
}

// Rol RESUELTO de quien llama en la tanda (candado de pago 2026-11-26):
// la fila de participante por correo, o el perfil designado al crear la
// tanda — la misma resolución que resolvedParticipantRole. Solo el
// Organizador y el Tesorero verifican pagos; el Suplente tiene rango 2
// pero no verifica. Un participante excluido no verifica aunque su
// perfil esté designado.
async function callerTandaRole(ctx: Ctx, acc: TandaAccess): Promise<TandaRole> {
  const db = ctx.db;
  const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, acc.tanda.id));
  const email = ctx.user.email.trim().toLowerCase();
  const myRows = email.length > 0 ? parts.filter(p => (p.email || "").trim().toLowerCase() === email) : [];
  if (myRows.length > 0) {
    // Dos números por persona (2026-12-15): el rol resuelto es el mayor
    // entre sus filas activas (la segunda fila nace «participante», pero
    // el perfil designado la resuelve igual que a la principal).
    const active = myRows.filter(p => (p as unknown as { excluded?: number }).excluded !== 1);
    if (active.length === 0) return "participante";
    let best: TandaRole = "participante";
    for (const row of active) {
      const r = await resolvedParticipantRole(db, acc.tanda, row);
      if (TANDA_ROLE_RANK[r] > TANDA_ROLE_RANK[best]) best = r;
    }
    return best;
  }
  if (acc.profileId != null) {
    if (acc.tanda.organizerProfileId === acc.profileId) return "organizador";
    if (acc.tanda.treasurerProfileId === acc.profileId) return "tesorero";
    if (acc.tanda.substituteProfileId === acc.profileId) return "suplente";
  }
  return "participante";
}
function requireTandaVerifier(role: TandaRole) {
  if (role !== "organizador" && role !== "tesorero") throw new Error("Solo el Organizador y el Tesorero pueden verificar pagos.");
}
// Número fijo elegido para el sorteo (columna fixed_draw_order,
// supabase/add-tanda-fixed-draw-order.sql): se lee aparte con SQL directo
// y en silencio si la columna aún no existe — igual que proof_amount y
// mp_order_id. Sin la columna, nadie tiene número fijo y el sorteo
// revuelve a todos como hoy.
async function readFixedDrawOrders(db: Ctx["db"], householdId: number, tandaId?: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    // Con tandaId, solo esa tanda (la unicidad del número fijo es por
    // tanda: dos tandas distintas pueden tener el mismo número fijo).
    const res = (tandaId == null
      ? (await db.execute(sql`SELECT id, fixed_draw_order FROM tanda_participants WHERE household_id = ${householdId}`))
      : (await db.execute(sql`SELECT id, fixed_draw_order FROM tanda_participants WHERE tanda_id = ${tandaId}`))) as unknown as { rows?: { id: number; fixed_draw_order: number | null }[] } | { id: number; fixed_draw_order: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) if (row.fixed_draw_order != null) out.set(row.id, row.fixed_draw_order);
  } catch { /* columna aún no creada */ }
  return out;
}
async function writeFixedDrawOrder(db: Ctx["db"], participantId: number, number: number | null): Promise<void> {
  await db.execute(sql`UPDATE tanda_participants SET fixed_draw_order = ${number} WHERE id = ${participantId}`);
}
// Importancia 1–5 de cada tanda (columna tandas.importance,
// supabase/add-tanda-importance.sql): se lee aparte con SQL directo y en
// silencio si la columna aún no existe — igual que fixed_draw_order. Sin
// la columna, todas las tandas quedan en 3 y nada se fija arriba de Inicio.
async function readTandaImportances(db: Ctx["db"], householdId: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const res = (await db.execute(sql`SELECT id, importance FROM tandas WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; importance: number | null }[] } | { id: number; importance: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) if (row.importance != null) out.set(row.id, row.importance);
  } catch { /* columna aún no creada */ }
  return out;
}
// Creador de cada partida de patrimonio (columna created_by_profile_id,
// supabase/add-patrimony-created-by.sql): se lee aparte con SQL directo
// y en silencio si la columna aún no existe — igual que fixed_draw_order.
// Sin la columna, nadie figura como creador y solo el admin puede borrar
// (el candado se cierra del lado seguro).
async function readPatrimonyCreators(db: Ctx["db"], householdId: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const res = (await db.execute(sql`SELECT id, created_by_profile_id FROM patrimony_items WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; created_by_profile_id: number | null }[] } | { id: number; created_by_profile_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) if (row.created_by_profile_id != null) out.set(row.id, row.created_by_profile_id);
  } catch { /* columna aún no creada */ }
  return out;
}
// Creador de cada regla de auto-categorización (columna
// created_by_profile_id, supabase/add-category-rule-created-by.sql):
// se lee aparte con SQL directo y en silencio si la columna aún no
// existe — igual que el creador de patrimonio. Sin la columna, nadie
// figura como creador y solo el admin puede borrar (el candado se
// cierra del lado seguro).
async function readRuleCreators(db: Ctx["db"], householdId: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const res = (await db.execute(sql`SELECT id, created_by_profile_id FROM category_rules WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; created_by_profile_id: number | null }[] } | { id: number; created_by_profile_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) if (row.created_by_profile_id != null) out.set(row.id, row.created_by_profile_id);
  } catch { /* columna aún no creada */ }
  return out;
}
// ---- Arreglos de tandas 2026-11-26 (multas, exclusión, tarjeta) ----
// Columnas nuevas (supabase/add-tanda-multas-exclusion.sql), leídas con
// SQL directo y en silencio si aún no existen — mismo patrón que
// fixed_draw_order y proof_amount. Sin las columnas, la vista se comporta
// como antes (tanda ordinaria, sin comprobante de multa ni destino de
// turno); las escrituras nuevas fallan con el error de la base, por eso
// el SQL va antes del despliegue.
// Tipo de tanda: 'ordinaria' (sin multas) o 'compartamos' (grupo formal,
// con multas). Las tandas que ya existen quedan como ordinarias.
async function readTandaKinds(db: Ctx["db"], householdId: number): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  try {
    const res = (await db.execute(sql`SELECT id, kind FROM tandas WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; kind: string | null }[] } | { id: number; kind: string | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) if (row.kind != null) out.set(row.id, row.kind);
  } catch { /* columna aún no creada */ }
  return out;
}
async function writeTandaKind(db: Ctx["db"], tandaId: number, kind: string): Promise<void> {
  await db.execute(sql`UPDATE tandas SET kind = ${kind} WHERE id = ${tandaId}`);
}
// Destino del turno de un excluido por participante: número extra que
// cubre (reasignación, D1b) o a quién reemplaza (D1a).
async function readParticipantExtras(db: Ctx["db"], householdId: number): Promise<Map<number, { extraDrawOrder: number | null; replacesParticipantId: number | null }>> {
  const out = new Map<number, { extraDrawOrder: number | null; replacesParticipantId: number | null }>();
  try {
    const res = (await db.execute(sql`SELECT id, extra_draw_order, replaces_participant_id FROM tanda_participants WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; extra_draw_order: number | null; replaces_participant_id: number | null }[] } | { id: number; extra_draw_order: number | null; replaces_participant_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) out.set(row.id, { extraDrawOrder: row.extra_draw_order ?? null, replacesParticipantId: row.replaces_participant_id ?? null });
  } catch { /* columnas aún no creadas */ }
  return out;
}
// Receptor de un periodo de tanda: misma resolución que el calendario de
// assembleTandaView (manda el turno extra por reasignación; si no, el
// drawOrder del participante activo, nunca el excluido). Lo usan los
// candados de pago de la regla «pagas 5, recibes 5» (2026-12-11): en su
// propio periodo el receptor NO paga.
function receiverIdOfPeriod(
  parts: { id: number; drawOrder?: number | null; excluded?: number }[],
  extras: Map<number, { extraDrawOrder: number | null; replacesParticipantId: number | null }>,
  quincenaIndex: number,
): number | null {
  const extra = parts.find((x) => (extras.get(x.id)?.extraDrawOrder ?? null) === quincenaIndex + 1);
  if (extra) return extra.id;
  const holder = [...parts].sort((a, b) => (a.drawOrder ?? 999) - (b.drawOrder ?? 999)).find((x) => x.drawOrder === quincenaIndex + 1);
  if (holder && holder.excluded !== 1) return holder.id;
  return null;
}
// Comprobante y verificación de una multa (candado espejo del de pagos).
async function readFineProofs(db: Ctx["db"], householdId: number): Promise<Map<number, { proofBlobKey: string | null; verified: number; fundEntryId: number | null }>> {
  const out = new Map<number, { proofBlobKey: string | null; verified: number; fundEntryId: number | null }>();
  try {
    const res = (await db.execute(sql`SELECT id, proof_blob_key, verified, fund_entry_id FROM tanda_fines WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; proof_blob_key: string | null; verified: number | null; fund_entry_id: number | null }[] } | { id: number; proof_blob_key: string | null; verified: number | null; fund_entry_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) out.set(row.id, { proofBlobKey: row.proof_blob_key ?? null, verified: row.verified ?? 0, fundEntryId: row.fund_entry_id ?? null });
  } catch { /* columnas aún no creadas */ }
  return out;
}
// Fotos del comprobante de un pago de tanda (hasta 3, tabla
// supabase/add-tanda-payment-proofs.sql): una fila por foto, con el
// importe leído de esa foto (null si no se leyó) y su posición. Se lee
// aparte con SQL directo y en silencio si la tabla aún no existe — igual
// que proof_amount y fixed_draw_order. Sin la tabla, la vista solo trae
// la primera foto (proof_blob_key) y la suma (proof_amount).
async function readTandaProofSets(db: Ctx["db"], householdId: number): Promise<Map<number, { keys: string[]; amounts: (number | null)[] }>> {
  const out = new Map<number, { keys: string[]; amounts: (number | null)[] }>();
  try {
    const res = (await db.execute(sql`SELECT p.tanda_payment_id AS pid, p.blob_key, p.amount, p.position FROM tanda_payment_proofs p JOIN tanda_payments tp ON tp.id = p.tanda_payment_id WHERE tp.household_id = ${householdId} ORDER BY p.tanda_payment_id, p.position`)) as unknown as { rows?: { pid: number; blob_key: string; amount: number | null; position: number | null }[] } | { pid: number; blob_key: string; amount: number | null; position: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) {
      const cur = out.get(row.pid) ?? { keys: [], amounts: [] };
      cur.keys.push(row.blob_key);
      cur.amounts.push(typeof row.amount === "number" ? row.amount : null);
      out.set(row.pid, cur);
    }
  } catch { /* tabla aún no creada */ }
  return out;
}
async function readFineExtra(db: Ctx["db"], fineId: number): Promise<{ proofBlobKey: string | null; verified: number; fundEntryId: number | null } | null> {
  try {
    const res = (await db.execute(sql`SELECT proof_blob_key, verified, fund_entry_id FROM tanda_fines WHERE id = ${fineId}`)) as unknown as { rows?: { proof_blob_key: string | null; verified: number | null; fund_entry_id: number | null }[] } | { proof_blob_key: string | null; verified: number | null; fund_entry_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    const row = rows[0];
    if (!row) return null;
    return { proofBlobKey: row.proof_blob_key ?? null, verified: row.verified ?? 0, fundEntryId: row.fund_entry_id ?? null };
  } catch { /* columnas aún no creadas */ return null; }
}
// Quién verificó un pago de tanda y cuándo (columnas
// verified_by_profile_id / verified_at,
// supabase/add-tanda-payment-verified-by.sql): se lee aparte con SQL
// directo y en silencio si las columnas aún no existen — igual que
// proof_amount y fixed_draw_order. Sin las columnas, la tarjeta muestra
// «Verificado por: No registrado» y la fecha de pago.
async function readPaymentVerifiedBy(db: Ctx["db"], householdId: number): Promise<Map<number, { by: number | null; at: string | null }>> {
  const out = new Map<number, { by: number | null; at: string | null }>();
  try {
    const res = (await db.execute(sql`SELECT id, verified_by_profile_id, verified_at FROM tanda_payments WHERE household_id = ${householdId}`)) as unknown as { rows?: { id: number; verified_by_profile_id: number | null; verified_at: string | null }[] } | { id: number; verified_by_profile_id: number | null; verified_at: string | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) out.set(row.id, { by: row.verified_by_profile_id ?? null, at: row.verified_at ?? null });
  } catch { /* columnas aún no creadas */ }
  return out;
}
// Identidad por id de quien votó una exclusión (no por nombre).
async function readVoteIdentities(db: Ctx["db"], tandaId: number): Promise<Map<number, { voterParticipantId: number | null; voterUserId: string | null }>> {
  const out = new Map<number, { voterParticipantId: number | null; voterUserId: string | null }>();
  try {
    const res = (await db.execute(sql`SELECT id, voter_participant_id, voter_user_id FROM tanda_votes WHERE tanda_id = ${tandaId}`)) as unknown as { rows?: { id: number; voter_participant_id: number | null; voter_user_id: string | null }[] } | { id: number; voter_participant_id: number | null; voter_user_id: string | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    for (const row of rows) out.set(row.id, { voterParticipantId: row.voter_participant_id ?? null, voterUserId: row.voter_user_id ?? null });
  } catch { /* columnas aún no creadas */ }
  return out;
}
// Guarda un comprobante de multa: mismo formato, prefijo y límite que el
// comprobante de pago del candado (JPG/PNG/WebP, ~12 MB, tanda-proofs/).
async function storeTandaProof(ctx: Ctx, householdId: number, proof: { dataBase64: string; mimeType: string }): Promise<string> {
  if (proof.dataBase64.length > 16_000_000) throw new Error("El comprobante es demasiado grande (máximo aproximado de 12 MB).");
  const okTypes = ["image/jpeg", "image/png", "image/webp"];
  if (!okTypes.includes(proof.mimeType)) throw new Error("El comprobante debe ser JPG, PNG o WebP.");
  const key = `tanda-proofs/${householdId}/${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  const bytes = Buffer.from(proof.dataBase64, "base64");
  await ctx.blobs.put(key, bytes, { contentType: proof.mimeType });
  return key;
}
// Pendiente que debe cubrir cada reemplazo (D1a): $1,000 por cada periodo
// vencido que ni el excluido ni su reemplazo han pagado. Las multas del
// excluido NO entran aquí (D4: siguen siendo deuda del excluido).
// Devuelve un mapa participantId → pendiente (solo reemplazos).
function replacementPendingMap(
  td: { startDate: string; cadenceDays?: number | null; participantCount: number; amountPerQuincena: number },
  parts: { id: number; drawOrder?: number | null }[],
  paysForTanda: { participantId: number; quincenaIndex: number; status: string }[],
  extras: Map<number, { extraDrawOrder: number | null; replacesParticipantId: number | null }>,
  todayStr: string,
): Map<number, number> {
  const out = new Map<number, number>();
  const cadence = td.cadenceDays || 15;
  for (const pt of parts) {
    const replacedId = extras.get(pt.id)?.replacesParticipantId ?? null;
    if (replacedId == null) continue;
    // Regla «pagas 5, recibes 5» (2026-12-11): el reemplazo hereda el
    // drawOrder del excluido y con él la exención de ese periodo: no debe
    // cubrir el periodo que el excluido no pagó por ser su turno.
    const inheritedTurn = pt.drawOrder ?? null;
    let pending = 0;
    for (let i = 0; i < td.participantCount; i++) {
      if (inheritedTurn != null && i + 1 === inheritedTurn) continue;
      const dueDate = addDays(td.startDate, i * cadence);
      if (dueDate >= todayStr) continue;
      const paidByEither = paysForTanda.some((pay) => pay.quincenaIndex === i && (pay.participantId === replacedId || pay.participantId === pt.id) && pay.status === "paid");
      if (!paidByEither) pending += td.amountPerQuincena;
    }
    out.set(pt.id, Math.round(pending * 100) / 100);
  }
  return out;
}
// Rol RESUELTO de un participante: la columna role, o el perfil designado
// al crear la tanda (organizador/tesorero/suplente por organizerProfileId,
// treasurerProfileId, substituteProfileId) aunque la fila diga otra cosa —
// igual que tandaAccess resuelve el rol de quien llama. La elegibilidad
// de número fijo sigue este rol resuelto, no solo la columna.
async function resolvedParticipantRole(db: Ctx["db"], td: typeof schema.tandas.$inferSelect, part: typeof schema.tandaParticipants.$inferSelect): Promise<TandaRole> {
  const col = (part.role as TandaRole) || "participante";
  if (col === "organizador" || col === "tesorero") return col;
  const email = (part.email || "").trim().toLowerCase();
  if (!email) return col;
  const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, td.householdId));
  const pid = profs.find(x => (x.email || "").trim().toLowerCase() === email)?.id ?? null;
  if (pid == null) return col;
  if (td.organizerProfileId === pid) return "organizador";
  if (td.treasurerProfileId === pid) return "tesorero";
  if (td.substituteProfileId === pid) return "suplente";
  return col;
}

type InviteSendResult = { emailSent: boolean; emailConfigured: boolean; inviteUrl: string; tokenId: number };

async function sendInviteForToken(
  ctx: Ctx,
  kind: InviteKind,
  args: { email: string; householdId?: number | null; tandaId?: number | null; invitationId?: number | null; tandaInvitationId?: number | null; invitedName?: string | null },
  mail: { subject: string; heading: string; bodyHtml: string; bodyText: string },
): Promise<InviteSendResult> {
  const inviterName = await inviterDisplayName(ctx, args.householdId ?? null);
  const issued = await issueInviteToken(ctx.db, {
    kind,
    email: args.email,
    householdId: args.householdId ?? null,
    tandaId: args.tandaId ?? null,
    invitationId: args.invitationId ?? null,
    tandaInvitationId: args.tandaInvitationId ?? null,
    invitedName: args.invitedName ?? null,
    inviterName,
    createdByUserId: ctx.user.id,
  });
  const url = inviteUrl(ctx.appUrl, issued.raw);
  const configured = mailConfigured();
  let sent = false;
  if (configured) {
    const res = await sendInviteEmail({ to: args.email.trim().toLowerCase(), subject: mail.subject, heading: mail.heading, bodyHtml: mail.bodyHtml, bodyText: mail.bodyText, inviteUrl: url });
    sent = res.sent;
    if (!sent) await logActivity(ctx, args.householdId ?? 0, "Correo de invitación no enviado", res.error ?? "El servicio de correo no respondió.");
  }
  return { emailSent: sent, emailConfigured: configured, inviteUrl: url, tokenId: issued.id };
}

const INCOME_CATS: [string, string[]][] = [
  ["Salario", ["Nómina", "Bono", "Aguinaldo"]],
  ["Negocio", ["Ventas", "Servicios", "Comisiones"]],
  ["Inversión", ["Dividendos", "Intereses", "Rentas financieras"]],
  ["Renta", ["Renta de inmueble", "Renta temporal"]],
  ["Pensión", ["Pensión", "Jubilación"]],
  ["Apoyo familiar", ["Remesa", "Apoyo"]],
  ["Otro ingreso", ["Venta de artículo", "Reembolso", "Otro"]],
];
const EXPENSE_CATS: [string, string[]][] = [
  ["Alimentación", ["Súper", "Restaurante", "Café", "Delivery"]],
  ["Vivienda", ["Renta/Hipoteca", "Mantenimiento", "Predial", "Hogar"]],
  ["Transporte", ["Gasolina", "Transporte público", "Taxi/App", "Mantenimiento auto"]],
  ["Salud", ["Consulta", "Farmacia", "Seguro médico", "Dental"]],
  ["Educación", ["Colegiatura", "Cursos", "Libros", "Útiles"]],
  ["Servicios", ["Luz", "Agua", "Internet", "Teléfono", "Gas"]],
  ["Entretenimiento", ["Cine", "Streaming", "Salidas", "Deporte", "Paseos", "Hobbies"]],
  ["Ropa", ["Ropa", "Calzado", "Accesorios", "Compras de gusto"]],
  ["Mascotas", ["Alimento", "Veterinario", "Accesorios"]],
  ["Deudas", ["Tarjeta", "Préstamo", "Crédito"]],
  ["Impuestos", ["SAT", "Tenencia", "Otros impuestos"]],
  ["Viajes", ["Hospedaje", "Vuelos", "Comida en viaje"]],
  ["Cuidado personal", ["Salón", "Gimnasio", "Productos"]],
  ["Otro gasto", ["Regalos", "Donación", "Fiestas", "Mudanza y depósito", "Otro"]],
];

/** Subcategorías iniciales («de cajón») de una categoría: las que la
 *  semilla siembra al crear el hogar (INCOME_CATS / EXPENSE_CATS). La
 *  comparación es por nombre de categoría y tipo, sin distinción de
 *  mayúsculas ni espacios extra: una subcategoría cuyo nombre está en
 *  la lista semilla de su categoría NO se puede borrar; solo se borran
 *  las agregadas después. La semilla manda: si una subcategoría
 *  agregada tiene el mismo nombre que una de cajón en esa misma
 *  categoría, tampoco se borra (es indistinguible de la semilla). Una
 *  categoría personalizada (o una del sistema renombrada, cuyo nombre
 *  ya no coincide con la semilla) no tiene lista semilla: todas sus
 *  subcategorías se tratan como agregadas y se pueden borrar. */
function seedSubcategoriesFor(kind: string, name: string): string[] {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const list = kind === "income" ? INCOME_CATS : EXPENSE_CATS;
  const found = list.find(([n]) => norm(n) === norm(name));
  return found ? [...found[1]] : [];
}

// ---- Apartados 50/30/20 (idea de Rebeca, 2026-12-15) ----
// Cada categoría lleva una etiqueta de apartado (necesidades 50%,
// entretenimiento 30%, ahorro 20%, negocio aparte o sin clasificar),
// con excepción por subcategoría: las semilla mezclan apartados
// («Alimentación» trae Súper junto a Restaurante/Café/Delivery). El
// valor por defecto se deriva del NOMBRE en código, igual que
// seedSubcategoriesFor, así el tablero funciona al desplegar sin tocar
// nada; las columnas opcionales categories.apartado / apartado_subs
// (supabase/add-categories-apartado.sql, patrón tolerante tipo
// funds.importance) guardan solo lo que el administrador cambie. Sin
// el SQL, guardar una etiqueta personalizada avisa sin romperse.
// «sin_clasificar» guardado es una elección explícita que gana sobre el
// defecto; NULL significa «sin guardar, use el defecto». En excepciones
// de subcategoría de ingreso, «excluido» saca ese ingreso de la base
// (p. ej. «Reembolso»: no es ingreso nuevo).
export type Apartado = "necesidades" | "entretenimiento" | "ahorro" | "negocio";
export type ApartadoStored = Apartado | "sin_clasificar";
export type ApartadoSubStored = ApartadoStored | "excluido";
export const APARTADO_VALUES: Apartado[] = ["necesidades", "entretenimiento", "ahorro", "negocio"];
const APARTADO_STORED_VALUES: ApartadoStored[] = [...APARTADO_VALUES, "sin_clasificar"];
const APARTADO_SUB_VALUES: ApartadoSubStored[] = [...APARTADO_STORED_VALUES, "excluido"];
const normCatName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

const APARTADO_DEFAULTS_EXPENSE: Record<string, { apartado: Apartado | null; subs: Record<string, ApartadoSubStored> }> = {
  "alimentación": { apartado: "necesidades", subs: { "Restaurante": "entretenimiento", "Café": "entretenimiento", "Delivery": "entretenimiento" } },
  "vivienda": { apartado: "necesidades", subs: {} },
  "transporte": { apartado: "necesidades", subs: {} },
  "salud": { apartado: "necesidades", subs: {} },
  "educación": { apartado: "necesidades", subs: {} },
  "servicios": { apartado: "necesidades", subs: {} },
  "entretenimiento": { apartado: "entretenimiento", subs: {} },
  "ropa": { apartado: "necesidades", subs: { "Compras de gusto": "entretenimiento" } },
  "mascotas": { apartado: "necesidades", subs: {} },
  "deudas": { apartado: "necesidades", subs: {} },
  "impuestos": { apartado: "necesidades", subs: {} },
  "viajes": { apartado: "entretenimiento", subs: {} },
  "cuidado personal": { apartado: "entretenimiento", subs: { "Productos": "necesidades" } },
  "otro gasto": { apartado: null, subs: { "Regalos": "entretenimiento", "Fiestas": "entretenimiento", "Mudanza y depósito": "ahorro" } },
  // La crea la app para los pagos de tanda: pagar la tanda es ahorrar.
  "tanda": { apartado: "ahorro", subs: {} },
};
const APARTADO_DEFAULTS_INCOME: Record<string, { apartado: Apartado | null; subs: Record<string, ApartadoSubStored> }> = {
  "negocio": { apartado: "negocio", subs: {} },
  "tanda": { apartado: "ahorro", subs: {} },
  "otro ingreso": { apartado: null, subs: { "Reembolso": "excluido" } },
};

/** Apartado por defecto de una categoría, derivado del nombre. */
export function defaultApartadoFor(kind: string, name: string): { apartado: Apartado | null; subs: Record<string, ApartadoSubStored> } {
  const map = kind === "income" ? APARTADO_DEFAULTS_INCOME : APARTADO_DEFAULTS_EXPENSE;
  const found = map[normCatName(name)];
  return found ? { apartado: found.apartado, subs: { ...found.subs } } : { apartado: null, subs: {} };
}

export type CategoryApartadoRow = { apartado: string | null; apartadoSubs: string | null };

function parseApartadoSubs(raw: string | null | undefined): Record<string, ApartadoSubStored> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, ApartadoSubStored> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val === "string" && (APARTADO_SUB_VALUES as string[]).includes(val)) out[k] = val as ApartadoSubStored;
    }
    return out;
  } catch { return {}; }
}

/** Apartado efectivo de una categoría (y subcategoría): la excepción
 *  guardada gana, luego la excepción por defecto, luego la etiqueta
 *  guardada y al final el defecto por nombre. null = sin clasificar. */
export function effectiveApartado(
  cat: { kind: string; name: string },
  stored: CategoryApartadoRow | undefined,
  subcategory?: string | null,
): Apartado | "excluido" | null {
  const def = defaultApartadoFor(cat.kind, cat.name);
  const storedSubs = parseApartadoSubs(stored?.apartadoSubs);
  if (subcategory && subcategory.trim()) {
    const key = Object.keys(storedSubs).find((k) => normCatName(k) === normCatName(subcategory));
    if (key) { const v = storedSubs[key]!; return v === "sin_clasificar" ? null : v; }
    const defKey = Object.keys(def.subs).find((k) => normCatName(k) === normCatName(subcategory));
    if (defKey) { const v = def.subs[defKey]!; return v === "sin_clasificar" ? null : v; }
  }
  const storedApartado = stored?.apartado;
  if (storedApartado && (APARTADO_STORED_VALUES as string[]).includes(storedApartado)) {
    return storedApartado === "sin_clasificar" ? null : (storedApartado as Apartado);
  }
  return def.apartado;
}

/** Excepciones efectivas de una categoría (defecto + guardadas). */
export function effectiveApartadoSubs(
  cat: { kind: string; name: string },
  stored: CategoryApartadoRow | undefined,
): Record<string, ApartadoSubStored> {
  return { ...defaultApartadoFor(cat.kind, cat.name).subs, ...parseApartadoSubs(stored?.apartadoSubs) };
}

/** Lee las etiquetas guardadas del hogar. Tolerante: sin las columnas
 *  (SQL aún no corrido) devuelve el mapa vacío y available=false. */
async function readCategoryApartados(db: Ctx["db"], householdId: number): Promise<{ byId: Map<number, CategoryApartadoRow>; available: boolean }> {
  const byId = new Map<number, CategoryApartadoRow>();
  try {
    const res = await db.execute(sql`SELECT id, apartado, apartado_subs FROM categories WHERE household_id = ${householdId}`);
    for (const r of rowsOfSql<{ id: number; apartado: string | null; apartado_subs: string | null }>(res)) {
      byId.set(r.id, { apartado: r.apartado ?? null, apartadoSubs: r.apartado_subs ?? null });
    }
    return { byId, available: true };
  } catch { return { byId, available: false }; }
}

/** Guarda la etiqueta de una categoría. false si falta el SQL. */
async function writeCategoryApartado(db: Ctx["db"], categoryId: number, apartado: ApartadoStored | null, apartadoSubs: Record<string, ApartadoSubStored> | null): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE categories SET apartado = ${apartado}, apartado_subs = ${apartadoSubs == null ? null : JSON.stringify(apartadoSubs)} WHERE id = ${categoryId}`);
    return true;
  } catch { return false; }
}

/** Interruptor «Activar Apartados 50/30/20» por hogar (opción A,
 *  2026-12-16): apagado por defecto; apagado no hay tarjeta en Inicio
 *  ni vista en Análisis, y getApartados no entrega datos. Vive en
 *  app_settings (la tabla del interruptor de módulos, ya existente),
 *  clave por hogar; sin la tabla, defecto apagado y guardar avisa
 *  (saved=false) sin romperse. */
const apartadosEnabledKey = (householdId: number) => `apartados_enabled:${householdId}`;
export async function readApartadosEnabled(db: Ctx["db"], householdId: number): Promise<boolean> {
  try {
    const res = await db.execute(sql`SELECT value FROM app_settings WHERE key = ${apartadosEnabledKey(householdId)}`);
    const raw = rowsOfSql<{ value?: unknown }>(res)[0]?.value;
    if (typeof raw !== "string") return false;
    try { return JSON.parse(raw) === true; } catch { return raw === "true" || raw === "1"; }
  } catch { return false; }
}
export async function writeApartadosEnabled(db: Ctx["db"], householdId: number, enabled: boolean): Promise<boolean> {
  const key = apartadosEnabledKey(householdId);
  const value = JSON.stringify(enabled);
  try {
    const existing = await db.execute(sql`SELECT key FROM app_settings WHERE key = ${key}`);
    if (rowsOfSql(existing).length > 0) {
      await db.execute(sql`UPDATE app_settings SET value = ${value}, updated_at = now() WHERE key = ${key}`);
    } else {
      await db.execute(sql`INSERT INTO app_settings (key, value) VALUES (${key}, ${value})`);
    }
    return true;
  } catch { return false; }
}

export type ApartadosBoardInput = {
  month: string;
  categories: { id: number; kind: string; name: string }[];
  stored: Map<number, CategoryApartadoRow>;
  movements: { type: string; amount: number; categoryId: number | null; subcategory: string | null }[];
  fundMovements: { type: string; amount: number; note: string | null }[];
};

/** Cálculo del tablero 50/30/20 (puro, para probarlo en árbol).
 *  Base = ingreso del mes sin negocio, sin «excluido» (reembolsos) y
 *  sin ingresos etiquetados ahorro (la entrega de la tanda no es
 *  ingreso nuevo). Ahorro = aportes netos a fondos del mes (sin el
 *  «Saldo inicial de la meta») + gastos etiquetados ahorro: el
 *  apartado a la Avanza cuenta por el fondo, nunca como gasto. */
export function computeApartadosBoard(input: ApartadosBoardInput) {
  const catById = new Map(input.categories.map((c) => [c.id, c]));
  const apartadoOf = (m: { categoryId: number | null; subcategory: string | null }): Apartado | "excluido" | null => {
    if (m.categoryId == null) return null;
    const cat = catById.get(m.categoryId);
    if (!cat) return null;
    return effectiveApartado(cat, input.stored.get(cat.id), m.subcategory);
  };
  let base = 0, negocioIncome = 0, excludedIncome = 0;
  let necesidades = 0, entretenimiento = 0, ahorroGastos = 0, negocioExpense = 0, sinClasificar = 0, monthExpense = 0;
  for (const m of input.movements) {
    const ap = apartadoOf(m);
    if (m.type === "income") {
      if (ap === "negocio") negocioIncome += m.amount;
      else if (ap === "excluido" || ap === "ahorro") excludedIncome += m.amount;
      else base += m.amount;
    } else if (m.type === "expense" || m.type === "debt_payment") {
      monthExpense += m.amount;
      if (ap === "necesidades") necesidades += m.amount;
      else if (ap === "entretenimiento") entretenimiento += m.amount;
      else if (ap === "ahorro") ahorroGastos += m.amount;
      else if (ap === "negocio") negocioExpense += m.amount;
      else sinClasificar += m.amount;
    }
  }
  const ahorroFondos = input.fundMovements
    .filter((f) => f.note !== "Saldo inicial de la meta")
    .reduce((s, f) => s + (f.type === "contribution" ? f.amount : -f.amount), 0);
  const ahorro = ahorroFondos + ahorroGastos;
  const line = (amount: number, goalPct: number) => ({
    amount: round2(amount),
    pct: base > 0 ? round2((amount / base) * 100) : null,
    goalPct,
    goalAmount: base > 0 ? round2((base * goalPct) / 100) : null,
    diff: base > 0 ? round2(amount - (base * goalPct) / 100) : null,
  });
  return {
    month: input.month,
    base: round2(base),
    hasIncome: base > 0,
    necesidades: line(necesidades, 50),
    entretenimiento: line(entretenimiento, 30),
    ahorro: { ...line(ahorro, 20), fromFunds: round2(ahorroFondos), fromExpenses: round2(ahorroGastos) },
    negocio: { expense: round2(negocioExpense), income: round2(negocioIncome), net: round2(negocioIncome - negocioExpense) },
    sinClasificar: { amount: round2(sinClasificar), pct: base > 0 ? round2((sinClasificar / base) * 100) : null },
    excludedIncome: round2(excludedIncome),
    monthExpense: round2(monthExpense),
    classifiedExpense: round2(necesidades + entretenimiento + ahorroGastos + negocioExpense + sinClasificar),
  };
}

/** Resuelve el id de la cuenta de Supabase Auth por correo. Se usa al
 *  aprobar una solicitud de ingreso: la membresía debe crearse con la
 *  cuenta de quien solicitó, no con la del administrador que aprueba.
 *  Devuelve null si no hay cuenta con ese correo (se borró) o si la
 *  consulta falla: quien aprueba no se bloquea; la solicitud se convierte
 *  en invitación normal. Solo lectura de auth.users. */
async function findUserIdByEmail(db: Ctx["db"], email: string): Promise<string | null> {
  try {
    const res = await db.execute(sql`SELECT id FROM auth.users WHERE lower(email) = lower(${email.trim().toLowerCase()}) LIMIT 1`);
    // postgres-js devuelve las filas directamente; node-postgres, { rows }.
    const rows = (Array.isArray(res) ? res : (res as unknown as { rows?: unknown[] }).rows ?? []) as { id: string }[];
    return rows[0]?.id ?? null;
  } catch {
    return null;
  }
}

// ---- Fechas de tandas (antes vivían dentro de getOverview) ----
const addDays = (iso: string, days: number) => { const [y = 2026, mo = 1, d = 1] = iso.split("-").map(Number); const dt = new Date(y, (mo || 1) - 1, (d || 1) + days); return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; };
const dayDiff = (a: string, b: string) => { const [ay = 2026, am = 1, ad = 1] = a.split("-").map(Number); const [by = 2026, bm = 1, bd = 1] = b.split("-").map(Number); return Math.round((new Date(ay, (am || 1) - 1, ad || 1).getTime() - new Date(by, (bm || 1) - 1, bd || 1).getTime()) / 86400000); };
const dueDateOf = (tdStart: string, cadence: number, idx: number) => addDays(tdStart, idx * cadence);

// ---- Membresía derivada solo de una invitación de tanda ----
// Una membresía es «solo de tanda» cuando la persona es participante
// (no excluido) de una tanda del hogar Y aceptó una invitación de tanda
// para una de esas tandas Y NO es dueña del hogar NI aceptó una
// invitación al hogar (por correo o por código). Esa membresía la creó
// el flujo viejo de respondTandaInvitation: la persona nunca pidió
// entrar al hogar. El despachador y getOverview la tratan como si no
// existiera (sin acceso al hogar), y listMyTandas le muestra la tanda
// en su propio espacio Personal. La fila se quita además con
// supabase/remove-tanda-only-memberships.sql; nunca se borra el
// participante ni sus pagos, y nunca se toca a quien entró por
// invitación al hogar.
export async function isTandaOnlyMember(db: Ctx["db"], userId: string, userEmail: string, householdId: number): Promise<boolean> {
  const email = (userEmail || "").trim().toLowerCase();
  if (!email) return false;
  // Sin fila de membresía no hay nada que negar: la persona simplemente
  // no pertenece al hogar (listMyTandas le muestra la tanda igual si
  // participa en ella).
  const mem = await db.select().from(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, householdId), eq(schema.householdMembers.userId, userId))).limit(1);
  if (mem.length === 0) return false;
  const hh = await db.select().from(schema.households).where(eq(schema.households.id, householdId)).limit(1);
  if (hh[0]?.ownerUserId === userId) return false;
  const invs = await db.select().from(schema.invitations).where(and(eq(schema.invitations.householdId, householdId), eq(schema.invitations.status, "accepted")));
  if (invs.some(i => (i.email || "").trim().toLowerCase() === email)) return false;
  const tds = await db.select().from(schema.tandas).where(eq(schema.tandas.householdId, householdId));
  if (tds.length === 0) return false;
  const parts = await db.select().from(schema.tandaParticipants).where(inArray(schema.tandaParticipants.tandaId, tds.map(t => t.id)));
  const myParts = parts.filter(p => (p.email || "").trim().toLowerCase() === email && (p as unknown as { excluded?: number }).excluded !== 1);
  if (myParts.length === 0) return false;
  const myTandaIds = new Set(myParts.map(p => p.tandaId));
  const tinvs = await db.select().from(schema.tandaInvitations).where(and(eq(schema.tandaInvitations.householdId, householdId), eq(schema.tandaInvitations.status, "accepted")));
  if (!tinvs.some(ti => myTandaIds.has(ti.tandaId))) return false;
  return true;
}

// REGLA (2026-11-27, decisión de Heriberto): para estar en una tanda hay
// que tener al menos la cuenta Personal (hogar propio). Un hogar Familiar
// propio también vale (es más que el mínimo). Sin hogar propio, el
// participante no puede leer los avisos de la tanda en su campanilla:
// listNotifications se acota al hogar activo y el despachador exige
// membresía real (hallazgo verificado por API 2026-11-27 ~09:02, tanda
// 30). Solo cuenta ser DUEÑO de un hogar: ser miembro del hogar de otro
// no es tener cuenta propia. Mensaje en español formal, el mismo al
// aceptar y al agregar directo.
export const TANDA_REQUIRES_PERSONAL_MSG = "Para estar en la tanda necesita al menos su cuenta Personal. Cree su hogar Personal primero.";
async function userHasOwnHousehold(db: Ctx["db"], userId: string): Promise<boolean> {
  const owned = await db.select({ id: schema.households.id }).from(schema.households).where(eq(schema.households.ownerUserId, userId)).limit(1);
  return owned.length > 0;
}

// ---- Perfiles de MIEMBROS del hogar (sin invitados solo de tanda) ----
// REGLA PERMANENTE: «Un invitado solo de tanda solo aparece en la tanda
// — en su propio perfil ve la pestaña de la tanda, y para el organizador
// aparece como participante de esa tanda — pero NUNCA aparece en el
// conjunto del hogar (reparto, Miembros del hogar, Perfiles, «Hecho por»,
// votación)». Este ayudante es la aplicación de esa regla: un perfil
// cuenta como miembro si no tiene cuenta ligada (perfil familiar manual,
// p. ej. la pareja agregada a mano) o si su userId —o su id, vía
// household_members.profile_id— está en household_members de ese hogar.
// Un invitado solo de tanda (respondTandaInvitation crea su fila en
// profiles pero NUNCA en household_members) queda fuera de los listados
// de miembros, pero su fila de perfil sigue existiendo para la tanda
// (tandaAccess la usa para el rango y assembleTandaView para el nombre).
// Consultas en secuencia, no en Promise.all (una sola conexión Postgres).
async function householdMemberProfiles(db: Ctx["db"], householdId: number) {
  const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, householdId));
  const members = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, householdId));
  const memberUserIds = new Set(members.map(m => m.userId));
  const memberProfileIds = new Set(members.map(m => m.profileId).filter((x): x is number => x != null));
  return profs.filter(p => p.userId == null || memberUserIds.has(p.userId) || memberProfileIds.has(p.id));
}

// Esquema de la vista de una tanda (lo comparten getOverview y listMyTandas).
const tandaViewSchema = z.object({ id: z.number(), householdId: z.number(), isAdmin: z.boolean(), myProfileId: z.number().nullable(), name: z.string(), participantCount: z.number(), amountPerQuincena: z.number(), startDate: z.string(), potPerQuincena: z.number(), organizerName: z.string().nullable(), organizerProfileId: z.number().nullable(), frequency: z.string(), cadenceDays: z.number(), drawMode: z.string(), coverageRule: z.string(), fineAmount: z.number(), meetingDay: z.string(), treasurerProfileId: z.number().nullable(), treasurerName: z.string().nullable(), substituteProfileId: z.number().nullable(), substituteName: z.string().nullable(), turnsLocked: z.number(), importance: z.number(), kind: z.string(), organizerRating: z.object({ avg: z.number(), count: z.number() }), ratings: z.array(z.object({ id: z.number(), raterName: z.string(), stars: z.number(), comment: z.string().nullable() })), invitations: z.array(z.object({ id: z.number(), email: z.string(), invitedName: z.string().nullable(), status: z.string() })), participants: z.array(z.object({ id: z.number(), name: z.string(), email: z.string().nullable(), drawOrder: z.number().nullable(), fixedDrawOrder: z.number().nullable(), cardLast4: z.string().nullable(), joinedDate: z.string().nullable(), role: z.string(), excluded: z.number(), extraDrawOrder: z.number().nullable(), replacesParticipantId: z.number().nullable(), replacementPending: z.number(), stats: z.object({ paidCount: z.number(), dueCount: z.number(), paidCountTanda: z.number(), dueCountTanda: z.number(), onTimePct: z.number(), avgDaysEarly: z.number(), seniorityDays: z.number(), score: z.number(), streak: z.number() }) })), calendar: z.array(z.object({ index: z.number(), date: z.string(), receiverName: z.string().nullable(), receiverId: z.number().nullable(), amount: z.number(), turnNote: z.string().nullable() })), payments: z.array(z.object({ participantId: z.number(), quincenaIndex: z.number(), status: z.string(), reminderSent: z.number(), paidDate: z.string().nullable(), proofUrl: z.string().nullable(), proofAmount: z.number().nullable(), movementAccountId: z.number().nullable(), proofUrls: z.array(z.string()), proofAmounts: z.array(z.number().nullable()), mpOrderId: z.string().nullable(), verified: z.number(), reference: z.string(), verifiedByName: z.string().nullable(), verifiedAt: z.string().nullable(), fineAmount: z.number() })), fines: z.array(z.object({ id: z.number(), participantId: z.number(), quincenaIndex: z.number(), amount: z.number(), reason: z.string(), status: z.string(), proofUrl: z.string().nullable(), verified: z.number() })), votes: z.array(z.object({ id: z.number(), targetParticipantId: z.number(), voterName: z.string(), vote: z.string(), reason: z.string().nullable() })), deliveries: z.array(z.object({ quincenaIndex: z.number(), receiverId: z.number().nullable(), organizerConfirmed: z.number(), receiverConfirmed: z.number() })), fundEntries: z.array(z.object({ id: z.number(), participantId: z.number().nullable(), kind: z.string(), amount: z.number(), note: z.string().nullable() })), balances: z.object({ aportacion: z.number(), fondo: z.number(), multasPendientes: z.number(), multasCobradas: z.number() }), attendance: z.object({ index: z.number(), date: z.string(), receiverName: z.string().nullable(), receiverId: z.number().nullable(), amount: z.number(), items: z.array(z.object({ participantId: z.number(), name: z.string(), status: z.string(), paidDate: z.string().nullable(), proofUrl: z.string().nullable(), proofAmount: z.number().nullable(), proofUrls: z.array(z.string()), proofAmounts: z.array(z.number().nullable()), verified: z.number(), reference: z.string().nullable(), verifiedByName: z.string().nullable(), verifiedAt: z.string().nullable(), fineAmount: z.number() })) }) });

// Esquema de una fila de movimiento (lo comparten getOverview y
// listMovements): un movimiento es siempre el mismo objeto, venga del
// mes visible o de una página del historial.
const movementRowSchema = z.object({ id: z.number(), type: z.string(), amount: z.number(), concept: z.string(), accountId: z.number().nullable(), toAccountId: z.number().nullable(), categoryId: z.number().nullable(), subcategory: z.string().nullable(), budgetId: z.number().nullable(), splitGroupId: z.string().nullable(), originalAmount: z.number().nullable(), originalCurrency: z.string().nullable(), exchangeRate: z.number().nullable(), exchangeRateDate: z.string().nullable(), transferToAmount: z.number().nullable(), taxRate: z.number().nullable(), taxAmount: z.number().nullable(), isDeductible: z.boolean().nullable(), date: z.string(), createdAt: z.string().nullable().optional(), visibility: z.string(), profileId: z.number().nullable(), receiptUrl: z.string().nullable(), reversalOfId: z.number().nullable(), isReversed: z.boolean(), mine: z.boolean() });
type MovementRow = z.infer<typeof movementRowSchema>;

// Normalización de concepto: la MISMA que el cliente (smart.ts normText
// y helpDynamic.ts normHelp): minúsculas, sin acentos, sin puntuación,
// espacios colapsados. El servidor la usa para las claves de
// deduplicación (CSV) y para agrupar conceptos frecuentes; si cambia en
// un lado, debe cambiar en el otro.
function normConcept(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

// URLs firmadas de comprobantes en paralelo (lotes de 8): createSignedUrl
// es una llamada de red, no una consulta Postgres, así que paralelizarla
// no toca la conexión única. Cada clave que falla devuelve null (igual
// que el bucle secuencial de antes). Devuelve un arreglo en el mismo
// orden que las claves recibidas.
async function signedUrls(ctx: Ctx, keys: (string | null | undefined)[]): Promise<(string | null)[]> {
  const out: (string | null)[] = new Array(keys.length).fill(null);
  // Cada clave distinta se firma UNA vez (2026-12-16): el token de la
  // URL firmada cambia en cada firma, y el comprobante compartido de
  // dos números guarda la misma clave en dos pagos — firmarla dos
  // veces daba URLs distintas y «Por verificar» no agrupaba en vivo.
  const distinct = [...new Set(keys.filter((k): k is string => !!k))];
  const byKey = new Map<string, string | null>();
  const CHUNK = 8;
  for (let i = 0; i < distinct.length; i += CHUNK) {
    const chunk = distinct.slice(i, i + CHUNK);
    const urls = await Promise.all(chunk.map(async (k) => {
      try { return await ctx.blobs.getUrl(k); } catch { return null; }
    }));
    chunk.forEach((k, j) => byKey.set(k, urls[j] ?? null));
  }
  keys.forEach((k, i) => { out[i] = k ? byKey.get(k) ?? null : null; });
  return out;
}

// Mapea una fila de la BD a movementRow con su URL de comprobante ya
// resuelta (o null). `urls` debe venir de signedUrls sobre las mismas
// filas, en el mismo orden. `mine` marca si el perfil del movimiento es
// del usuario que consulta (lo usa el cliente para el filtro por perfil).
function toMovementRows(rows: (typeof schema.movements.$inferSelect)[], urls: (string | null)[], reversedIds: Set<number>, myProfileIds: Set<number>, budgetIds?: Map<number, number>, splitGroups?: Map<number, string>, fx?: Map<number, MovementFx>, tax?: Map<number, MovementTax>, ded?: Map<number, boolean | null>): MovementRow[] {
  return rows.map((m, i) => ({ id: m.id, type: m.type, amount: m.amount, concept: m.concept, accountId: m.accountId ?? null, toAccountId: m.toAccountId ?? null, categoryId: m.categoryId ?? null, subcategory: m.subcategory ?? null, budgetId: budgetIds?.get(m.id) ?? null, splitGroupId: splitGroups?.get(m.id) ?? null, originalAmount: fx?.get(m.id)?.originalAmount ?? null, originalCurrency: fx?.get(m.id)?.originalCurrency ?? null, exchangeRate: fx?.get(m.id)?.exchangeRate ?? null, exchangeRateDate: fx?.get(m.id)?.exchangeRateDate ?? null, transferToAmount: fx?.get(m.id)?.transferToAmount ?? null, taxRate: tax?.get(m.id)?.taxRate ?? null, taxAmount: tax?.get(m.id)?.taxAmount ?? null, isDeductible: ded?.get(m.id) ?? null, date: m.date, createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : (m.createdAt != null ? String(m.createdAt) : null), visibility: m.visibility, profileId: m.profileId ?? null, receiptUrl: urls[i] ?? null, reversalOfId: m.reversalOfId ?? null, isReversed: reversedIds.has(m.id), mine: m.profileId != null && myProfileIds.has(m.profileId) }));
}

// ---- Vista de una tanda (la misma que getOverview arma por hogar) ----
// Se extrae para reutilizarla en listMyTandas: el invitado de una tanda
// ve ESA tanda completa (participantes, calendario, pagos, multas,
// votos, entregas, saldos) sin ser miembro del hogar del invitador.
// householdId / isAdmin / myProfileId se calculan por tanda en el
// servidor: el cliente nunca decide sus propios permisos.
type TandaRows = {
  profilesR: (typeof schema.profiles.$inferSelect)[];
  tandasR: (typeof schema.tandas.$inferSelect)[];
  tandaPartsR: (typeof schema.tandaParticipants.$inferSelect)[];
  tandaPaysR: (typeof schema.tandaPayments.$inferSelect)[];
  proofAmounts: Map<number, number>;
  paymentMovementAccounts: Map<number, number>;
  proofSets: Map<number, { keys: string[]; amounts: (number | null)[] }>;
  mpOrderIds: Map<number, string>;
  fixedDrawOrders: Map<number, number>;
  tandaImportances: Map<number, number>;
  tandaKinds: Map<number, string>;
  participantExtras: Map<number, { extraDrawOrder: number | null; replacesParticipantId: number | null }>;
  fineProofs: Map<number, { proofBlobKey: string | null; verified: number; fundEntryId: number | null }>;
  paymentVerifiedBy: Map<number, { by: number | null; at: string | null }>;
  tandaFinesR: (typeof schema.tandaFines.$inferSelect)[];
  tandaVotesR: (typeof schema.tandaVotes.$inferSelect)[];
  tandaDeliveriesR: (typeof schema.tandaDeliveries.$inferSelect)[];
  tandaFundEntriesR: (typeof schema.tandaFundEntries.$inferSelect)[];
  orgRatingsR: (typeof schema.organizerRatings.$inferSelect)[];
  tandaInvsR: (typeof schema.tandaInvitations.$inferSelect)[];
  todayStr: string;
};
async function assembleTandaView(ctx: Ctx, td: typeof schema.tandas.$inferSelect, rows: TandaRows, opts: { isAdmin: boolean; myProfileId: number | null }) {
  const { profilesR, tandasR, tandaPartsR: partsFromRows, tandaPaysR, proofAmounts, proofSets, paymentMovementAccounts, mpOrderIds, tandaFinesR, tandaVotesR, tandaDeliveriesR, tandaFundEntriesR, orgRatingsR, tandaInvsR, todayStr } = rows;
  const { tandaKinds, participantExtras, fineProofs, paymentVerifiedBy } = rows;
  let tandaPartsR = partsFromRows;
  // Reparación de la fila del organizador (reporte 2026-11-19 16:02):
  // las tandas creadas antes de 026e882 no tienen la fila del
  // organizador como participante, y drawTanda —que sí repara— es
  // inalcanzable porque el cliente deshabilita el botón con 1
  // participante («1 de 2 ahora»). Al armar la vista, si quien mira es
  // el organizador o admin del hogar, se agrega la fila y se relee la
  // lista para que el conteo y el sorteo ya salgan con 2. La vista del
  // invitado (isAdmin false y otro organizador) NO escribe: un
  // participante solo de tanda no repara el hogar del invitador.
  if (opts.isAdmin || (td.organizerProfileId != null && td.organizerProfileId === opts.myProfileId)) {
    try {
      const ensured = await ensureOrganizerParticipant(ctx.db, td, tandaPartsR.filter((x) => x.tandaId === td.id));
      if (ensured.length !== tandaPartsR.filter((x) => x.tandaId === td.id).length) {
        tandaPartsR = [...tandaPartsR.filter((x) => x.tandaId !== td.id), ...ensured];
      }
    } catch {
      // Reparación best-effort: si falla, la vista se arma igual con
      // los participantes que ya existen.
    }
  }
  // Regla «pagas 5, recibes 5» (2026-12-11): en su propio periodo el receptor
  // NO paga. Una celda (participante, periodo) es exenta cuando el
  // participante es el receptor de ese periodo y no tiene un pago PAGADO
  // registrado en él. El pago pagado ya registrado es historia (Periodo 1
  // de Tanda Saul, cerrado con el receptor pagando): se conserva y el
  // periodo sigue contando como debido y pagado para él; la regla aplica
  // desde el Periodo 2 en adelante y la cuenta se ajusta de 11 a 10.
  const paidByPartPeriod = new Set(tandaPaysR.filter((p) => p.status === "paid").map((p) => `${p.tandaId}:${p.participantId}:${p.quincenaIndex}`));
  const isExemptCell = (tandaId: number, participantId: number, idx: number): boolean => {
    if (receiverIdOfPeriod(tandaPartsR.filter((x) => x.tandaId === tandaId), participantExtras, idx) !== participantId) return false;
    return !paidByPartPeriod.has(`${tandaId}:${participantId}:${idx}`);
  };
  // Variante «Fuerza 10 para todos» (2026-12-11 13:49 CST, decisión de
  // Heriberto): el pago PAGADO del receptor en su propio periodo (Periodo 1
  // de Tanda Saul) se EXCLUYE de las estadísticas de conteo, para que su
  // cuenta lea 10/10 como todos. El pago pagado y la entrega de $11,000 del
  // Periodo 1 SE QUEDAN como historia: nada se borra, ningún movimiento se
  // reescribe, ningún monto cambia. Solo el conteo lo excluye — la vista
  // mostrará $11,000 entregados contra $10,000 contados (inconsistencia
  // aceptada por Heriberto). Solo se usa en dueCount/paidCount; la racha,
  // la asistencia y el calendario siguen usando isExemptCell (la historia
  // pagada sigue contando ahí).
  const isCountExemptCell = (tandaId: number, participantId: number, idx: number): boolean =>
    receiverIdOfPeriod(tandaPartsR.filter((x) => x.tandaId === tandaId), participantExtras, idx) === participantId;
  const statsForName = (name:string) => {
    const key = name.trim().toLowerCase();
    const myParts = tandaPartsR.filter(x=>x.name.trim().toLowerCase()===key);
    const myIds = new Set(myParts.map(x=>x.id));
    const myPays = tandaPaysR.filter(x=>myIds.has(x.participantId));
    let dueCount = 0; let paidCount = 0; let onTime = 0; let earlySum = 0; let earlyN = 0;
    // Contadores solo de ESTA tanda (arreglo 2026-12-11): dueCount y
    // paidCount de arriba suman TODAS las tandas del hogar, así que en el
    // detalle de una tanda el organizador que está en dos tandas leía
    // «1 de 4 pagos» (los 4 vencidos eran de la otra tanda). La vista del
    // detalle muestra solo esta tanda; el puntaje, la racha y la
    // puntualidad siguen siendo reputación de la persona en todo el hogar
    // y NO cambian. Misma regla de exención (Fuerza 10) que arriba.
    let dueCountTanda = 0; let paidCountTanda = 0;
    for (const td2 of tandasR) {
      const cadence = td2.cadenceDays || 15;
      for (let i=0;i<td2.participantCount;i++) { if (dueDateOf(td2.startDate, cadence, i) <= todayStr) dueCount += myParts.filter(x=>x.tandaId===td2.id && !isCountExemptCell(td2.id, x.id, i)).length; }
    }
    {
      const cadence = td.cadenceDays || 15;
      for (let i=0;i<td.participantCount;i++) { if (dueDateOf(td.startDate, cadence, i) <= todayStr) dueCountTanda += myParts.filter(x=>x.tandaId===td.id && !isCountExemptCell(td.id, x.id, i)).length; }
    }
    for (const pay of myPays) {
      if (pay.status !== "paid") continue;
      // Fuerza 10: el pago pagado del receptor en su propio periodo no
      // cuenta (tampoco en puntualidad: el denominador es solo lo contado).
      if (isCountExemptCell(pay.tandaId, pay.participantId, pay.quincenaIndex)) continue;
      paidCount++;
      if (pay.tandaId === td.id) paidCountTanda++;
      const td2 = tandasR.find(x=>x.id===pay.tandaId); if (!td2 || !pay.paidDate) continue;
      const due = dueDateOf(td2.startDate, td2.cadenceDays || 15, pay.quincenaIndex);
      const diff = dayDiff(due, pay.paidDate); // >0 pagó con anticipación; 0, el día del vencimiento
      if (diff >= 0) onTime++;
      earlySum += diff; earlyN++;
    }
    const joinedDates = myParts.map(x=>x.joinedDate).filter((d): d is string => !!d).sort();
    const seniorityDays = joinedDates[0] ? Math.max(0, dayDiff(todayStr, joinedDates[0])) : 0;
    const onTimePct = paidCount>0 ? Math.round(onTime/paidCount*100) : 100;
    const avgDaysEarly = earlyN>0 ? Math.round((earlySum/earlyN)*10)/10 : 0;
    // Racha: rondas vencidas consecutivas pagadas a tiempo, desde la más reciente hacia atrás.
    let streak = 0;
    {
      const rounds: { due: string; onTime: boolean }[] = [];
      for (const td2 of tandasR) {
        const cadence = td2.cadenceDays || 15;
        for (let i=0;i<td2.participantCount;i++) {
          const due = dueDateOf(td2.startDate, cadence, i);
          if (due > todayStr) continue;
          // En su turno no paga: el periodo exento no rompe la racha.
          const myRowsHere = myParts.filter(x=>x.tandaId===td2.id);
          if (myRowsHere.length > 0 && myRowsHere.every(x=>isExemptCell(td2.id, x.id, i))) continue;
          // Dos números por persona (2026-12-15): la ronda solo cuenta
          // pagada a tiempo si TODAS las filas que deben ese periodo
          // pagaron a tiempo (antes bastaba un pago).
          const owing = myRowsHere.filter(x=>!isExemptCell(td2.id, x.id, i));
          const onTime = owing.length > 0 && owing.every(x=>{ const pay = myPays.find(y=>y.tandaId===td2.id && y.participantId===x.id && y.quincenaIndex===i); return !!pay && pay.status==="paid" && !!pay.paidDate && dayDiff(due, pay.paidDate) >= 0; });
          rounds.push({ due, onTime });
        }
      }
      rounds.sort((a,b)=> b.due.localeCompare(a.due));
      for (const r of rounds) { if (!r.onTime) break; streak++; }
    }
    const base = dueCount===0 ? 70 : (paidCount/Math.max(1,dueCount))*70;
    const onTimeComp = paidCount>0 ? (onTime/paidCount)*20 : 10;
    const seniorityComp = Math.min(10, seniorityDays/3);
    const score = Math.max(5, Math.min(100, Math.round(base + onTimeComp + seniorityComp)));
    return { paidCount, dueCount, paidCountTanda, dueCountTanda, onTimePct, avgDaysEarly, seniorityDays, score, streak };
  };
  const parts = tandaPartsR.filter(x=>x.tandaId===td.id);
  const ordered = [...parts].sort((a,b)=>(a.drawOrder??999)-(b.drawOrder??999));
  const cadence = td.cadenceDays || 15;
  // Destino del turno de un excluido (D1, 2026-11-26): el turno lo cubre
  // un reemplazo (drawOrder heredado), un participante activo con turno
  // extra (extra_draw_order) o queda por asignar hasta que el Organizador
  // elija. El excluido nunca vuelve a ser receptor de su turno.
  const calendar = Array.from({length: td.participantCount}, (_,i)=>{
    const extra = parts.find(x=>(participantExtras.get(x.id)?.extraDrawOrder ?? null)===i+1) || null;
    const holder = ordered.find(x=>x.drawOrder===i+1) || null;
    const recv = extra ?? (holder && (holder as unknown as { excluded?: number }).excluded !== 1 ? holder : null);
    const turnNote = extra ? "reasignado" : holder && (holder as unknown as { excluded?: number }).excluded === 1 ? "por_asignar" : holder && (participantExtras.get(holder.id)?.replacesParticipantId ?? null) != null ? "reasignado" : null;
    // Regla «pagas 5, recibes 5» (2026-12-11): el pote de un periodo es lo
    // que aportan quienes lo deben — todos menos el receptor (exento),
    // salvo historia ya pagada por el receptor (Periodo 1 de Saul:
    // 11 × monto; los demás periodos, 10 × monto; Pati, 5 × monto).
    const grandfathered = recv != null && paidByPartPeriod.has(`${td.id}:${recv.id}:${i}`);
    const payers = td.participantCount - 1 + (grandfathered ? 1 : 0);
    return { index: i, date: addDays(td.startDate, i*cadence), receiverName: recv? recv.name : null, receiverId: recv? recv.id : null, amount: Math.round(td.amountPerQuincena*payers*100)/100, turnNote };
  });
  const orgName = td.organizerName || profilesR.find(p=>p.id===td.organizerProfileId)?.name || profilesR.find(p=>p.role==="admin")?.name || null;
  const orgKey = (orgName||"").trim().toLowerCase();
  const orgTandaIds = new Set(tandasR.filter(x=>((x.organizerName || profilesR.find(p=>p.id===x.organizerProfileId)?.name || profilesR.find(p=>p.role==="admin")?.name || "").trim().toLowerCase())===orgKey).map(x=>x.id));
  const ratingsAll = orgRatingsR.filter(r=>orgTandaIds.has(r.tandaId));
  const organizerRating = { avg: ratingsAll.length? Math.round(ratingsAll.reduce((s,r)=>s+r.stars,0)/ratingsAll.length*10)/10 : 0, count: ratingsAll.length };
  const paysOut: {participantId:number;quincenaIndex:number;status:string;reminderSent:number;paidDate:string|null;proofUrl:string|null;proofUrls:string[];proofAmount:number|null;movementAccountId:number|null;proofAmounts:(number|null)[];mpOrderId:string|null;verified:number;reference:string;verifiedByName:string|null;verifiedAt:string|null;fineAmount:number}[] = [];
  const paysForTanda = tandaPaysR.filter(x=>x.tandaId===td.id);
  // Fotos por pago (hasta 3): las claves salen de la tabla nueva y los
  // importes leídos de cada foto; sin la tabla, cada pago trae solo su
  // primera foto (proof_blob_key) y la suma (proof_amount).
  const paysKeys = paysForTanda.map(x => { const s = proofSets.get(x.id); return s && s.keys.length > 0 ? s.keys : (x.proofBlobKey ? [x.proofBlobKey] : []); });
  const paysAmounts = paysForTanda.map(x => { const s = proofSets.get(x.id); if (s && (s.keys.length > 0 || s.amounts.length > 0)) { const a = s.amounts.slice(0, s.keys.length); while (a.length < s.keys.length) a.push(null); return a; } const legacy = proofAmounts.get(x.id); return legacy != null ? [legacy] : (x.proofBlobKey ? [null] : []); });
  const paysFlatUrls = await signedUrls(ctx, paysKeys.flat());
  let paysUrlOff = 0;
  const paysUrls = paysKeys.map(keys => { const u = paysFlatUrls.slice(paysUrlOff, paysUrlOff + keys.length).filter((v): v is string => v != null); paysUrlOff += keys.length; return u; });
  for (let pi=0; pi<paysForTanda.length; pi++) { const x = paysForTanda[pi]!; const vb = paymentVerifiedBy.get(x.id); const vbProfile = vb?.by != null ? profilesR.find(pr=>pr.id===vb.by) : null; const vbName = vbProfile ? `${vbProfile.name} ${vbProfile.lastName || ""}`.trim() : null; paysOut.push({ participantId: x.participantId, quincenaIndex: x.quincenaIndex, status: x.status, reminderSent: x.reminderSent, paidDate: x.paidDate ?? null, proofUrl: paysUrls[pi]?.[0] ?? null, proofUrls: paysUrls[pi] ?? [], proofAmount: proofAmounts.get(x.id) ?? null, movementAccountId: paymentMovementAccounts.get(x.id) ?? null, proofAmounts: paysAmounts[pi] ?? [], mpOrderId: mpOrderIds.get(x.id) ?? null, verified: x.verified ?? 0, reference: `#SF-${String(td.id).padStart(4,"0")}-${String(x.id).padStart(4,"0")}`, verifiedByName: vbName, verifiedAt: vb?.at ?? null, fineAmount: x.fineAmount ?? 0 }); }
  // ---- Tandas v3: roles, saldos separados, multas, votos, entregas y pase de lista ----
  const treasurerName = profilesR.find(p=>p.id===(td as unknown as { treasurerProfileId?: number | null }).treasurerProfileId)?.name ?? null;
  const substituteName = profilesR.find(p=>p.id===(td as unknown as { substituteProfileId?: number | null }).substituteProfileId)?.name ?? null;
  const finesForTanda = tandaFinesR.filter(x=>x.tandaId===td.id);
  const finesUrls = await signedUrls(ctx, finesForTanda.map(x=>fineProofs.get(x.id)?.proofBlobKey ?? null));
  // Multas viejas (pagadas antes del candado, sin comprobante): se muestran
  // «Pagada» sin chip de revisión — la pantalla las distingue por no tener
  // proofUrl — y su apunte de fondo no se toca. Solo las nuevas pasan por
  // el ciclo comprobante → verificación (2026-11-26).
  const finesOut = finesForTanda.map((x, fi)=>({ id: x.id, participantId: x.participantId, quincenaIndex: x.quincenaIndex, amount: x.amount, reason: x.reason, status: x.status, proofUrl: finesUrls[fi] ?? null, verified: fineProofs.get(x.id)?.verified ?? 0 }));
  const votesOut = tandaVotesR.filter(x=>x.tandaId===td.id).map(x=>({ id: x.id, targetParticipantId: x.targetParticipantId, voterName: x.voterName, vote: x.vote, reason: x.reason ?? null }));
  const deliveriesOut = tandaDeliveriesR.filter(x=>x.tandaId===td.id).map(x=>({ quincenaIndex: x.quincenaIndex, receiverId: x.receiverId ?? null, organizerConfirmed: x.organizerConfirmed ?? 0, receiverConfirmed: x.receiverConfirmed ?? 0 }));
  const fundEntriesOut = tandaFundEntriesR.filter(x=>x.tandaId===td.id).map(x=>({ id: x.id, participantId: x.participantId ?? null, kind: x.kind, amount: x.amount, note: x.note ?? null }));
  const paidCountT = paysOut.filter(x=>x.status==="paid").length;
  const balances = {
    aportacion: Math.round(paidCountT * td.amountPerQuincena * 100) / 100,
    fondo: Math.round(fundEntriesOut.filter(x=>x.kind==="fondo").reduce((s,x)=>s+x.amount,0)*100)/100,
    multasPendientes: Math.round(finesOut.filter(x=>x.status==="pendiente").reduce((s,x)=>s+x.amount,0)*100)/100,
    multasCobradas: Math.round(fundEntriesOut.filter(x=>x.kind==="multa").reduce((s,x)=>s+x.amount,0)*100)/100,
  };
  const elapsedDays = Math.max(0, dayDiff(todayStr, td.startDate));
  const attIndex = Math.min(td.participantCount - 1, Math.floor(elapsedDays / cadence));
  const attCal = calendar[attIndex] || { index: 0, date: td.startDate, receiverName: null, receiverId: null, amount: Math.round(td.amountPerQuincena*Math.max(0, td.participantCount-1)*100)/100 };
  const attendance = {
    index: attIndex, date: attCal.date, receiverName: attCal.receiverName, receiverId: attCal.receiverId, amount: attCal.amount,
    items: parts.map(pt=>{
      const pay = paysOut.find(x=>x.participantId===pt.id && x.quincenaIndex===attIndex);
      let status = pay?.status || "pending";
      if (status === "pending" && attCal.date < todayStr) status = "late";
      // Regla «pagas 5, recibes 5» (2026-12-11): el receptor no paga en su
      // propio periodo — su fila es exenta, no «pendiente» ni «atrasado».
      if (isExemptCell(td.id, pt.id, attIndex)) status = "exento";
      return { participantId: pt.id, name: pt.name, status, paidDate: pay?.paidDate ?? null, proofUrl: pay?.proofUrl ?? null, proofUrls: pay?.proofUrls ?? [], proofAmount: pay?.proofAmount ?? null, proofAmounts: pay?.proofAmounts ?? [], verified: pay?.verified ?? 0, reference: pay?.reference ?? null, verifiedByName: pay?.verifiedByName ?? null, verifiedAt: pay?.verifiedAt ?? null, fineAmount: pay?.fineAmount ?? 0 };
    }),
  };
  const replacementPendingById = replacementPendingMap(td, parts, paysForTanda, participantExtras, todayStr);
  // Visibilidad de la tarjeta simulada (2026-11-26): los últimos 4 solo
  // viajan a la propia fila de quien llama y al Organizador o al
  // administrador del hogar; los demás participantes reciben null.
  const callerEmail = (ctx.user.email || "").trim().toLowerCase();
  const myPartRow = callerEmail ? parts.find(pp => (pp.email || "").trim().toLowerCase() === callerEmail) ?? null : null;
  const isOrganizerViewer = (myPartRow?.role === "organizador") || (opts.myProfileId != null && td.organizerProfileId === opts.myProfileId);
  return { id: td.id, householdId: td.householdId, isAdmin: opts.isAdmin, myProfileId: opts.myProfileId, name: td.name, participantCount: td.participantCount, amountPerQuincena: td.amountPerQuincena, startDate: td.startDate, potPerQuincena: Math.round(td.amountPerQuincena*Math.max(0, td.participantCount-1)*100)/100, organizerName: orgName, organizerProfileId: td.organizerProfileId ?? null, frequency: td.frequency || "quincenal", cadenceDays: cadence, drawMode: td.drawMode || "random", coverageRule: (td as unknown as { coverageRule?: string }).coverageRule || "fondo", fineAmount: (td as unknown as { fineAmount?: number }).fineAmount ?? 0, meetingDay: (td as unknown as { meetingDay?: string }).meetingDay || "", treasurerProfileId: (td as unknown as { treasurerProfileId?: number | null }).treasurerProfileId ?? null, treasurerName, substituteProfileId: (td as unknown as { substituteProfileId?: number | null }).substituteProfileId ?? null, substituteName, turnsLocked: (td as unknown as { turnsLocked?: number }).turnsLocked ?? 0, importance: rows.tandaImportances.get(td.id) ?? 3, kind: tandaKinds.get(td.id) ?? "ordinaria", organizerRating, ratings: orgRatingsR.filter(r=>r.tandaId===td.id).map(r=>({ id: r.id, raterName: r.raterName, stars: r.stars, comment: r.comment ?? null })), invitations: tandaInvsR.filter(i=>i.tandaId===td.id).map(i=>({ id: i.id, email: i.email, invitedName: i.invitedName ?? null, status: i.status })), participants: parts.map(x=>{ const ex = participantExtras.get(x.id); const isOwnRow = callerEmail !== "" && (x.email || "").trim().toLowerCase() === callerEmail; return { id: x.id, name: x.name, email: x.email ?? null, drawOrder: x.drawOrder ?? null, fixedDrawOrder: rows.fixedDrawOrders.get(x.id) ?? null, cardLast4: (isOwnRow || opts.isAdmin || isOrganizerViewer) ? (x.cardLast4 ?? null) : null, joinedDate: x.joinedDate ?? null, role: (x as unknown as { role?: string }).role || "participante", excluded: (x as unknown as { excluded?: number }).excluded ?? 0, extraDrawOrder: ex?.extraDrawOrder ?? null, replacesParticipantId: ex?.replacesParticipantId ?? null, replacementPending: replacementPendingById.get(x.id) ?? 0, stats: statsForName(x.name) }; }), calendar, payments: paysOut, fines: finesOut, votes: votesOut, deliveries: deliveriesOut, fundEntries: fundEntriesOut, balances, attendance };
}

// El organizador de una tanda también participa en ella: paga cada
// periodo y recibe un periodo en el sorteo. Al crear la tanda el
// formulario solo pide el número de participantes, así que el organizador
// no quedaba como fila de participante: la tanda mostraba «2
// participantes» (el objetivo) con una sola fila real, el botón «Hacer
// sorteo» quedaba deshabilitado sin explicar por qué y el sorteo no podía
// correr (caso «Tanda Smoke», 2026-11-19). Esta función agrega la fila
// del organizador (rol «organizador») cuando falta y hay un hueco libre;
// nunca supera participantCount ni duplica una fila existente. Devuelve
// las filas de participantes actualizadas.
async function ensureOrganizerParticipant(
  db: Ctx["db"],
  td: { id: number; householdId: number; participantCount: number; organizerProfileId?: number | null; organizerName?: string | null },
  // Latencia (punto 3): assembleTandaView ya trae los participantes del
  // hogar leídos; se reutilizan en vez de releer los de la tanda (1 viaje
  // por tanda armada). Sin precarga se comporta como antes.
  preloadedParts?: (typeof schema.tandaParticipants.$inferSelect)[],
) {
  const parts = preloadedParts ?? await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, td.id));
  if (parts.length >= td.participantCount) return parts;
  let orgName: string | null = (td.organizerName || "").trim() || null;
  let orgEmail: string | null = null;
  if (td.organizerProfileId != null) {
    const prs = await db.select().from(schema.profiles).where(eq(schema.profiles.id, td.organizerProfileId));
    if (prs[0]) {
      orgName = `${prs[0].name} ${prs[0].lastName || ""}`.trim() || orgName;
      orgEmail = (prs[0].email || "").trim().toLowerCase() || null;
    }
  }
  if (!orgName) return parts;
  const key = orgName.trim().toLowerCase();
  const exists = parts.some(
    (p) => (orgEmail && (p.email || "").trim().toLowerCase() === orgEmail) || p.name.trim().toLowerCase() === key,
  );
  if (exists) return parts;
  const nowD = new Date();
  const joined = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, "0")}-${String(nowD.getDate()).padStart(2, "0")}`;
  await db.insert(schema.tandaParticipants).values({
    householdId: td.householdId,
    tandaId: td.id,
    name: orgName.trim(),
    email: orgEmail,
    role: "organizador",
    joinedDate: joined,
  });
  return await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, td.id));
}

// ---- Gastos recurrentes: fechas de vencimiento (funciones puras) ----
// Fechas en texto YYYY-MM-DD, en UTC como el resto del servidor
// (saveBudget usa el mismo todayUtc). Mensual: mismo día del mes,
// ajustado al último día si no existe (31 → 30 o 28/29). Semanal:
// mismo día de la semana. Quincenal: cada 14 días desde startDate.
function ymdParts(s: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, m: mo, d };
}
function ymdToString(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function ymdAddDays(s: string, n: number): string {
  const p = ymdParts(s);
  if (!p) return s;
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return ymdToString(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
function ymdWeekday(s: string): number {
  const p = ymdParts(s);
  if (!p) return 0;
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
}
function dateDiffDays(a: string, b: string): number {
  const pa = ymdParts(a), pb = ymdParts(b);
  if (!pa || !pb) return 0;
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}
function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
type RecurringRuleRow = typeof schema.recurringRules.$inferSelect;
// Fechas de vencimiento de una regla en (fromExclusive, toInclusive],
// desde startDate y hasta endDate si lo tiene. Sin tope de cantidad: el
// llamador acota el intervalo (la revisión diaria solo mira hasta hoy).
function recurringDueDates(rule: RecurringRuleRow, fromExclusive: string, toInclusive: string): string[] {
  const out: string[] = [];
  const start = rule.startDate;
  const end = rule.endDate ?? "9999-12-31";
  if (toInclusive < start || fromExclusive >= end) return out;
  let first = start;
  if (fromExclusive >= first) first = ymdAddDays(fromExclusive, 1);
  if (first > toInclusive || first > end) return out;
  if (rule.frequency === "weekly") {
    const wd = rule.weekday ?? ymdWeekday(start);
    let d = ymdAddDays(first, (wd - ymdWeekday(first) + 7) % 7);
    while (d <= toInclusive && d <= end) { out.push(d); d = ymdAddDays(d, 7); }
  } else if (rule.frequency === "biweekly") {
    let k = 0;
    if (first > start) k = Math.ceil(dateDiffDays(start, first) / 14);
    let d = ymdAddDays(start, 14 * k);
    while (d <= toInclusive && d <= end) { out.push(d); d = ymdAddDays(d, 14); }
  } else {
    const dom = rule.dayOfMonth ?? ymdParts(start)?.d ?? 1;
    const p = ymdParts(first);
    if (!p) return out;
    let y = p.y, m = p.m;
    for (;;) {
      const cand = ymdToString(y, m, Math.min(dom, daysInMonth(y, m)));
      if (cand > toInclusive || cand > end) break;
      if (cand >= first) out.push(cand);
      if (m === 12) { y += 1; m = 1; } else { m += 1; }
    }
  }
  return out;
}
// Marca como leídos los avisos de gasto recurrente de esta regla y fecha
// para este usuario (el cuerpo lleva el concepto, el importe y la fecha
// o «vence hoy»: con eso se distingue una fecha de otra).
async function markRecurringNotifRead(ctx: Ctx, householdId: number, rule: { concept: string; amount: number }, dueDate: string) {
  try {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const marker = `${rule.concept} de ${moneyShort(rule.amount)}`;
    const dateMarker = dueDate === todayUtc ? "vence hoy" : (fmtDateEs(dueDate) ?? dueDate);
    const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, householdId), eq(schema.notifications.userId, ctx.user.id), eq(schema.notifications.type, "gasto_recurrente"), eq(schema.notifications.isRead, 0)));
    const ids = rows.filter((r) => r.body.includes(marker) && (r.body.includes("vence hoy") || r.body.includes(dateMarker))).map((r) => r.id);
    if (ids.length > 0) await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(inArray(schema.notifications.id, ids));
  } catch { /* el aviso ya no estorba: la ocurrencia quedó resuelta */ }
}
// Revisión diaria de vencimientos: una ocurrencia pendiente y un aviso
// por cada fecha vencida no avisada de las reglas activas del hogar.
// Idempotente: la UNIQUE (rule_id, due_date) es la guarda final y
// lastPromptedDate es la marca de agua. Solo se avisan vencimientos de
// los últimos 90 días (una regla creada hace un año no inunda la
// campana con 12 avisos). Las reglas con la cuenta o la categoría
// borradas («Revisar») no generan avisos hasta corregirse. Nunca
// bloquea la app: si las tablas aún no existen, no pasa nada.
async function checkDueRecurringInternal(ctx: Ctx, householdId: number): Promise<{ created: number }> {
  let created = 0;
  try {
    const db = ctx.db;
    const todayUtc = new Date().toISOString().slice(0, 10);
    const rules = await db.select().from(schema.recurringRules).where(and(eq(schema.recurringRules.householdId, householdId), eq(schema.recurringRules.isActive, 1)));
    if (rules.length === 0) return { created: 0 };
    const accs = await db.select().from(schema.accounts).where(eq(schema.accounts.householdId, householdId));
    const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, householdId));
    const floor = ymdAddDays(todayUtc, -90);
    for (const rule of rules) {
      const account = accs.find((a) => a.id === rule.accountId);
      const category = rule.categoryId != null ? cats.find((c) => c.id === rule.categoryId) : undefined;
      if (!account || (rule.categoryId != null && !category)) continue;
      const from = [rule.lastPromptedDate ?? "0000-00-00", floor].sort().pop()!;
      const dues = recurringDueDates(rule, from, todayUtc);
      let maxDue: string | null = null;
      for (const due of dues) {
        let inserted: { id: number } | undefined;
        try {
          [inserted] = await db.insert(schema.recurringOccurrences).values({ ruleId: rule.id, dueDate: due, status: "pending" }).returning({ id: schema.recurringOccurrences.id });
        } catch { inserted = undefined; }
        if (!inserted) continue;
        const body = due === todayUtc
          ? `Tu ${rule.concept} de ${moneyShort(rule.amount)} vence hoy — ¿la registro?`
          : `Tu ${rule.concept} de ${moneyShort(rule.amount)} venció el ${fmtDateEs(due) ?? due} — ¿la registro?`;
        if (!(await unreadAlertExists(ctx, householdId, "gasto_recurrente", `${rule.concept} de ${moneyShort(rule.amount)}`))) {
          await notifyHousehold(ctx, householdId, { type: "gasto_recurrente", title: "Gasto recurrente por confirmar", body, amount: rule.amount, target: "recurrentes" });
        }
        created++;
        maxDue = due;
      }
      if (maxDue) await db.update(schema.recurringRules).set({ lastPromptedDate: maxDue }).where(eq(schema.recurringRules.id, rule.id));
    }
  } catch { /* los avisos nunca bloquean la app */ }
  return { created };
}

// Validación de la fecha límite de un fondo (arreglo #94): la fecha
// debe ser real (día/mes/año válidos: 2026-02-30 no existe, 2026-13-40
// tampoco) y no puede ser anterior a un mes atrás — ese es el candado.
// El servidor usa la fecha UTC del día; el cliente aplica el mismo
// límite con la fecha del dispositivo.
function parseRealFundDate(s: string): { y: number; m: number; d: number } | null {
  const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!mt) return null;
  const y = Number(mt[1]); const m = Number(mt[2]); const d = Number(mt[3]);
  if (m < 1 || m > 12 || d < 1) return null;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > dim) return null;
  return { y, m, d };
}
function oneMonthAgoISO(today: Date): string {
  let y = today.getUTCFullYear(); let m = today.getUTCMonth() - 1;
  if (m < 0) { m = 11; y -= 1; }
  const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const d = Math.min(today.getUTCDate(), dim);
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function validateFundTargetDate(targetDate: string | undefined): void {
  if (targetDate === undefined || targetDate === "") return;
  if (!parseRealFundDate(targetDate)) throw new Error("La fecha límite no es una fecha real. Revise el día, el mes y el año.");
  if (targetDate < oneMonthAgoISO(new Date())) throw new Error("La fecha límite no puede ser anterior a un mes atrás.");
}

// Descuento del pago de tanda desde una cuenta elegida (2026-12-02):
// el pago guarda en tanda_payments.movement_id (SQL
// supabase/add-tanda-payment-movement.sql) el movimiento que crea en el
// hogar de quien paga. Sin esa columna, el descuento no se crea y el pago
// se guarda como hoy. El movimiento se crea al CONFIRMAR el pago, no al
// verificarse: el dinero ya salió cuando se pagó. La verificación del
// organizador/tesorero no cambia: sigue mirando la foto.
async function readPaymentMovementLink(db: Ctx["db"], paymentId: number): Promise<number | null | undefined> {
  // undefined = columna ausente (función apagada); null = sin enlace.
  try {
    const res = (await db.execute(sql`SELECT movement_id FROM tanda_payments WHERE id = ${paymentId}`)) as unknown as { rows?: { movement_id: number | null }[] } | { movement_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    return rows[0]?.movement_id ?? null;
  } catch { return undefined; }
}
async function writePaymentMovementLink(db: Ctx["db"], paymentId: number, movementId: number | null): Promise<boolean> {
  try {
    await db.execute(sql`UPDATE tanda_payments SET movement_id = ${movementId} WHERE id = ${paymentId}`);
    return true;
  } catch { return false; }
}
async function readPaymentProofAmount(db: Ctx["db"], paymentId: number): Promise<number | null> {
  try {
    const res = (await db.execute(sql`SELECT proof_amount FROM tanda_payments WHERE id = ${paymentId}`)) as unknown as { rows?: { proof_amount: number | null }[] } | { proof_amount: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    return rows[0]?.proof_amount ?? null;
  } catch { return null; }
}
async function deleteMovementAndReversals(db: Ctx["db"], movementId: number): Promise<void> {
  // Como deleteMovement: la reversión muere con el original.
  await db.delete(schema.movements).where(eq(schema.movements.reversalOfId, movementId));
  await db.delete(schema.movements).where(eq(schema.movements.id, movementId));
}
// Al borrar una tanda, sus pagos dejan de existir y los movimientos que
// crearon deben borrarse también (si no, el gasto quedaría huérfano).
async function deleteTandaPaymentMovements(db: Ctx["db"], tandaId: number): Promise<void> {
  let ids: number[] = [];
  try {
    const res = (await db.execute(sql`SELECT movement_id FROM tanda_payments WHERE tanda_id = ${tandaId} AND movement_id IS NOT NULL`)) as unknown as { rows?: { movement_id: number | null }[] } | { movement_id: number | null }[];
    const rows = Array.isArray(res) ? res : (res.rows ?? []);
    ids = rows.map((r) => r.movement_id).filter((v): v is number => v != null);
  } catch { return; /* columna aún no creada */ }
  for (const id of ids) await deleteMovementAndReversals(db, id);
}
type TandaPaymentAccount = { account: typeof schema.accounts.$inferSelect; householdId: number; callerProfileId: number | null };
// La cuenta debe pertenecer a un hogar del usuario que paga y ser visible
// para él; cuenta de otro hogar -> rechazo formal. La cuenta privada de
// otro miembro tampoco vale: solo la propia.
async function resolveTandaPaymentAccount(db: Ctx["db"], userId: string, userEmail: string, accountId: number): Promise<TandaPaymentAccount> {
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId)).limit(1);
  if (!account) throw new Error("La cuenta indicada no existe.");
  const hid = account.householdId;
  const mems = await db.select().from(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, hid), eq(schema.householdMembers.userId, userId)));
  if (mems.length === 0 || (await isTandaOnlyMember(db, userId, userEmail, hid))) throw new Error("La cuenta indicada no pertenece a un hogar suyo.");
  const [profile] = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(and(eq(schema.profiles.householdId, hid), eq(schema.profiles.userId, userId))).limit(1);
  const callerProfileId = profile?.id ?? null;
  if (account.visibility === "private" && account.ownerProfileId != null && callerProfileId !== account.ownerProfileId) throw new Error("Esa cuenta es privada y no es suya.");
  return { account, householdId: hid, callerProfileId };
}
// Categoría de gasto «Tanda» del hogar del movimiento: se crea si no
// existe (isSystem=1: la crea la app, no el usuario). Si el usuario la
// borra después, el movimiento queda sin categoría y el siguiente
// descuento la vuelve a crear.
async function ensureTandaCategory(db: Ctx["db"], householdId: number): Promise<number> {
  const cats = await db.select({ id: schema.categories.id, name: schema.categories.name, isActive: schema.categories.isActive }).from(schema.categories).where(and(eq(schema.categories.householdId, householdId), eq(schema.categories.kind, "expense")));
  const found = cats.find((c) => (c.name || "").trim().toLowerCase() === "tanda");
  if (found) {
    // M28 (2026-12-09): «Tanda» no se puede archivar; si quedó archivada
    // por la vía vieja (antes del candado), se reactiva sola al usarse.
    if (found.isActive === 0) await db.update(schema.categories).set({ isActive: 1 }).where(eq(schema.categories.id, found.id));
    return found.id;
  }
  const [cat] = await db.insert(schema.categories).values({ householdId, name: "Tanda", kind: "expense", isSystem: 1, isActive: 1, subcategories: "[]" }).returning({ id: schema.categories.id });
  if (!cat) throw new Error("No se pudo crear la categoría de la tanda.");
  return cat.id;
}
// Crea, actualiza o elimina el movimiento ligado a un pago de tanda,
// según el pago guardado (sus comprobantes y su suma) y la cuenta
// elegida. El cliente solo envía accountId (nullable): number = descontar
// de esa cuenta; null = no descontar (borra el ligado); undefined =
// conservar la cuenta ligada. Devuelve el movementId ligado o null.
// CONTRATO lector-3-fotos (2026-12-02): el pago guardará la SUMA de
// hasta 3 comprobantes en proof_amount; aquí se lee esa suma (o el monto
// del turno si aún no hay lectura).
async function syncTandaPaymentMovement(ctx: Ctx, input: {
  tanda: { id: number; name: string; householdId: number; amountPerQuincena: number };
  paymentId: number;
  status: string;
  paidDate: string | null;
  accountId?: number | null;
  userId: string;
  userEmail: string;
  // Comprobante compartido (2026-12-15): el proof_amount de cada pago
  // guarda el importe completo leído ($2,000), pero el descuento es una
  // cuota por pago ($1,000 + $1,000). Sin override, como hoy: la suma
  // leída o el monto del turno.
  amountOverride?: number;
}): Promise<number | null> {
  const db = ctx.db;
  const { tanda, paymentId, status, paidDate, accountId, userId, userEmail } = input;
  const link = await readPaymentMovementLink(db, paymentId);
  if (link === undefined) return null; // columna aún no creada: sin descuento
  const existingId = link ?? null;
  const existing = existingId != null ? (await db.select().from(schema.movements).where(eq(schema.movements.id, existingId)).limit(1))[0] ?? null : null;
  if (status !== "paid" || accountId === null) {
    if (existing) await deleteMovementAndReversals(db, existing.id);
    if (existingId != null) await writePaymentMovementLink(db, paymentId, null);
    return null;
  }
  // Si el movimiento ligado fue revertido, el enlace queda roto: se borra
  // original + reversión y se crea un movimiento nuevo.
  let linked = existing;
  if (linked) {
    const rev = await db.select({ id: schema.movements.id }).from(schema.movements).where(eq(schema.movements.reversalOfId, linked.id)).limit(1);
    if (rev.length > 0) { await deleteMovementAndReversals(db, linked.id); linked = null; }
  }
  const proofAmount = await readPaymentProofAmount(db, paymentId);
  const amount = input.amountOverride != null && input.amountOverride > 0 ? input.amountOverride : proofAmount != null && proofAmount > 0 ? proofAmount : tanda.amountPerQuincena;
  const now = new Date();
  const date = paidDate ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const concept = `Pago tanda — ${tanda.name}`;
  let mvHouseholdId: number; let mvAccountId: number | null; let mvVisibility: "private" | "shared"; let mvProfileId: number | null;
  if (typeof accountId === "number") {
    const res = await resolveTandaPaymentAccount(db, userId, userEmail, accountId);
    mvHouseholdId = res.householdId; mvAccountId = accountId; mvVisibility = res.account.visibility; mvProfileId = res.account.ownerProfileId ?? res.callerProfileId;
  } else if (linked) {
    mvHouseholdId = linked.householdId; mvAccountId = linked.accountId ?? null; mvVisibility = linked.visibility; mvProfileId = linked.profileId ?? null;
  } else {
    return null; // sin cuenta elegida ni movimiento ligado: nada que hacer
  }
  // El importe va en moneda del hogar de la tanda; el movimiento se guarda
  // en moneda del hogar del movimiento (igual que saveMovement).
  const tandaCurrency = await householdCurrencyOf(db, tanda.householdId);
  const mvCurrency = await householdCurrencyOf(db, mvHouseholdId);
  const sameHousehold = linked != null && linked.householdId === mvHouseholdId;
  const { equivalent, fx } = await resolveMovementConversion(db, { householdId: mvHouseholdId, householdCurrency: mvCurrency, movementCurrency: tandaCurrency, amount, type: "expense", toAccountId: null, destCurrency: null, currencyProvided: true, existingId: sameHousehold && linked ? linked.id : undefined });
  if (linked && sameHousehold) {
    // Al actualizar solo se tocan los campos que derivan del pago o de la
    // cuenta (monto, cuenta, fecha, concepto, visibilidad, perfil); la
    // categoría/subcategoría no se tocan: si el usuario las editó en
    // Movimientos, su clasificación se respeta.
    await db.update(schema.movements).set({ amount: equivalent, ...(mvAccountId != null ? { accountId: mvAccountId } : {}), date, concept, visibility: mvVisibility, profileId: mvProfileId }).where(eq(schema.movements.id, linked.id));
    if (fx) await writeMovementFx(db, linked.id, fx);
    return linked.id;
  }
  if (linked) await deleteMovementAndReversals(db, linked.id);
  if (mvAccountId == null) return null;
  const categoryId = await ensureTandaCategory(db, mvHouseholdId);
  const [mv] = await db.insert(schema.movements).values({ householdId: mvHouseholdId, type: "expense", amount: equivalent, concept, accountId: mvAccountId, toAccountId: null, categoryId, subcategory: null, date, visibility: mvVisibility, profileId: mvProfileId, receiptBlobKey: null, reversalOfId: null }).returning({ id: schema.movements.id });
  if (!mv) return null;
  if (fx) await writeMovementFx(db, mv.id, fx);
  await writePaymentMovementLink(db, paymentId, mv.id);
  await logActivity(ctx, mvHouseholdId, "Pago de tanda descontado", `${concept} · $${equivalent}`);
  return mv.id;
}

// Borrado completo de un hogar (2026-12-05, extraído de resetAllData
// sin cambiar su comportamiento): borra todos los registros del hogar,
// sus fotos guardadas, sus perfiles, sus membresías y el hogar mismo.
// Lo usan resetAllData («Reiniciar la aplicación», que conserva la
// sesión) y deleteMyAccount (borrado de cuenta, que además borra la
// cuenta de acceso). El orden importa: los avisos (FK a households) van
// antes del hogar, o el borrado falla con 23503.
async function deleteHouseholdCompletely(db: Ctx["db"], blobs: Ctx["blobs"], hid: number): Promise<void> {
  // Los votos de acuerdos no llevan householdId: se eliminan por cada acuerdo del hogar.
  const ags = await db.select().from(schema.agreements).where(eq(schema.agreements.householdId, hid));
  for (const a of ags) await db.delete(schema.agreementVotes).where(eq(schema.agreementVotes.agreementId, a.id));

  await db.delete(schema.tandaPayments).where(eq(schema.tandaPayments.householdId, hid));
  try { await db.delete(schema.tandaFines).where(eq(schema.tandaFines.householdId, hid)); await db.delete(schema.tandaVotes).where(eq(schema.tandaVotes.householdId, hid)); await db.delete(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.householdId, hid)); await db.delete(schema.tandaFundEntries).where(eq(schema.tandaFundEntries.householdId, hid)); } catch { /* tablas v3 aún no creadas */ }
  await db.delete(schema.tandaParticipants).where(eq(schema.tandaParticipants.householdId, hid));
  await db.delete(schema.tandaInvitations).where(eq(schema.tandaInvitations.householdId, hid));
  await db.delete(schema.organizerRatings).where(eq(schema.organizerRatings.householdId, hid));
  await db.delete(schema.tandas).where(eq(schema.tandas.householdId, hid));
  await db.delete(schema.movements).where(eq(schema.movements.householdId, hid));
  try { await db.delete(schema.goalPlans).where(eq(schema.goalPlans.householdId, hid)); } catch { /* tabla aún no creada */ }
  try { await db.delete(schema.spendingAdjustments).where(eq(schema.spendingAdjustments.householdId, hid)); } catch { /* tabla aún no creada */ }
  try { const ccs = await db.select({ id: schema.cashCounts.id }).from(schema.cashCounts).where(eq(schema.cashCounts.householdId, hid)); for (const c of ccs) await db.delete(schema.cashCountLines).where(eq(schema.cashCountLines.countId, c.id)); await db.delete(schema.cashCounts).where(eq(schema.cashCounts.householdId, hid)); } catch { /* tablas aún no creadas */ }
  await db.delete(schema.fundMovements).where(eq(schema.fundMovements.householdId, hid));
  await db.delete(schema.funds).where(eq(schema.funds.householdId, hid));
  await db.delete(schema.budgets).where(eq(schema.budgets.householdId, hid));
  await db.delete(schema.goals).where(eq(schema.goals.householdId, hid));
  await db.delete(schema.agreements).where(eq(schema.agreements.householdId, hid));
  await db.delete(schema.patrimonyItems).where(eq(schema.patrimonyItems.householdId, hid));
  await db.delete(schema.accounts).where(eq(schema.accounts.householdId, hid));
  await db.delete(schema.invitations).where(eq(schema.invitations.householdId, hid));
  await db.delete(schema.invitationTokens).where(eq(schema.invitationTokens.householdId, hid));
  await db.delete(schema.categories).where(eq(schema.categories.householdId, hid));
  await db.delete(schema.activityLog).where(eq(schema.activityLog.householdId, hid));
  // Los avisos del hogar (tabla notifications, FK a households): se
  // borran antes del hogar, o el borrado del hogar falla con 23503.
  // Si la tabla aún no existe (falta correr notifications.sql), el
  // reinicio sigue igual que antes: sin avisos que borrar.
  try { await db.delete(schema.notifications).where(eq(schema.notifications.householdId, hid)); } catch { /* tabla aún no creada */ }

  // Las fotografías guardadas (comprobantes de movimientos y comprobantes de pago de tandas)
  // también se eliminan: el reinicio es completo, sin archivos huérfanos.
  for (const prefix of [`receipts/${hid}/`, `tanda-proofs/${hid}/`]) {
    try { const metas = await blobs.list(prefix); for (const m of metas) { try { await blobs.delete(m.key); } catch { /* el archivo ya no existía */ } } } catch { /* sin archivos que eliminar */ }
  }

  // Al final se borra el hogar completo: todos los perfiles, la membresía
  // y el hogar.
  await db.delete(schema.profiles).where(eq(schema.profiles.householdId, hid));
  await db.delete(schema.householdMembers).where(eq(schema.householdMembers.householdId, hid));
  await db.delete(schema.households).where(eq(schema.households.id, hid));
}

// Salida de un usuario de un hogar COMPARTIDO al borrar su cuenta
// (2026-12-05): el hogar y los datos compartidos se quedan; solo se
// van los datos personales del que se va. Regla documentada:
//  - Si quien se va es el administrador, el rol pasa a otro miembro
//    adulto (el más antiguo); si no hay adultos con perfil, al miembro
//    con perfil más antiguo. Si ningún otro miembro tiene perfil, el
//    hogar queda sin administrador (huérfano, como los que deja la
//    limpieza de cuentas); nunca se promueve a un invitado solo de
//    tanda, que ni siquiera ve el hogar. El dueño (ownerUserId) pasa al
//    nuevo administrador solo cuando quien se va era el dueño.
//  - Se borran: su membresía, sus perfiles del hogar, sus cuentas
//    PRIVADAS y sus movimientos PRIVADOS, y sus avisos del hogar.
//  - Se quedan: movimientos, cuentas, presupuestos, fondos, metas,
//    tandas, patrimonio, acuerdos y categorías COMPARTIDOS (son del
//    hogar, no suyos), las reglas de categoría (configuración del
//    hogar) y su participación en tandas por correo (el organizador
//    puede excluirlo; borrarla rompería el orden de la tanda).
//  - Sus perfiles de invitado solo de tanda en OTROS hogares no se
//    tocan: no es miembro de esos hogares y su perfil es parte de los
//    datos compartidos de ese hogar.
async function leaveHousehold(db: Ctx["db"], hid: number, userId: string, selfRole: "admin" | "member"): Promise<void> {
  const myProfiles = await db.select().from(schema.profiles).where(and(eq(schema.profiles.householdId, hid), eq(schema.profiles.userId, userId)));
  const myProfileIds = myProfiles.map((p) => p.id);
  const others = await db.select().from(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, hid), ne(schema.householdMembers.userId, userId)));
  if (selfRole === "admin" && others.length > 0) {
    const withKind: { member: (typeof others)[number]; kind: string | null }[] = [];
    for (const o of others) {
      const prof = o.profileId
        ? (await db.select().from(schema.profiles).where(eq(schema.profiles.id, o.profileId)).limit(1))[0]
        : (await db.select().from(schema.profiles).where(and(eq(schema.profiles.householdId, hid), eq(schema.profiles.userId, o.userId))).limit(1))[0];
      withKind.push({ member: o, kind: prof?.kind ?? null });
    }
    const nextAdmin = withKind.find((x) => x.kind === "adult")?.member ?? withKind.find((x) => x.kind !== null)?.member ?? null;
    if (nextAdmin) {
      await db.update(schema.householdMembers).set({ role: "admin" }).where(eq(schema.householdMembers.id, nextAdmin.id));
      if (nextAdmin.profileId) await db.update(schema.profiles).set({ role: "admin" }).where(eq(schema.profiles.id, nextAdmin.profileId));
      const hh = (await db.select().from(schema.households).where(eq(schema.households.id, hid)).limit(1))[0];
      if (hh?.ownerUserId === userId) await db.update(schema.households).set({ ownerUserId: nextAdmin.userId }).where(eq(schema.households.id, hid));
    }
  }
  if (myProfileIds.length > 0) {
    const myPrivateAccounts = await db.select().from(schema.accounts).where(and(eq(schema.accounts.householdId, hid), eq(schema.accounts.visibility, "private"), inArray(schema.accounts.ownerProfileId, myProfileIds)));
    const myPrivateAccountIds = myPrivateAccounts.map((a) => a.id);
    if (myPrivateAccountIds.length > 0) {
      await db.delete(schema.movements).where(and(eq(schema.movements.householdId, hid), or(and(inArray(schema.movements.profileId, myProfileIds), eq(schema.movements.visibility, "private")), inArray(schema.movements.accountId, myPrivateAccountIds))));
    } else {
      await db.delete(schema.movements).where(and(eq(schema.movements.householdId, hid), inArray(schema.movements.profileId, myProfileIds), eq(schema.movements.visibility, "private")));
    }
    if (myPrivateAccountIds.length > 0) await db.delete(schema.accounts).where(inArray(schema.accounts.id, myPrivateAccountIds));
    await db.delete(schema.profiles).where(inArray(schema.profiles.id, myProfileIds));
  }
  try { await db.delete(schema.notifications).where(and(eq(schema.notifications.householdId, hid), eq(schema.notifications.userId, userId))); } catch { /* tabla aún no creada */ }
  await db.delete(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, hid), eq(schema.householdMembers.userId, userId)));
}

// ---- Restablecer desde respaldo (seguro 2, paso 6): ayudantes ----
// Tamaño máximo del archivo de respaldo que acepta el restablecimiento
// (mismo orden que el exportador y que la metadata SAT: 5 MB; el cuerpo
// JSON de la función en Vercel admite ~4,5 MB, así que 4 MB es el tope
// seguro). Coerciones defensivas para las filas del archivo: un valor
// malo se sustituye por su valor seguro (o se omite la fila y se cuenta
// como aviso); nunca se inventa un dato ni se rompe el restablecimiento.
const MAX_BACKUP_BYTES = 4_000_000;
const NEW_V2_SECTIONS: { key: string; label: string }[] = [
  { key: "invoices", label: "Facturas" },
  { key: "satValidations", label: "Validaciones SAT" },
  { key: "diotProviders", label: "Proveedores DIOT" },
  { key: "cashCounts", label: "Arqueos" },
  { key: "categoryRules", label: "Reglas de auto-categorización" },
  { key: "spendingAdjustments", label: "Propuestas de ajuste" },
];
const rbNum = (v: unknown, fallback = 0): number => { const n = typeof v === "number" ? v : Number(v); return Number.isFinite(n) ? n : fallback; };
const rbInt = (v: unknown, fallback: number | null = null): number | null => { const n = typeof v === "number" ? v : Number(v); return Number.isInteger(n) ? n : fallback; };
const rbStr = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const rbStrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const rbBool = (v: unknown, fallback: boolean | null = null): boolean | null => (typeof v === "boolean" ? v : fallback);
const rbDate = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const rbDateTime = (v: unknown): string | null => { if (typeof v !== "string" || v === "") return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const rbDateObj = (v: unknown): Date | null => { const s = rbDateTime(v); return s ? new Date(s) : null; };
const rbEnum = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);
// Esquema suelto del archivo de respaldo: valida la forma (versión,
// hogar y secciones como arreglos de objetos) y deja que el handler
// coercione cada fila; las secciones nuevas de la v2 son opcionales
// (un archivo v1 no las trae y eso se avisa, no se rechaza).
const backupRowSchema = z.object({}).passthrough();
const backupFileSchema = z.object({
  version: z.number().int(),
  exportedAt: z.string().optional(),
  household: z.object({
    id: z.number().optional(),
    ownerUserId: z.string().nullable().optional(),
    name: z.string(),
    currency: z.string().optional(),
    cutoffDay: z.number().optional(),
    contributionRule: z.string().optional(),
    approvalRule: z.string().optional(),
    approvalThreshold: z.number().optional(),
    mode: z.string().optional(),
    createdAt: z.string().optional(),
  }).passthrough(),
  accounts: z.array(backupRowSchema).optional(),
  movements: z.array(backupRowSchema).optional(),
  funds: z.array(backupRowSchema).optional(),
  fundMovements: z.array(backupRowSchema).optional(),
  goals: z.array(backupRowSchema).optional(),
  goalPlans: z.array(backupRowSchema).optional(),
  budgets: z.array(backupRowSchema).optional(),
  categories: z.array(backupRowSchema).optional(),
  profiles: z.array(backupRowSchema).optional(),
  tandas: z.array(backupRowSchema).optional(),
  agreements: z.array(backupRowSchema).optional(),
  patrimony: z.array(backupRowSchema).optional(),
  recurrents: z.array(backupRowSchema).optional(),
  settings: z.object({ taxRegime: z.string().nullable().optional(), taxRegimeSetAt: z.string().nullable().optional() }).passthrough().optional(),
  invoices: z.array(backupRowSchema).optional(),
  satValidations: z.array(backupRowSchema).optional(),
  diotProviders: z.array(backupRowSchema).optional(),
  cashCounts: z.array(backupRowSchema).optional(),
  categoryRules: z.array(backupRowSchema).optional(),
  spendingAdjustments: z.array(backupRowSchema).optional(),
}).passthrough();

export const Actions = {
  getOverview: defineAction({
    description: "Returns the full household state with computed totals that always reconcile.",
    request: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(), householdId: z.number().int().positive().optional() }),
    response: z.object({
      household: z.object({ id: z.number(), name: z.string(), currency: z.string(), cutoffDay: z.number(), contributionRule: z.string(), approvalRule: z.string(), approvalThreshold: z.number(), mode: z.string(), isPremium: z.boolean(), lastBackupAt: z.string().nullable(), canEditApartado: z.boolean(), apartadosEnabled: z.boolean() }).nullable(),
      households: z.array(z.object({ id: z.number(), name: z.string(), role: z.string() })),
      profiles: z.array(z.object({ id: z.number(), name: z.string(), lastName: z.string().nullable(), role: z.string(), email: z.string().nullable(), kind: z.string(), dependentType: z.string().nullable(), monthlyIncome: z.number(), fixedCommitments: z.number(), capacity: z.number() })), myProfileId: z.number().nullable(), invitations: z.array(z.object({ id: z.number(), email: z.string(), invitedName: z.string().nullable(), status: z.string(), householdName: z.string(), requested: z.boolean() })),
      accounts: z.array(z.object({ id: z.number(), name: z.string(), type: z.string(), visibility: z.string(), initialBalance: z.number(), balance: z.number(), ownerProfileId: z.number().nullable(), currency: z.string(), nativeBalance: z.number(), initialBalanceOriginal: z.number().nullable(), createdAt: z.string().nullable() })),
      categories: z.array(z.object({ id: z.number(), name: z.string(), kind: z.string(), isSystem: z.number(), isActive: z.number(), subcategories: z.array(z.string()), seedSubcategories: z.array(z.string()), apartado: z.enum(["necesidades", "entretenimiento", "ahorro", "negocio"]).nullable(), apartadoSubs: z.record(z.string(), z.enum(["necesidades", "entretenimiento", "ahorro", "negocio", "sin_clasificar", "excluido"])) })),
      // Historial del mes visible (más las filas de hoy si hoy queda
      // fuera del mes visible y los originales de las reversiones que
      // aparecen en él): el resto del historial se pagina con
      // listMovements. Los resúmenes que antes se calculaban recorriendo
      // TODOS los movimientos vienen ya agregados aquí:
      // - totalMovements: filas visibles de todo el historial (con
      //   reversiones, como antes data.movements.length).
      // - monthsWithMovements: meses con movimientos visibles, YYYY-MM,
      //   de más reciente a más antiguo (alimenta el MonthPicker).
      // - defaultCashAccountId: cuenta de efectivo más usada.
      // - categoryMonthlyTotals: gasto por categoría y mes (últimos 6
      //   meses hasta el mes visible o el mes en curso, el mayor de los
      //   dos), solo filas visibles no reversadas.
      // - frequentMovements: grupos (tipo, importe, concepto
      //   normalizado) con 2 o más ocurrencias en todo el historial
      //   visible, ordenados por frecuencia; el concepto es el de la
      //   fila más reciente del grupo. Sirven para los conceptos
      //   recurrentes del Ayudante y para detectar duplicados.
      movements: z.array(movementRowSchema),
      totalMovements: z.number(),
      monthsWithMovements: z.array(z.string()),
      defaultCashAccountId: z.number().nullable(),
      categoryMonthlyTotals: z.array(z.object({ month: z.string(), categoryId: z.number().nullable(), total: z.number() })),
      frequentMovements: z.array(z.object({ type: z.string(), amount: z.number(), key: z.string(), concept: z.string(), count: z.number(), last: z.string() })),
      budgets: z.array(z.object({ id: z.number(), categoryId: z.number(), month: z.string(), amount: z.number(), visibility: z.string(), subcategory: z.string().nullable(), includePriorExpenses: z.boolean(), startDate: z.string().nullable(), spent: z.number(), remaining: z.number(), pct: z.number() })),
      funds: z.array(z.object({ id: z.number(), name: z.string(), targetAmount: z.number().nullable(), targetDate: z.string().nullable(), importance: z.number(), visibility: z.string(), balance: z.number(), createdAt: z.string() })),
      fundMovements: z.array(z.object({ id: z.number(), fundId: z.number(), type: z.string(), amount: z.number(), date: z.string(), note: z.string().nullable(), accountId: z.number().nullable() })),
      accountSummaries: z.array(z.object({ accountId: z.number(), initialBalance: z.number(), income: z.number(), expense: z.number(), transfersIn: z.number(), transfersOut: z.number(), setAsides: z.array(z.object({ fundId: z.number(), name: z.string(), amount: z.number() })), balance: z.number() })),
      goals: z.array(z.object({ id: z.number(), name: z.string(), targetAmount: z.number(), savedAmount: z.number(), targetDate: z.string().nullable(), visibility: z.string(), pct: z.number(), importance: z.number() })),
      goalPlans: z.array(z.object({ goalId: z.number(), monthlyAmount: z.number(), months: z.number(), startMonth: z.string(), dueDay: z.number(), fundId: z.number().nullable(), status: z.string(), fundBalance: z.number(), contributedThisMonth: z.number(), expectedByNow: z.number(), onTrack: z.boolean(), monthsLeft: z.number(), projectedDate: z.string().nullable(), atRisk: z.boolean(), monthsByPlan: z.number(), monthsFromZero: z.number() })),
      spendingAdjustments: z.array(z.object({ id: z.number(), goalId: z.number(), goalName: z.string(), month: z.string(), kind: z.string(), status: z.string(), overCategoryName: z.string(), overAmount: z.number(), cuts: z.array(z.object({ budgetId: z.number().nullable(), categoryId: z.number().nullable(), name: z.string(), amount: z.number(), newBudget: z.number().nullable() })), newMonthlyAmount: z.number().nullable(), newMonths: z.number().nullable(), extendedMonths: z.number(), coversAll: z.boolean(), note: z.string(), createdAt: z.string() })),
      agreements: z.array(z.object({ id: z.number(), title: z.string(), description: z.string(), status: z.string(), votes: z.array(z.object({ profileId: z.number(), vote: z.string() })) })),
      patrimony: z.array(z.object({ id: z.number(), name: z.string(), kind: z.string(), category: z.string(), value: z.number(), owner: z.string().nullable(), createdByProfileId: z.number().nullable() })),
      personal: z.object({ salary: z.number(), monthSpent: z.number(), remaining: z.number(), todaySpent: z.number(), todayCount: z.number(), byCategory: z.array(z.object({ categoryId: z.number().nullable(), name: z.string(), total: z.number(), pct: z.number() })), todayMovements: z.array(z.object({ id: z.number(), concept: z.string(), amount: z.number(), categoryId: z.number().nullable(), date: z.string() })) }),
      tandas: z.array(tandaViewSchema),
      summary: z.object({
        totalBalance: z.number(), totalInFunds: z.number(), availableFree: z.number(),
        openingBalance: z.number(), priorMonthsNet: z.number(), fundsFromAccounts: z.number(), fundsReserved: z.number(),
        monthIncome: z.number(), monthExpense: z.number(), monthNet: z.number(), monthSetAside: z.number(), totalIncome: z.number(), totalExpense: z.number(), monthInitialIncome: z.number(), priorInitialIncome: z.number(),
        sharedExpenseMonth: z.number(), unassignedNet: z.number(), totalAssets: z.number(), totalLiabilities: z.number(), netWorth: z.number(),
        salaryIncome: z.number(), salarySpent: z.number(), salaryRemaining: z.number(), hasSalaryIncome: z.number(),
        currentMonth: z.string(),
        contributions: z.array(z.object({ profileId: z.number(), name: z.string(), shouldPay: z.number(), capacity: z.number(), income: z.number(), pctShare: z.number() })),
        contributionsNote: z.string(), monthlySeries: z.array(z.object({ month: z.string(), label: z.string(), income: z.number(), expense: z.number() })),
      }),
      activity: z.array(z.object({ id: z.number(), action: z.string(), detail: z.string(), createdAt: z.string() })),
      exchangeRates: z.array(z.object({ base: z.string(), target: z.string(), rate: z.number(), date: z.string() })),
      // Paso 3 de los dos seguros: módulos apagados por el dueño (lista
      // global; sin la tabla app_settings, lista vacía).
      disabledModules: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      // Paso 3 de los dos seguros: módulos apagados por el dueño (lista
      // global; sin la tabla app_settings, lista vacía). Se lee aquí, al
      // principio, para que también la reciba quien aún no tiene hogar
      // (el invitado solo de tanda): sin hogar, la lista no es vacía por
      // defecto, es la global de verdad.
      const disabledModules = await readDisabledModules(db);
      // Mes que muestra el tablero: por defecto el mes en curso; el cliente
      // puede pedir otro mes con el selector de mes y año. Todas las cifras
      // del mes (dona, gráfica, movimientos del mes, presupuestos, reparto)
      // se calculan sobre ese mes. Lo de "hoy" (gasto del día, planes de
      // ahorro, tandas) sigue usando la fecha real.
      const now = new Date();
      const currentMonth = args.month ?? `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}`;
      const [viewYear = 2026, viewMonthNum = 1] = currentMonth.split("-").map(Number);
      // Seguridad multiusuario: en la versión de Muse había un solo hogar por
      // espacio y se tomaba "el primero de la base". Fuera de Muse hay muchos
      // hogares; el hogar es siempre el del usuario autenticado (ctx.householdId,
      // resuelto por el despachador desde household_members). Sin membresía no
      // se devuelve ningún hogar.
      // Hogares del usuario (selector de hogar): todas sus membresías, la
      // más antigua primero (mismo orden que el despachador usa por
      // defecto). El cliente muestra el control «Cambiar de hogar» solo
      // con más de un hogar; la elección se valida en el despachador, no
      // aquí. Las membresías sin hogar (huérfanas) no se listan.
      // Latencia (punto 3): el hogar activo ya viene en esta misma
      // lectura — el despachador solo deja pasar un householdId con
      // membresía — así que no se lee la fila del hogar aparte (antes
      // hhRows). Si no está en la lista, se lee como respaldo.
      const myMemberships = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.userId, ctx.user.id)).orderBy(schema.householdMembers.id);
      const myHouseholdIds = myMemberships.map(m => m.householdId);
      const myHouseholdsR = myHouseholdIds.length > 0 ? await db.select().from(schema.households).where(inArray(schema.households.id, myHouseholdIds)) : [];
      let hh = ctx.householdId == null ? undefined : myHouseholdsR.find(h => h.id === ctx.householdId);
      if (ctx.householdId != null && !hh) {
        const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, ctx.householdId)).limit(1);
        hh = hhRows[0];
      }
      if (!hh) {
        return {
          household: null, households: [], profiles: [], myProfileId: null, invitations: [], accounts: [], categories: [], movements: [], totalMovements: 0, monthsWithMovements: [], defaultCashAccountId: null, categoryMonthlyTotals: [], frequentMovements: [], budgets: [], funds: [], fundMovements: [], accountSummaries: [], goals: [], goalPlans: [], spendingAdjustments: [], agreements: [], patrimony: [],
          personal: { salary: 0, monthSpent: 0, remaining: 0, todaySpent: 0, todayCount: 0, byCategory: [], todayMovements: [] }, tandas: [], activity: [], exchangeRates: [], disabledModules, summary: { totalBalance: 0, totalInFunds: 0, availableFree: 0, openingBalance: 0, priorMonthsNet: 0, fundsFromAccounts: 0, fundsReserved: 0, monthIncome: 0, monthExpense: 0, monthNet: 0, monthSetAside: 0, totalIncome: 0, totalExpense: 0, monthInitialIncome: 0, priorInitialIncome: 0, sharedExpenseMonth: 0, unassignedNet: 0, totalAssets: 0, totalLiabilities: 0, netWorth: 0, salaryIncome: 0, salarySpent: 0, salaryRemaining: 0, hasSalaryIncome: 0, currentMonth, contributions: [], contributionsNote: "Crea tu hogar para empezar.", monthlySeries: [] },
        };
      }
      const hid = hh.id;
      // El selector «Cambiar de hogar» solo muestra hogares a los que la
      // persona pertenece de verdad: una membresía derivada solo de una
      // invitación de tanda (flujo viejo) no abre el hogar del invitador.
      // Latencia (punto 3): «solo invitado de tanda» se resuelve en
      // memoria con 4 lecturas compartidas (invitaciones aceptadas,
      // tandas, participantes, invitaciones de tanda de todos mis
      // hogares) en vez de hasta 6 por membresía en isTandaOnlyMember.
      // El dueño nunca es solo invitado: se descarta sin consultar.
      const myEmailLc = (ctx.user.email || "").trim().toLowerCase();
      const myHouseholdById = new Map(myHouseholdsR.map(h => [h.id, h]));
      const ownedIds = new Set(myHouseholdsR.filter(h => h.ownerUserId === ctx.user.id).map(h => h.id));
      const nonOwnedMemberships = myMemberships.filter(m => myHouseholdById.has(m.householdId) && !ownedIds.has(m.householdId));
      const tandaOnlyIds = new Set<number>();
      if (myEmailLc && nonOwnedMemberships.length > 0) {
        const nonOwnedIds = nonOwnedMemberships.map(m => m.householdId);
        const invAcc = await db.select().from(schema.invitations).where(and(eq(schema.invitations.status, "accepted"), inArray(schema.invitations.householdId, nonOwnedIds)));
        const tdsAll = await db.select().from(schema.tandas).where(inArray(schema.tandas.householdId, nonOwnedIds));
        const partsAll = tdsAll.length > 0 ? await db.select().from(schema.tandaParticipants).where(inArray(schema.tandaParticipants.tandaId, tdsAll.map(t => t.id))) : [];
        const tinvAcc = await db.select().from(schema.tandaInvitations).where(and(eq(schema.tandaInvitations.status, "accepted"), inArray(schema.tandaInvitations.householdId, nonOwnedIds)));
        for (const m of nonOwnedMemberships) {
          if (invAcc.some(i => i.householdId === m.householdId && (i.email || "").trim().toLowerCase() === myEmailLc)) continue;
          const myTds = tdsAll.filter(t => t.householdId === m.householdId);
          if (myTds.length === 0) continue;
          const myParts = partsAll.filter(p => myTds.some(t => t.id === p.tandaId) && (p.email || "").trim().toLowerCase() === myEmailLc && (p as unknown as { excluded?: number }).excluded !== 1);
          if (myParts.length === 0) continue;
          const myTandaIds = new Set(myParts.map(p => p.tandaId));
          if (!tinvAcc.some(ti => ti.householdId === m.householdId && myTandaIds.has(ti.tandaId))) continue;
          tandaOnlyIds.add(m.householdId);
        }
      }
      const households: { id: number; name: string; role: string }[] = [];
      for (const m of myMemberships.filter(m => myHouseholdById.has(m.householdId))) {
        if (tandaOnlyIds.has(m.householdId)) continue;
        households.push({ id: m.householdId, name: myHouseholdById.get(m.householdId)?.name ?? "", role: m.role });
      }
      // Consultas en secuencia, NO en Promise.all: con una sola conexión
      // Postgres (max: 1, pooler de Supabase en modo transacción), lanzar
      // 17 consultas a la vez atasca la conexión y la petición se cuelga
      // hasta agotar el tiempo de la función. En secuencia cada una tarda
      // milisegundos y el total sigue por debajo de 1 s.
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
      // Perfiles de MIEMBROS (regla permanente): los listados de miembros
      // (reparto, Miembros del hogar, Perfiles, «Hecho por», votación)
      // usan memberProfilesR. profilesR completo se conserva para
      // myProfileId y para las vistas de tanda (assembleTandaView), donde
      // el invitado solo de tanda SÍ aparece como participante.
      // Latencia (punto 3): householdMemberProfiles volvía a leer los
      // perfiles; se reutiliza profilesR y solo se leen las membresías.
      const memberRowsH = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, hid));
      const memberUserIdsH = new Set(memberRowsH.map(m => m.userId));
      const memberProfileIdsH = new Set(memberRowsH.map(m => m.profileId).filter((x): x is number => x != null));
      const memberProfilesR = profilesR.filter(p => p.userId == null || memberUserIdsH.has(p.userId) || memberProfileIdsH.has(p.id));
      const accountsR = await db.select().from(schema.accounts).where(eq(schema.accounts.householdId, hid));
      const catsR = await db.select().from(schema.categories).where(eq(schema.categories.householdId, hid));
      // Apartados 50/30/20: etiquetas guardadas (tolerante sin el SQL;
      // el defecto por nombre cubre lo no guardado).
      const catApartados = await readCategoryApartados(db, hid);
      const movsR = await db.select().from(schema.movements).where(eq(schema.movements.householdId, hid)).orderBy(desc(schema.movements.date), desc(schema.movements.id));
      const budgetsR = await db.select().from(schema.budgets).where(eq(schema.budgets.householdId, hid));
      // Columnas explícitas (sin target_date ni importance): con esas
      // columnas en el esquema, el select-all se rompería antes de correr
      // supabase/add-funds-target-date.sql o add-funds-importance.sql.
      // Se leen aparte, tolerantes, abajo (fundDates/fundImportances).
      const fundsR = await db.select({ id: schema.funds.id, householdId: schema.funds.householdId, name: schema.funds.name, targetAmount: schema.funds.targetAmount, visibility: schema.funds.visibility, createdAt: schema.funds.createdAt }).from(schema.funds).where(eq(schema.funds.householdId, hid));
      const fundMovsR = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.householdId, hid)).orderBy(desc(schema.fundMovements.date));
      const goalsR = await db.select().from(schema.goals).where(eq(schema.goals.householdId, hid));
      const agR = await db.select().from(schema.agreements).where(eq(schema.agreements.householdId, hid)).orderBy(desc(schema.agreements.id));
      // B-02: los votos se leen solo para los acuerdos de ESTE hogar
      // (antes se leía toda la tabla y se filtraba en memoria).
      const agIds = agR.map((a) => a.id);
      const votesR = agIds.length > 0
        ? await db.select().from(schema.agreementVotes).where(inArray(schema.agreementVotes.agreementId, agIds))
        : [];
      const patrR = await db.select().from(schema.patrimonyItems).where(eq(schema.patrimonyItems.householdId, hid));
      // Creador de cada partida (columna created_by_profile_id,
      // supabase/add-patrimony-created-by.sql): se lee igual de tolerante
      // que las columnas de tandas; sin la columna, nadie figura como
      // creador y la pantalla solo ofrece borrar al administrador.
      // Latencia (punto 3): sin partidas no hay creadores que leer.
      const patrimonyCreators = patrR.length > 0 ? await readPatrimonyCreators(db, hid) : new Map<number, number>();
      const tandasR = await db.select().from(schema.tandas).where(eq(schema.tandas.householdId, hid)).orderBy(desc(schema.tandas.id));
      // Latencia (punto 3): sin tandas no hay filas hijas que leer —
      // participantes, pagos, extras, invitaciones, multas, votos,
      // entregas y entradas de fondo salen vacíos sin viajar a la BD.
      const tandaPartsR = tandasR.length > 0 ? await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.householdId, hid)) : [];
      const tandaPaysR = tandasR.length > 0 ? await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.householdId, hid)) : [];
      // Latencia (punto 3): importe del comprobante (proof_amount,
      // supabase/add-tanda-proof-amount.sql), orden de Mercado Pago
      // (mp_order_id, supabase/add-tanda-mp-order-id.sql) y verificación
      // del pago (verified_by_profile_id/verified_at,
      // supabase/add-tanda-payment-verified-by.sql) salen de
      // tanda_payments en UNA consulta tolerante (antes 3). Sin la
      // columna, la pantalla de verificación solo muestra el monto de la
      // tanda. Si alguna columna aún no existe, las tres quedan vacías
      // hasta correr su SQL — mismo respaldo que antes para la que faltaba.
      const proofAmounts = new Map<number, number>();
      const paymentMovementAccounts = new Map<number, number>();
      const mpOrderIds = new Map<number, string>();
      const paymentVerifiedBy = new Map<number, { by: number | null; at: string | null }>();
      if (tandasR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, proof_amount, mp_order_id, verified_by_profile_id, verified_at FROM tanda_payments WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; proof_amount: number | null; mp_order_id: string | null; verified_by_profile_id: number | null; verified_at: string | null }[] } | { id: number; proof_amount: number | null; mp_order_id: string | null; verified_by_profile_id: number | null; verified_at: string | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) {
            if (row.proof_amount != null) proofAmounts.set(row.id, row.proof_amount);
            if (row.mp_order_id != null) mpOrderIds.set(row.id, row.mp_order_id);
            paymentVerifiedBy.set(row.id, { by: row.verified_by_profile_id ?? null, at: row.verified_at ?? null });
          }
        } catch { /* columnas aún no creadas */ }
        // Cuenta de donde sale cada pago de tanda (columna movement_id,
        // supabase/add-tanda-payment-movement.sql): se lee igual de
        // tolerante; sin la columna, ningún pago tiene descuento.
        try {
          const res = (await db.execute(sql`SELECT tp.id, m.account_id FROM tanda_payments tp JOIN movements m ON m.id = tp.movement_id WHERE tp.household_id = ${hid}`)) as unknown as { rows?: { id: number; account_id: number | null }[] } | { id: number; account_id: number | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) if (row.account_id != null) paymentMovementAccounts.set(row.id, row.account_id);
        } catch { /* columna aún no creada */ }
      }
      // Fotos del comprobante por pago (hasta 3, tabla
      // tanda_payment_proofs, supabase/add-tanda-payment-proofs.sql):
      // se leen igual de tolerantes; sin la tabla, cada pago trae solo
      // su primera foto y la suma.
      const proofSets = tandasR.length > 0 ? await readTandaProofSets(db, hid) : new Map<number, { keys: string[]; amounts: (number | null)[] }>();
      // Número fijo elegido para el sorteo (columna fixed_draw_order,
      // supabase/add-tanda-fixed-draw-order.sql): se lee igual de
      // tolerante; sin la columna, nadie tiene número fijo.
      // Latencia (punto 3): número fijo (fixed_draw_order,
      // supabase/add-tanda-fixed-draw-order.sql) y extras del
      // participante (extra_draw_order, replaces_participant_id,
      // supabase/add-tanda-multas-exclusion.sql) salen de
      // tanda_participants en UNA consulta tolerante (antes 2). Sin las
      // columnas, nadie tiene número fijo ni destino de turno.
      const fixedDrawOrders = new Map<number, number>();
      const participantExtras = new Map<number, { extraDrawOrder: number | null; replacesParticipantId: number | null }>();
      if (tandasR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, fixed_draw_order, extra_draw_order, replaces_participant_id FROM tanda_participants WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; fixed_draw_order: number | null; extra_draw_order: number | null; replaces_participant_id: number | null }[] } | { id: number; fixed_draw_order: number | null; extra_draw_order: number | null; replaces_participant_id: number | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) {
            if (row.fixed_draw_order != null) fixedDrawOrders.set(row.id, row.fixed_draw_order);
            participantExtras.set(row.id, { extraDrawOrder: row.extra_draw_order ?? null, replacesParticipantId: row.replaces_participant_id ?? null });
          }
        } catch { /* columnas aún no creadas */ }
      }
      // Arreglos 2026-11-26: tipo de tanda, destino del turno del excluido
      // y comprobante/verificación de multas — se leen igual de tolerantes.
      const tandaKinds = tandasR.length > 0 ? await readTandaKinds(db, hid) : new Map<number, string>();
      const fineProofs = tandasR.length > 0 ? await readFineProofs(db, hid) : new Map<number, { proofBlobKey: string | null; verified: number; fundEntryId: number | null }>();
      // Importancia 1–5 de cada tanda (columna tandas.importance,
      // supabase/add-tanda-importance.sql): se lee aparte con SQL directo
      // y en silencio si la columna aún no existe — igual que
      // fixed_draw_order. Sin la columna, todas las tandas quedan en 3 y
      // nada se fija arriba de Inicio.
      const tandaImportances = tandasR.length > 0 ? await readTandaImportances(db, hid) : new Map<number, number>();
      // Importancia 1–5 de cada meta (columna goals.importance,
      // supabase/add-goals-importance.sql): se lee aparte con SQL directo
      // y en silencio si la columna aún no existe, para que getOverview no
      // se rompa antes de correr el SQL — igual que proof_amount y
      // mp_order_id. Sin la columna, todas las metas quedan en 3 y nada
      // se fija arriba de Inicio.
      const importanceById = new Map<number, number>();
      if (goalsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, importance FROM goals WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; importance: number | null }[] } | { id: number; importance: number | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) if (row.importance != null) importanceById.set(row.id, row.importance);
        } catch { /* columna aún no creada */ }
      }
      // Fecha límite de cada fondo (columna funds.target_date,
      // supabase/add-funds-target-date.sql) e importancia 1–5
      // (funds.importance, supabase/add-funds-importance.sql): se leen
      // aparte con SQL directo y en silencio si las columnas aún no
      // existen, para que getOverview no se rompa antes de correr el SQL
      // — igual que goals.importance. Sin las columnas, los fondos quedan
      // sin fecha y en 3.
      // Latencia (punto 3): fecha límite (funds.target_date,
      // supabase/add-funds-target-date.sql) e importancia 1–5
      // (funds.importance, supabase/add-funds-importance.sql) salen de
      // funds en UNA consulta tolerante (antes 2). Sin las columnas, los
      // fondos quedan sin fecha y en 3.
      const fundDates = new Map<number, string>();
      const fundImportances = new Map<number, number>();
      if (fundsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, target_date, importance FROM funds WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; target_date: string | null; importance: number | null }[] } | { id: number; target_date: string | null; importance: number | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) {
            if (row.target_date != null) fundDates.set(row.id, row.target_date);
            if (row.importance != null) fundImportances.set(row.id, row.importance);
          }
        } catch { /* columnas aún no creadas */ }
      }
      // Conversión de moneda (alcance B): mapas de conversión de
      // movimientos y cuentas + tasas guardadas (solo lectura: NO se
      // refresca la tasa en lectura, solo al guardar).
      // Latencia (punto 3): conversión (original_amount,
      // original_currency, exchange_rate, exchange_rate_date,
      // transfer_to_amount), asignación a presupuesto (budget_id,
      // supabase/add-movement-budget-assignment.sql) y grupo de división
      // (split_group_id, supabase/split-movements.sql) de cada movimiento
      // salen de movements en UNA consulta tolerante (antes 3). Sin las
      // columnas, los tres mapas quedan vacíos — mismo respaldo que antes.
      const mvFx = new Map<number, MovementFx>();
      const movementBudgetIds = new Map<number, number>();
      const movementSplitGroups = new Map<number, string>();
      if (movsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, original_amount, original_currency, exchange_rate, exchange_rate_date, transfer_to_amount, budget_id, split_group_id FROM movements WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; original_amount: number | null; original_currency: string | null; exchange_rate: number | null; exchange_rate_date: string | null; transfer_to_amount: number | null; budget_id: number | null; split_group_id: string | null }[] } | { id: number; original_amount: number | null; original_currency: string | null; exchange_rate: number | null; exchange_rate_date: string | null; transfer_to_amount: number | null; budget_id: number | null; split_group_id: string | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) {
            mvFx.set(row.id, { originalAmount: row.original_amount, originalCurrency: row.original_currency, exchangeRate: row.exchange_rate, exchangeRateDate: row.exchange_rate_date, transferToAmount: row.transfer_to_amount });
            if (row.budget_id != null) movementBudgetIds.set(row.id, row.budget_id);
            if (row.split_group_id != null) movementSplitGroups.set(row.id, row.split_group_id);
          }
        } catch { /* columnas aún no creadas */ }
      }
      const accFx = accountsR.length > 0 ? await readAccountFx(db, hid) : new Map<number, AccountFx>();
      // IVA (add-movements-iva.sql): lectura aparte, tolerante — si las
      // columnas no existen, el mapa queda vacío y las filas traen nulos,
      // sin tocar la consulta combinada de conversión/presupuesto/grupo
      // (que seguiría funcionando como hoy).
      const mvTax = movsR.length > 0 ? await readMovementTax(db, hid) : new Map<number, MovementTax>();
      // Marca deducible (add-movements-deductible.sql, mejora #6):
      // lectura aparte, tolerante, igual que el IVA.
      const mvDed = movsR.length > 0 ? await readMovementDeductible(db, hid) : new Map<number, boolean | null>();
      const fundFx = fundMovsR.length > 0 ? await readFundMovementFx(db, hid) : new Map<number, number>();
      const storedRates = await listStoredRates(db);
      // Latencia (punto 3): qué invitaciones tienen enlace se resuelve
      // con IN en la misma consulta de invitaciones (antes una segunda
      // consulta a invitation_tokens). Se usa IN y no EXISTS porque el
      // motor de pruebas (pg-mem) no resuelve la referencia externa del
      // EXISTS; en Postgres ambas formas son equivalentes. Las
      // solicitudes de ingreso por código del hogar NO tienen token; el
      // cliente las muestra con Aprobar / Rechazar en lugar del
      // formulario de aceptación.
      const invRes = (await db.execute(sql`SELECT id, email, invited_name AS "invitedName", status, id IN (SELECT invitation_id FROM invitation_tokens) AS "hasToken" FROM invitations WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; email: string; invitedName: string | null; status: string; hasToken: boolean }[] } | { id: number; email: string; invitedName: string | null; status: string; hasToken: boolean }[];
      const invsR = (Array.isArray(invRes) ? invRes : (invRes.rows ?? [])) as { id: number; email: string; invitedName: string | null; status: string; hasToken: boolean }[];
      const invWithToken = new Set(invsR.filter(r => r.hasToken).map(r => r.id));
      const tandaInvsR = tandasR.length > 0 ? await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.householdId, hid)).orderBy(desc(schema.tandaInvitations.id)) : [];
      const orgRatingsR = tandasR.length > 0 ? await db.select().from(schema.organizerRatings).where(eq(schema.organizerRatings.householdId, hid)).orderBy(desc(schema.organizerRatings.id)) : [];
      // Tandas v3: las tablas nuevas existen solo si Heriberto ya ejecutó
      // supabase/tandas-v3.sql. Si aún no, se devuelven listas vacías y la
      // tanda se ve como antes, sin romper getOverview.
      const safeRows = async <T>(fn: () => Promise<T[]>): Promise<T[]> => { try { return await fn(); } catch { return []; } };
      const tandaFinesR = tandasR.length > 0 ? await safeRows(() => db.select().from(schema.tandaFines).where(eq(schema.tandaFines.householdId, hid))) : [];
      const tandaVotesR = tandasR.length > 0 ? await safeRows(() => db.select().from(schema.tandaVotes).where(eq(schema.tandaVotes.householdId, hid))) : [];
      const tandaDeliveriesR = tandasR.length > 0 ? await safeRows(() => db.select().from(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.householdId, hid))) : [];
      const tandaFundEntriesR = tandasR.length > 0 ? await safeRows(() => db.select().from(schema.tandaFundEntries).where(eq(schema.tandaFundEntries.householdId, hid))) : [];
      // Plan de ahorro por meta: la tabla existe solo si Heriberto ya
      // ejecutó supabase/goal-plans.sql. Si aún no, la lista sale vacía y
      // las metas se ven como antes, sin romper getOverview. Los planes se
      // leen más abajo, después de revisar los avisos, porque esa revisión
      // puede cambiar su estado (cumplido/en riesgo).

      // Reversiones: un movimiento reversado y su reversión se anulan entre sí; ninguno de los dos
      // se considera en saldos, totales, presupuestos, gráficas ni reparto. Ambos quedan visibles
      // en la lista de Movimientos con su marca, como rastro de auditoría (no se borra nada).
      const reversedIds = new Set(movsR.filter(m=>m.reversalOfId!=null).map(m=>m.reversalOfId as number));
      const activeMovs = movsR.filter(m=>m.reversalOfId==null && !reversedIds.has(m.id));

      // Privacidad a nivel de servidor (punto 5 de la auditoría): un
      // integrante ve solo los movimientos Compartidos y los suyos propios;
      // el admin del hogar ve todos. Los totales y agregados del hogar
      // (saldos, Disponible, dona por categoría, serie mensual, presupuestos)
      // se calculan con TODOS los movimientos, porque no revelan conceptos;
      // lo que se filtra son las filas que viajan al navegador (lista de
      // movimientos y movimientos del día), incluidos sus comprobantes.
      const myProfileIds = new Set(profilesR.filter(p=>p.userId===ctx.user.id).map(p=>p.id));
      // Perfil propio de la cuenta en este hogar (profiles.userId): el
      // cliente lo usa para que el perfil activo no quede siendo el de
      // otra cuenta tras aceptar una invitación en el mismo dispositivo.
      const myProfileId = profilesR.find(p=>p.userId===ctx.user.id)?.id ?? null;
      const canSeeMovement = (m: { visibility: string; profileId: number | null }): boolean =>
        ctx.userRole === "admin" || m.visibility === "shared" || (m.profileId != null && myProfileIds.has(m.profileId));

      // account balances
      const accounts = accountsR.map(a => {
        let bal = a.initialBalance;
        // Saldo en la moneda de la cuenta (alcance B): saldo inicial
        // original más los importes originales de cada movimiento. El
        // traspaso que entra usa transfer_to_amount (lo que la cuenta
        // recibió en su moneda); los aportes a fondos, su original.
        // El saldo en moneda del hogar (bal) no cambia: sigue sumando
        // movements.amount, que siempre es el equivalente.
        const accCurrency = accFx.get(a.id)?.currency ?? hh.currency;
        let nbal = accFx.get(a.id)?.initialBalanceOriginal ?? a.initialBalance;
        for (const m of activeMovs) {
          const orig = mvFx.get(m.id)?.originalAmount ?? m.amount;
          if (m.accountId === a.id) {
            if (m.type === "income") bal += m.amount;
            else if (m.type === "expense" || m.type === "debt_payment") bal -= m.amount;
            else if (m.type === "transfer") bal -= m.amount;
            if (m.type === "income") nbal += orig;
            else if (m.type === "expense" || m.type === "debt_payment") nbal -= orig;
            else if (m.type === "transfer") nbal -= orig;
          }
          if (m.toAccountId === a.id && m.type === "transfer") { bal += m.amount; nbal += mvFx.get(m.id)?.transferToAmount ?? orig; }
        }
        for (const fm of fundMovsR) {
          // fund movements linked via movements? we store accountId in fundMovements - need to fetch raw: fundMovsR has no accountId in select? it does in schema but type may include
          const anyFm = fm as unknown as { accountId?: number | null };
          if (anyFm.accountId === a.id) {
            if (fm.type === "contribution") bal -= fm.amount; else bal += fm.amount;
            const fOrig = fundFx.get(fm.id) ?? fm.amount;
            if (fm.type === "contribution") nbal -= fOrig; else nbal += fOrig;
          }
        }
        return { id: a.id, name: a.name, type: a.type, visibility: a.visibility, initialBalance: a.initialBalance, balance: Math.round(bal*100)/100, ownerProfileId: a.ownerProfileId ?? null, currency: accCurrency, nativeBalance: Math.round(nbal*100)/100, initialBalanceOriginal: accFx.get(a.id)?.initialBalanceOriginal ?? null, createdAt: createdAtIso(a.createdAt) };
      });
      const unassignedNet = Math.round(activeMovs.filter(m=>m.accountId==null).reduce((s,m)=> s + (m.type==="income"? m.amount : (m.type==="expense"||m.type==="debt_payment")? -m.amount : 0),0)*100)/100;
      const totalBalance = accounts.reduce((s,a)=>s+a.balance,0) + unassignedNet;

      const funds = fundsR.map(f => {
        const bal = fundMovsR.filter(x=>x.fundId===f.id).reduce((s,x)=> s + (x.type==="contribution"? x.amount : -x.amount),0);
        return { id: f.id, name: f.name, targetAmount: f.targetAmount ?? null, targetDate: fundDates.get(f.id) ?? null, importance: fundImportances.get(f.id) ?? 3, visibility: f.visibility, balance: Math.round(bal*100)/100, createdAt: f.createdAt instanceof Date ? f.createdAt.toISOString() : new Date(Number(f.createdAt)).toISOString() };
      });
      // #41: la lista de fondos se ordena por importancia (★5 primero, el
      // fijado arriba), desempate por creación (más antiguo primero).
      funds.sort((a, b) => (b.importance - a.importance) || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id));
      const totalInFunds = funds.reduce((s,f)=>s+f.balance,0);

      // Resumen de cada cuenta: cómo nace su saldo y cómo se descuenta
      // (módulo Cuentas y «Dónde está su dinero»). Los apartados llevan
      // una línea por fondo; las aportaciones sin cuenta no se asignan a
      // ninguna cuenta. La suma debe dar el saldo de la cuenta.
      const accountSummaries = accountsR.map(a => {
        let income = 0; let expense = 0; let transfersIn = 0; let transfersOut = 0;
        for (const m of activeMovs) {
          if (m.accountId === a.id) {
            if (m.type === "income") income += m.amount;
            else if (m.type === "expense" || m.type === "debt_payment") expense += m.amount;
            else if (m.type === "transfer") transfersOut += m.amount;
          }
          if (m.toAccountId === a.id && m.type === "transfer") transfersIn += m.amount;
        }
        const perFund = new Map<number, number>();
        for (const fm of fundMovsR) {
          const accId = (fm as unknown as { accountId?: number | null }).accountId;
          if (accId === a.id) perFund.set(fm.fundId, (perFund.get(fm.fundId) ?? 0) + (fm.type === "contribution" ? fm.amount : -fm.amount));
        }
        const setAsides = [...perFund.entries()].filter(([, v]) => Math.round(v * 100) !== 0).map(([fundId, amount]) => ({ fundId, name: fundsR.find(f => f.id === fundId)?.name ?? "Fondo", amount: Math.round(amount * 100) / 100 })).sort((x, y) => y.amount - x.amount);
        return { accountId: a.id, initialBalance: a.initialBalance, income: Math.round(income * 100) / 100, expense: Math.round(expense * 100) / 100, transfersIn: Math.round(transfersIn * 100) / 100, transfersOut: Math.round(transfersOut * 100) / 100, setAsides, balance: accounts.find(x => x.id === a.id)?.balance ?? 0 };
      });

      // Serie mensual: termina en el mes que muestra el tablero, no
      // necesariamente en el mes real.
      const viewDate = new Date(viewYear, (viewMonthNum || 1) - 1, 1);
      const monthMovs = activeMovs.filter(m=>m.date.startsWith(currentMonth));
      // Regla 2026-12-01 (Heriberto): el saldo inicial de cada cuenta
      // cuenta como INGRESO en el mes en que se creó la cuenta
      // (accounts.created_at, en moneda del hogar: el mismo valor que
      // usa el cálculo de saldo, no el original en otra moneda). El mes
      // visible suma los saldos de las cuentas creadas ese mes; los
      // demás van a meses anteriores; el acumulado los trae todos. El
      // dinero es el mismo, solo se reclasifica: totalBalance y el
      // Disponible no cambian — por eso openingBalance ya no se suma
      // aparte en la conciliación (ahora vive dentro de monthNet y
      // priorMonthsNet).
      const openingBalance = accountsR.reduce((s,a)=>s+a.initialBalance,0);
      const monthInitialIncome = accountsR.filter(a=>createdMonthOf(a.createdAt)===currentMonth).reduce((s,a)=>s+a.initialBalance,0);
      const priorInitialIncome = openingBalance - monthInitialIncome;
      const monthIncome = monthMovs.filter(m=>m.type==="income").reduce((s,m)=>s+m.amount,0) + monthInitialIncome;
      const monthExpense = monthMovs.filter(m=>m.type==="expense"||m.type==="debt_payment").reduce((s,m)=>s+m.amount,0);
      // Acumulado de todo el tiempo: mismo conjunto que el mes
      // (activeMovs: sin reversados ni reversiones) y mismas reglas de
      // tipo (ingreso suma; gasto/pago de deuda resta; la transferencia
      // no cuenta), MÁS los saldos iniciales de todas las cuentas.
      // Concilia: totalIncome - totalExpense = monthNet +
      // priorMonthsNet.
      const totalIncome = activeMovs.filter(m=>m.type==="income").reduce((s,m)=>s+m.amount,0) + openingBalance;
      const totalExpense = activeMovs.filter(m=>m.type==="expense"||m.type==="debt_payment").reduce((s,m)=>s+m.amount,0);
      // Apartado del mes visible: aportes netos a metas/fondos con fecha
      // del mes que muestra el tablero, INCLUIDO el «Saldo inicial de la
      // meta» (M02, 2026-12-09; misma regla que contributedThisMonth).
      // Es lo que se descuenta del saldo del mes en Inicio y en Personal
      // («Te queda del mes»).
      const monthSetAside = Math.round(fundMovsR.filter(f=>f.date.startsWith(currentMonth)).reduce((s,f)=> s + (f.type==="contribution"? f.amount : -f.amount),0)*100)/100;
      // Conciliación Disponible vs Neto del mes. El Total ya no suma el
      // saldo inicial aparte: desde 2026-12-01 el saldo inicial cuenta
      // como ingreso del mes en que se creó cada cuenta, así que ya vive
      // dentro de monthNet (cuentas creadas este mes) y priorMonthsNet
      // (las demás). El Total tampoco trae el dinero que salió de las
      // cuentas hacia los fondos. Disponible solo descuenta el dinero
      // apartado en fondos que sigue dentro de las cuentas (aportaciones
      // sin cuenta, como el saldo inicial de una meta o el sobrante del
      // mes): restar todos los fondos otra vez contaría dos veces lo que
      // salió de una cuenta, porque la aportación ya descuenta su saldo.
      const priorMonthsNet = activeMovs.filter(m=>!m.date.startsWith(currentMonth)).reduce((s,m)=> s + (m.type==="income"? m.amount : (m.type==="expense"||m.type==="debt_payment")? -m.amount : 0),0) + priorInitialIncome;
      const fundsFromAccounts = fundMovsR.reduce((s,fm)=>{ const accId = (fm as unknown as { accountId?: number | null }).accountId; if (accId==null) return s; return s + (fm.type==="contribution"? fm.amount : -fm.amount); },0);
      const fundsReserved = totalInFunds - Math.max(0, fundsFromAccounts);
      const availableFree = totalBalance - fundsReserved;
      const sharedExpenseMonth = monthMovs.filter(m=>(m.type==="expense"||m.type==="debt_payment") && m.visibility==="shared").reduce((s,m)=>s+m.amount,0);
      // also include shared budgets if no movements? Use max(sharedExpense, ? ) - keep sharedExpense as base, but if budgets shared total >0 and expense 0, note
      const sharedBudgetsTotal = budgetsR.filter(b=>b.month===currentMonth && b.visibility==="shared").reduce((s,b)=>s+b.amount,0);
      const baseForContributions = sharedExpenseMonth > 0 ? sharedExpenseMonth : sharedBudgetsTotal;

      // Un presupuesto es el límite de su categoría en el mes: cuentan todos
      // los gastos de esa categoría (compartidos y privados), porque el gasto
      // del día y otros gastos privados también se descuentan del presupuesto.
      // Subcategoría y «como nuevo» (supabase/add-budget-subcategory.sql):
      // se leen aparte, tolerantes; sin las columnas, todos los
      // presupuestos quedan como hoy (toda la categoría, mes completo).
      // La fecha de inicio (supabase/add-budget-start-date.sql) se lee en
      // su propia consulta tolerante: si falta esa columna, solo la fecha
      // queda sin valor y el corte vuelve a la creación.
      // Un gasto cuenta como máximo en UN presupuesto (2026-11-24): el
      // gastado se calcula en un solo pase para todos los presupuestos
      // (computeBudgetSpents): el de subcategoría reclama los gastos
      // asignados a él y los sin asignar dentro de su ventana; el general
      // cuenta lo no reclamado, dentro de su propia ventana. La asignación
      // (movements.budget_id) se lee tolerante: sin la columna, el mapa
      // sale vacío y el conteo usa solo las ventanas.
      // Latencia (punto 3): extras (subcategory,
      // include_prior_expenses, created_at) y fecha de inicio
      // (start_date) de cada presupuesto salen de budgets en UNA consulta
      // tolerante (antes 2). Sin las columnas, comportamiento viejo.
      const budgetExtras = new Map<number, BudgetExtra>();
      const budgetStartDates = new Map<number, string | null>();
      if (budgetsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, subcategory, include_prior_expenses, created_at, start_date FROM budgets WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; subcategory: string | null; include_prior_expenses: boolean | null; created_at: string | Date | null; start_date: string | Date | null }[] } | { id: number; subcategory: string | null; include_prior_expenses: boolean | null; created_at: string | Date | null; start_date: string | Date | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) {
            budgetExtras.set(row.id, { subcategory: row.subcategory ?? null, includePrior: row.include_prior_expenses ?? true, createdAt: row.created_at == null ? null : (row.created_at instanceof Date ? row.created_at.getTime() : new Date(String(row.created_at)).getTime()), startDate: null });
            const d = toDateStr(row.start_date); if (d != null) budgetStartDates.set(row.id, d);
          }
        } catch { /* columnas aún no creadas: comportamiento viejo */ }
      }
      const activeMovsB = activeMovs.map(m => ({ ...m, budgetId: movementBudgetIds.get(m.id) ?? null }));
      const budgetsCalc: BudgetCalc[] = budgetsR.map(b => ({ id: b.id, categoryId: b.categoryId, month: b.month, ...(budgetExtras.get(b.id) ?? { subcategory: null, includePrior: true, createdAt: null }), startDate: budgetStartDates.get(b.id) ?? null }));
      const spentsByBudget = computeBudgetSpents(activeMovsB, budgetsCalc);
      const budgets = budgetsR.map(b=>{
        const extra = { ...(budgetExtras.get(b.id) ?? { subcategory: null, includePrior: true, createdAt: null }), startDate: budgetStartDates.get(b.id) ?? null };
        const useSpent = spentsByBudget.get(b.id) ?? 0;
        return { id: b.id, categoryId: b.categoryId, month: b.month, amount: b.amount, visibility: b.visibility, subcategory: extra.subcategory, includePriorExpenses: extra.includePrior, startDate: extra.startDate, spent: useSpent, remaining: Math.round((b.amount-useSpent)*100)/100, pct: b.amount>0? Math.round(useSpent/b.amount*100) : 0 };
      });

      const adults = memberProfilesR.filter(p=>p.kind==="adult");
      const totalIncomeAdults = adults.reduce((s,p)=>s+p.monthlyIncome,0);
      let contributionsNote = "";
      if (baseForContributions === 0) contributionsNote = "El reparto es $0 porque en el mes en curso no existe gasto compartido ni presupuesto compartido. Registre un gasto con visibilidad Compartida o cree un presupuesto compartido.";
      else if (adults.length===0) contributionsNote = "Es necesario crear los perfiles de los adultos en la sección Perfiles para repartir el gasto compartido.";
      else if (hh.contributionRule==="proportional" && totalIncomeAdults===0) contributionsNote = "La regla vigente es Proporcional al ingreso, pero los perfiles registran un ingreso de $0. Actualice el ingreso neto mensual en la sección Perfiles para calcular el reparto.";
      else contributionsNote = hh.contributionRule==="equal" ? `Reparto en partes iguales entre ${adults.length} adulto(s), sobre $${baseForContributions.toLocaleString("es-MX")} de gasto o presupuesto compartido del mes.` : `Reparto proporcional al ingreso, sobre $${baseForContributions.toLocaleString("es-MX")} del mes.`;

      const contributions = adults.map(p=>{
        const capacity = Math.max(0, p.monthlyIncome - p.fixedCommitments);
        let share = 0; let pctShare = 0;
        if (baseForContributions>0 && adults.length>0) {
          if (hh.contributionRule==="equal") { share = baseForContributions/adults.length; pctShare = 100/adults.length; }
          else if (totalIncomeAdults>0) { pctShare = p.monthlyIncome/totalIncomeAdults*100; share = baseForContributions * (p.monthlyIncome/totalIncomeAdults); }
        }
        return { profileId: p.id, name: p.name, shouldPay: Math.round(share*100)/100, capacity: Math.round(capacity*100)/100, income: p.monthlyIncome, pctShare: Math.round(pctShare*10)/10 };
      });

      // Restante del sueldo para el renglón de efectivo del arqueo.
      const salaryInfo = salaryRemainingFor(hh.mode, adults, monthExpense);



      // ---- Monthly series (last 3 months) + movement receipt URLs ----
      const monthLabel = (ym:string)=>{ const [yy=2026,mm=1]=ym.split("-").map(Number); return new Date(yy,(mm||1)-1,1).toLocaleDateString("es-MX",{month:"short"}); };
      const monthlySeries: {month:string;label:string;income:number;expense:number}[] = [];
      for (let k=2;k>=0;k--){ const d=new Date(viewDate.getFullYear(), viewDate.getMonth()-k, 1); const ym=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; const ms=activeMovs.filter(m=>m.date.startsWith(ym)); const initYm = accountsR.filter(a=>createdMonthOf(a.createdAt)===ym).reduce((s,a)=>s+a.initialBalance,0); monthlySeries.push({ month: ym, label: monthLabel(ym), income: Math.round((ms.filter(m=>m.type==="income").reduce((s,m)=>s+m.amount,0)+initYm)*100)/100, expense: Math.round(ms.filter(m=>m.type==="expense"||m.type==="debt_payment").reduce((s,m)=>s+m.amount,0)*100)/100 }); }
      // ---- Movimientos: solo viaja el mes visible ----
      // Antes se enviaban TODOS los movimientos del hogar en cada carga
      // (~250 B por fila) y se re-descargaban en cada guardado y al
      // volver tras 30 s. Ahora el overview trae solo el mes visible,
      // más las filas de hoy si hoy queda fuera del mes visible (el
      // formulario de gasto fecha por defecto en hoy) y los originales
      // de las reversiones que aparecen en él (la etiqueta «Revertido»
      // busca el original por id). El resto del historial se pagina con
      // listMovements. Los resúmenes que el cliente calculaba recorriendo
      // todos los movimientos se calculan aquí, del historial completo:
      // - totalMovements, monthsWithMovements y defaultCashAccountId
      //   (antes data.movements.length / meses con movimientos / cuenta
      //   de efectivo más usada).
      // - categoryMonthlyTotals: gasto por categoría y mes, últimos 6
      //   meses hasta el mes visible o el mes en curso (el mayor de los
      //   dos, para que la revisión de un gasto fechado hoy siga viendo
      //   su mes aunque se esté consultando un mes anterior).
      // - frequentMovements: grupos (tipo, importe, concepto
      //   normalizado) con 2 o más ocurrencias en todo el historial.
      // Las URLs de comprobante se resuelven en paralelo (lotes de 8):
      // createSignedUrl es red, no consulta Postgres, y la conexión es
      // única — las 17 consultas de Postgres siguen secuenciales.
      const todayStrOv = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
      const visibleMovs = movsR.filter(canSeeMovement);
      const visibleActiveMovs = visibleMovs.filter(m=>m.reversalOfId==null && !reversedIds.has(m.id));
      const scopedIds = new Set<number>();
      const scopedRows = visibleMovs.filter(m=>{ if (m.date.startsWith(currentMonth) || m.date===todayStrOv) { scopedIds.add(m.id); return true; } return false; });
      const targetIds = new Set<number>();
      for (const m of scopedRows) if (m.reversalOfId!=null) targetIds.add(m.reversalOfId);
      const scopedTargets = visibleMovs.filter(m=>targetIds.has(m.id) && !scopedIds.has(m.id));
      const scopedAll = [...scopedRows, ...scopedTargets].sort((a,b)=> b.date.localeCompare(a.date) || b.id-a.id);
      const scopedUrls = await signedUrls(ctx, scopedAll.map(m=>m.receiptBlobKey));
      const movementsOut = toMovementRows(scopedAll, scopedUrls, reversedIds, myProfileIds, movementBudgetIds, movementSplitGroups, mvFx, mvTax, mvDed);
      const totalMovements = visibleMovs.length;
      const monthsWithMovements = [...new Set(visibleMovs.map(m=>m.date.slice(0,7)))].sort().reverse();
      const cashCandidates = accountsR.filter(a=>a.type==="cash" || a.name.trim().toLowerCase()==="efectivo");
      const cashCounts = new Map<number, number>();
      for (const m of visibleMovs) if (m.accountId!=null) cashCounts.set(m.accountId, (cashCounts.get(m.accountId)??0)+1);
      const defaultCashAccountId = cashCandidates.length===0 ? null : [...cashCandidates].sort((a,b)=> (cashCounts.get(b.id)??0)-(cashCounts.get(a.id)??0) || a.id-b.id)[0]!.id;
      const aggWindowEnd = currentMonth > ymOf(now) ? currentMonth : ymOf(now);
      const aggMonths = new Set<string>();
      for (let k=5;k>=0;k--){ const d=new Date(Number(aggWindowEnd.slice(0,4)), Number(aggWindowEnd.slice(5,7))-1-k, 1); aggMonths.add(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`); }
      const catTotalsMap = new Map<string, number>();
      for (const m of visibleActiveMovs) {
        if ((m.type==="expense"||m.type==="debt_payment") && aggMonths.has(m.date.slice(0,7))) {
          const key = `${m.date.slice(0,7)}|${m.categoryId ?? "none"}`;
          catTotalsMap.set(key, (catTotalsMap.get(key)??0)+m.amount);
        }
      }
      const categoryMonthlyTotals: { month: string; categoryId: number | null; total: number }[] = [...catTotalsMap.entries()].map(([key, total])=>{ const parts = key.split("|"); return { month: parts[0]!, categoryId: parts[1]==="none" ? null : Number(parts[1]), total: Math.round(total*100)/100 }; }).sort((a,b)=> b.month.localeCompare(a.month) || (a.categoryId??-1)-(b.categoryId??-1));
      const freqMap = new Map<string, { type: string; amount: number; key: string; concept: string; count: number; last: string; lastId: number }>();
      for (const m of visibleActiveMovs) {
        const key = normConcept(m.concept);
        const gkey = `${m.type}|${m.amount}|${key}`;
        const cur = freqMap.get(gkey);
        if (!cur) freqMap.set(gkey, { type: m.type, amount: m.amount, key, concept: m.concept, count: 1, last: m.date, lastId: m.id });
        else { cur.count++; if (m.date > cur.last || (m.date===cur.last && m.id > cur.lastId)) { cur.concept = m.concept; cur.last = m.date; cur.lastId = m.id; } }
      }
      const frequentMovements = [...freqMap.values()].filter(g=>g.count>=2).sort((a,b)=> b.count-a.count || b.last.localeCompare(a.last)).slice(0,100).map(g=>({ type: g.type, amount: g.amount, key: g.key, concept: g.concept, count: g.count, last: g.last }));

      // ---- Personal mode ----
      const todayStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
      const ownerAdult = memberProfilesR.find(p=>p.kind==="adult");
      // Sin sueldo en el perfil, el sueldo es el ingreso del mes (igual
      // que el espejo optimista): con la regla 2026-12-01 ese ingreso ya
      // trae los saldos iniciales de las cuentas creadas este mes.
      const salary = ownerAdult && ownerAdult.monthlyIncome>0 ? ownerAdult.monthlyIncome : monthIncome;
      const personalSpentMovs = monthMovs.filter(m=>m.type==="expense"||m.type==="debt_payment");
      const monthSpentP = personalSpentMovs.reduce((s,m)=>s+m.amount,0);
      const catTotals = new Map<string,{categoryId:number|null;name:string;total:number}>();
      for (const m of personalSpentMovs) {
        const name = catsR.find(c=>c.id===m.categoryId)?.name || "Sin categoría";
        const key = String(m.categoryId ?? "none");
        const cur = catTotals.get(key) || { categoryId: m.categoryId ?? null, name, total: 0 };
        cur.total += m.amount; catTotals.set(key, cur);
      }
      const byCategory = Array.from(catTotals.values()).sort((a,b)=>b.total-a.total).map(c=>({ categoryId: c.categoryId, name: c.name, total: Math.round(c.total*100)/100, pct: monthSpentP>0? Math.round(c.total/monthSpentP*100):0 }));
      const todayMovs = activeMovs.filter(m=>m.date===todayStr && (m.type==="expense"||m.type==="debt_payment"));
      const personal = { salary: Math.round(salary*100)/100, monthSpent: Math.round(monthSpentP*100)/100, remaining: Math.round((salary-monthSpentP)*100)/100, todaySpent: Math.round(todayMovs.reduce((s,m)=>s+m.amount,0)*100)/100, todayCount: todayMovs.length, byCategory, todayMovements: todayMovs.filter(canSeeMovement).map(m=>({ id:m.id, concept:m.concept, amount:m.amount, categoryId:m.categoryId??null, date:m.date })) };

      // ---- Tandas v2: organizador con estrellas, invitados, comprobantes y cumplimiento ----
      const tandas = await Promise.all(tandasR.map(td => assembleTandaView(ctx, td, { profilesR, tandasR, tandaPartsR, tandaPaysR, proofAmounts, proofSets, paymentMovementAccounts, mpOrderIds, fixedDrawOrders, tandaImportances, tandaKinds, participantExtras, fineProofs, paymentVerifiedBy, tandaFinesR, tandaVotesR, tandaDeliveriesR, tandaFundEntriesR, orgRatingsR, tandaInvsR, todayStr }, { isAdmin: ctx.userRole === "admin", myProfileId })));

      // ---- Plan de ahorro por meta: avance y ritmo, calculados del fondo ligado ----
      // Los avisos del plan se revisan en cada carga; si toca avisar, el aviso
      // se crea aquí (con su control de duplicados). Latencia (punto 3): la
      // revisión recibe los planes, las metas y los movimientos de fondo
      // ya leídos arriba y devuelve los planes con su estado ya
      // actualizado en memoria — antes leía los tres de nuevo y luego
      // releía los planes por separado (4 viajes).
      const goalPlansPre = await safeRows(() => db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, hid)));
      const goalPlansFresh = (await checkGoalPlanAlerts(ctx, hid, { plans: goalPlansPre, goals: goalsR, fundMovs: fundMovsR })) ?? goalPlansPre;
      const curYm = ymOf(now);
      const curDay = now.getDate();
      const goalPlansOut = goalPlansFresh.map(plan => {
        const goal = goalsR.find(g => g.id === plan.goalId);
        const fms = fundMovsR.filter(f => f.fundId === plan.fundId);
        const fundBalance = Math.round(fms.reduce((s, f) => s + (f.type === "contribution" ? f.amount : -f.amount), 0) * 100) / 100;
        // El «Saldo inicial de la meta» SÍ cuenta como apartado del mes
        // (M02, 2026-12-09): es dinero que salió de la cuenta el día
        // que se creó el plan, y la fecha ya limita el mes. Antes se
        // excluía y el mes decía $0 aunque el dinero sí existía.
        const contributedThisMonth = Math.round(fms.filter(f => f.date.startsWith(curYm)).reduce((s, f) => s + (f.type === "contribution" ? f.amount : -f.amount), 0) * 100) / 100;
        const monthsElapsed = Math.max(0, monthDiff(plan.startMonth, curYm));
        const dueThisMonth = curDay >= plan.dueDay ? 1 : 0;
        const expectedByNow = Math.round(plan.monthlyAmount * (monthsElapsed + dueThisMonth) * 100) / 100;
        const saved = goal?.savedAmount ?? fundBalance;
        const onTrack = saved >= expectedByNow;
        const remaining = Math.max(0, (goal?.targetAmount ?? 0) - saved);
        // Plazo con el aporte mensual del plan (no con el ritmo real):
        // ceil(restante / aporte mensual). Desde cero es el plazo total
        // con ese mismo aporte. La fecha proyectada usa este mismo plazo:
        // antes usaba el ritmo real promedio (ahorrado / meses desde el
        // inicio), que en el primer mes disparaba la fecha (p. ej. $500
        // ahorrados → 99 meses → marzo de 2035 contra «Llegas en 33»).
        const monthsByPlan = remaining <= 0 ? 0 : plan.monthlyAmount > 0 ? Math.ceil(remaining / plan.monthlyAmount) : 0;
        const monthsFromZero = plan.monthlyAmount > 0 ? Math.ceil((goal?.targetAmount ?? 0) / plan.monthlyAmount) : 0;
        const monthsLeft = remaining <= 0 ? 0 : plan.monthlyAmount > 0 ? monthsByPlan : plan.months;
        const projectedDate = remaining <= 0 ? curYm : ymAdd(curYm, monthsLeft);
        const atRisk = !!goal?.targetDate && remaining > 0 && projectedDate > goal.targetDate.slice(0, 7);
        return { goalId: plan.goalId, monthlyAmount: plan.monthlyAmount, months: plan.months, startMonth: plan.startMonth, dueDay: plan.dueDay, fundId: plan.fundId ?? null, status: plan.status, fundBalance, contributedThisMonth, expectedByNow, onTrack, monthsLeft, projectedDate, atRisk, monthsByPlan, monthsFromZero };
      });

      // ---- Ajustes de gastos propuestos (pendientes y los resueltos del mes): se muestran en Metas. Si la tabla aún no existe, la lista sale vacía.
      const adjustmentsFresh = await safeRows(() => db.select().from(schema.spendingAdjustments).where(eq(schema.spendingAdjustments.householdId, hid)).orderBy(desc(schema.spendingAdjustments.id)).limit(20));
      const spendingAdjustmentsOut = adjustmentsFresh.map(a => {
        const cuts = parseAdjustmentCuts(a.cuts);
        return { id: a.id, goalId: a.goalId, goalName: goalsR.find(g => g.id === a.goalId)?.name ?? "", month: a.month, kind: a.kind, status: a.status, overCategoryName: a.overCategoryName, overAmount: a.overAmount, cuts: cuts.map(c => ({ budgetId: c.budgetId ?? null, categoryId: c.categoryId ?? null, name: c.name, amount: c.amount, newBudget: c.newBudget ?? null })), newMonthlyAmount: a.newMonthlyAmount ?? null, newMonths: a.newMonths ?? null, extendedMonths: a.extendedMonths, coversAll: a.coversAll === 1, note: a.note, createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : new Date(Number(a.createdAt)).toISOString() };
      });

      const totalAssets = patrR.filter(x=>x.kind==="asset").reduce((s,x)=>s+x.value,0);
      const totalLiabilities = patrR.filter(x=>x.kind==="liability").reduce((s,x)=>s+x.value,0);
      const activityR = await db.select().from(schema.activityLog).where(eq(schema.activityLog.householdId, hid)).orderBy(desc(schema.activityLog.id)).limit(30);

      // Plan premium del hogar (recorte §6.1): el cajón esconde las
      // filas DIOT y Biblioteca sin premium; la misma lectura que el
      // candado del servidor (readHouseholdPremium, tolerante).
      const householdPremium = await readHouseholdPremium(db, hid);
      // Último respaldo guardado (seguro 2, paso 7): la tarjeta de
      // Seguridad muestra «Último respaldo: hace X días.»; null si
      // nunca se guardó uno. Una sola consulta, tolerante.
      const lastBackupAt = await readLastBackupAt(db, hid);
      const apartadosEnabled = await readApartadosEnabled(db, hid);

      return {
        household: { id: hh.id, name: hh.name, currency: hh.currency, cutoffDay: hh.cutoffDay, contributionRule: hh.contributionRule, approvalRule: hh.approvalRule, approvalThreshold: hh.approvalThreshold, mode: hh.mode, isPremium: householdPremium, lastBackupAt, canEditApartado: ctx.userRole === "admin" || (hh.mode === "personal" && hh.ownerUserId === ctx.user.id), apartadosEnabled },
        // Las tasas guardadas van con la forma que espera el cliente
        // (ExchangeRateInfo: base, target, rate, date); listStoredRates
        // devuelve rateDate/fetchedAt y hay que mapear la fecha.
        exchangeRates: storedRates.map((r) => ({ base: r.base, target: r.target, rate: r.rate, date: r.rateDate ?? (r.fetchedAt ? r.fetchedAt.slice(0, 10) : "") })),
        disabledModules,
        households,
        profiles: memberProfilesR.map(p=>({ id: p.id, name: p.name, lastName: p.lastName ?? null, role: p.role, email: p.email ?? null, kind: p.kind, dependentType: p.dependentType ?? null, monthlyIncome: p.monthlyIncome, fixedCommitments: p.fixedCommitments, capacity: Math.max(0, p.monthlyIncome - p.fixedCommitments) })),
        myProfileId,
        accounts,
        categories: catsR.map(c=>{ let subs: string[]=[]; try{ subs=JSON.parse(c.subcategories) as string[] }catch{ subs=[] } const storedAp = catApartados.byId.get(c.id); const effAp = effectiveApartado(c, storedAp); return { id:c.id, name:c.name, kind:c.kind, isSystem:c.isSystem, isActive:c.isActive, subcategories: subs, seedSubcategories: seedSubcategoriesFor(c.kind, c.name), apartado: effAp === "excluido" ? null : effAp, apartadoSubs: effectiveApartadoSubs(c, storedAp) }; }),
        movements: movementsOut,
        totalMovements,
        monthsWithMovements,
        defaultCashAccountId,
        categoryMonthlyTotals,
        frequentMovements,
        budgets,
        funds,
        fundMovements: fundMovsR.map(f=>({ id:f.id, fundId:f.fundId, type:f.type, amount:f.amount, date:f.date, note:f.note??null, accountId:(f as unknown as { accountId?: number | null }).accountId ?? null })),
        accountSummaries,
        goals: goalsR.map(g=>({ id:g.id, name:g.name, targetAmount:g.targetAmount, savedAmount:g.savedAmount, targetDate:g.targetDate??null, visibility:g.visibility, pct: g.targetAmount>0? Math.min(100, Math.round(g.savedAmount/g.targetAmount*100)):0, importance: importanceById.get(g.id) ?? 3 })),
        goalPlans: goalPlansOut,
        spendingAdjustments: spendingAdjustmentsOut,
        agreements: agR.map(a=>({ id:a.id, title:a.title, description:a.description, status:a.status, votes: votesR.filter(v=>v.agreementId===a.id).map(v=>({ profileId:v.profileId, vote:v.vote })) })),
        personal, tandas, invitations: invsR.map(i=>({ id: i.id, email: i.email, invitedName: i.invitedName ?? null, status: i.status, householdName: hh.name, requested: !invWithToken.has(i.id) })),
        patrimony: patrR.map(p=>({ id:p.id, name:p.name, kind:p.kind, category:p.category, value:p.value, owner:p.owner??null, createdByProfileId: patrimonyCreators.get(p.id) ?? null })),
        activity: activityR.map(a=>({ id: a.id, action: a.action, detail: a.detail, createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : new Date(Number(a.createdAt)).toISOString() })),
        summary: {
          totalBalance: Math.round(totalBalance*100)/100, totalInFunds: Math.round(totalInFunds*100)/100, availableFree: Math.round(availableFree*100)/100, openingBalance: Math.round(openingBalance*100)/100, priorMonthsNet: Math.round(priorMonthsNet*100)/100, fundsFromAccounts: Math.round(fundsFromAccounts*100)/100, fundsReserved: Math.round(fundsReserved*100)/100,
          monthIncome: Math.round(monthIncome*100)/100, monthExpense: Math.round(monthExpense*100)/100, monthNet: Math.round((monthIncome-monthExpense)*100)/100, monthSetAside, totalIncome: Math.round(totalIncome*100)/100, totalExpense: Math.round(totalExpense*100)/100, monthInitialIncome: Math.round(monthInitialIncome*100)/100, priorInitialIncome: Math.round(priorInitialIncome*100)/100,
          sharedExpenseMonth: Math.round(baseForContributions*100)/100, unassignedNet, totalAssets, totalLiabilities, netWorth: totalAssets-totalLiabilities, currentMonth,
          salaryIncome: salaryInfo.salaryIncome, salarySpent: salaryInfo.salarySpent, salaryRemaining: salaryInfo.salaryRemaining, hasSalaryIncome: salaryInfo.hasSalaryIncome,
          contributions, contributionsNote, monthlySeries,
        },
      };
    },
  }),

  // ---- Historial de movimientos paginado (desde 2/3 peso) ----
  // getOverview solo trae el mes visible; el módulo Movimientos carga el
  // historial por páginas de 50 (máx. 100) con los mismos filtros que
  // antes aplicaba el cliente sobre todos los movimientos (mes, tipo,
  // cuenta, concepto, subcategoría). El cursor es (fecha, id) en orden
  // fecha desc, id desc — estable aunque se agreguen movimientos nuevos.
  // Los totales de la línea de conteo se calculan sobre el conjunto
  // filtrado completo (no solo la página), igual que antes. Las filas
  // `linked` son los originales de las reversiones que aparecen en la
  // página: van aparte para que no se cuelen en la lista filtrada.
  listMovements: defineAction({
    description: "Paginated movement history for the Movements module, with the same server-side filters the client used to apply over the full overview list (month, type, account, concept search, subcategory). Returns one page plus the filtered totals and the reversal targets of that page separately.",
    request: z.object({
      householdId: z.number().int().positive(),
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
      type: z.enum(["all", "income", "expense", "transfer", "debt_payment"]).optional(),
      account: z.string().optional(),
      search: z.string().optional(),
      subcategory: z.string().optional(),
      cursor: z.object({ date: z.string(), id: z.number() }).nullable().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    response: z.object({
      rows: z.array(movementRowSchema),
      linked: z.array(movementRowSchema),
      nextCursor: z.object({ date: z.string(), id: z.number() }).nullable(),
      total: z.number(),
      incomeTotal: z.number(),
      expenseTotal: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      const where: ReturnType<typeof eq>[] = [eq(schema.movements.householdId, hid)];
      if (args.month) {
        const [y, mo] = args.month.split("-").map(Number);
        const next = new Date(y!, mo!, 1);
        const nextYm = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-01`;
        where.push(gte(schema.movements.date, `${args.month}-01`), lt(schema.movements.date, nextYm));
      }
      if (args.type && args.type !== "all") where.push(eq(schema.movements.type, args.type));
      if (args.account && args.account !== "all") {
        if (args.account === "none") where.push(isNull(schema.movements.accountId));
        else { const n = Number(args.account); if (Number.isFinite(n)) where.push(eq(schema.movements.accountId, n)); }
      }
      const movsR = await db.select().from(schema.movements).where(and(...where)).orderBy(desc(schema.movements.date), desc(schema.movements.id));
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
      const myProfileIds = new Set(profilesR.filter(p => p.userId === ctx.user.id).map(p => p.id));
      const canSeeMovement = (m: { visibility: string; profileId: number | null }): boolean =>
        ctx.userRole === "admin" || m.visibility === "shared" || (m.profileId != null && myProfileIds.has(m.profileId));
      const reversedIds = new Set(movsR.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
      const q = (args.search ?? "").trim().toLowerCase();
      const sub = args.subcategory;
      const filtered = movsR.filter(m => {
        if (!canSeeMovement(m)) return false;
        if (q && !m.concept.toLowerCase().includes(q)) return false;
        if (sub != null && sub !== "all") {
          if (sub === "") { if ((m.subcategory ?? "") !== "") return false; }
          else if (m.subcategory !== sub) return false;
        }
        return true;
      });
      const total = filtered.length;
      const activeFiltered = filtered.filter(m => m.reversalOfId == null && !reversedIds.has(m.id));
      const incomeTotal = Math.round(activeFiltered.filter(m => m.type === "income").reduce((s, m) => s + m.amount, 0) * 100) / 100;
      // Salidas = solo gastos y pagos de deuda del mes (misma definición
      // que monthExpense en getOverview, 2026-11-28: las dos cifras deben
      // decir lo mismo). Un traspaso entre cuentas propias NO es una
      // salida: el dinero sigue siendo del hogar. Antes era
      // `type !== "income"`, que sumaba también los traspasos.
      const expenseTotal = Math.round(activeFiltered.filter(m => m.type === "expense" || m.type === "debt_payment").reduce((s, m) => s + m.amount, 0) * 100) / 100;
      const limit = args.limit ?? 50;
      let page = filtered;
      if (args.cursor) {
        page = filtered.filter(m => m.date < args.cursor!.date || (m.date === args.cursor!.date && m.id < args.cursor!.id));
      }
      const pageRows = page.slice(0, limit);
      const hasMore = page.length > limit;
      const nextCursor = hasMore ? { date: pageRows[pageRows.length - 1]!.date, id: pageRows[pageRows.length - 1]!.id } : null;
      const linkedIds = new Set<number>();
      for (const m of pageRows) if (m.reversalOfId != null) linkedIds.add(m.reversalOfId);
      const pageIds = new Set(pageRows.map(m => m.id));
      // Los originales pueden estar en OTRO mes (fuera del filtro de mes
      // de la consulta principal): se buscan por id, sin filtros.
      const linkedRows = linkedIds.size > 0
        ? (await db.select().from(schema.movements).where(inArray(schema.movements.id, [...linkedIds]))).filter(m => !pageIds.has(m.id) && canSeeMovement(m)).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
        : [];
      const allRows = [...pageRows, ...linkedRows];
      const urls = await signedUrls(ctx, allRows.map(m => m.receiptBlobKey));
      const mvBudgetIdsList = await readMovementBudgetIds(db, hid);
      const mvSplitGroupsList = await readMovementSplitGroups(db, hid);
      const mvFxList = await readMovementFx(db, hid);
      const mvTaxList = await readMovementTax(db, hid);
      const mvDedList = await readMovementDeductible(db, hid);
      const rowsOut = toMovementRows(pageRows, urls.slice(0, pageRows.length), reversedIds, myProfileIds, mvBudgetIdsList, mvSplitGroupsList, mvFxList, mvTaxList, mvDedList);
      const linkedOut = toMovementRows(linkedRows, urls.slice(pageRows.length), reversedIds, myProfileIds, mvBudgetIdsList, mvSplitGroupsList, mvFxList, mvTaxList, mvDedList);
      return { rows: rowsOut, linked: linkedOut, nextCursor, total, incomeTotal, expenseTotal };
    },
  }),

  // Análisis financiero con IVA (2026-12-05): resumen del mes, IVA por
  // categoría, serie de 12 meses y presupuestos del mes con su IVA.
  // getOverview NO se toca (el arreglo de latencia bf3df5d se cuida no
  // engordándolo): esta acción hace sus propias consultas agrupadas en
  // SQL (una por serie, una por categoría), no bucles por movimiento en
  // JavaScript. Respeta la visibilidad (un Privado de otro miembro no se
  // ve ni se suma, igual que en Movimientos) y el límite global de
  // 120/min por usuario lo aplica el despachador. El IVA nunca entra en
  // saldos, Disponible, «Te queda del mes» ni presupuestos: es una parte
  // del importe ya registrado, que ahora se ve por separado.
  // Sin las columnas de IVA (falta correr add-movements-iva.sql),
  // taxAvailable es false y el cliente muestra «IVA no disponible» en
  // vez de romperse; las cifras de ingreso/gasto siguen correctas.
  // El conjunto activo es el mismo que monthExpense: sin reversados ni
  // reversiones (un gasto reversado deja de contar su IVA, igual que
  // deja de contar su gasto).
  getFinancialAnalysis: defineAction({
    description: "Monthly financial analysis with VAT (IVA): income, expense, net, set-aside and remaining for the requested month, VAT paid and coverage, VAT by category, a 12-month series (income, expense, VAT), the previous month's expense and VAT by category (prevByCategory, for the 'category that rose most' suggestion) and the month's budgets with their VAT.",
    request: z.object({ householdId: z.number().int().positive(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }),
    response: z.object({
      ok: z.literal(true),
      month: z.string(),
      currency: z.string(),
      householdName: z.string(),
      taxAvailable: z.boolean(),
      deductibleAvailable: z.boolean(),
      // Estimación de ISR (pista ISR del paquete contable, 2026-12-06):
      // régimen elegido una vez por hogar, candado premium en el
      // servidor. `isr` es null cuando no se puede estimar y la vista
      // dice el motivo exacto (isrUnavailableReason), nunca un número.
      // Desviación documentada frente a la especificación §5.1: un
      // null no puede llevar un campo, así que el motivo vive en
      // `isrUnavailableReason` a nivel superior, no dentro de `isr`.
      // `sin_columnas` es un motivo añadido: sin el SQL del §4 el
      // servidor no puede saber si hay premium y la vista debe decir
      // que falta la migración, no que falta el plan.
      isAdmin: z.boolean(),
      taxRegime: z.enum(["resico", "actividad_empresarial"]).nullable(),
      taxRegimeSetAt: z.string().nullable(),
      isrPremium: z.boolean(),
      isrUnavailableReason: z.enum(["sin_premium", "sin_regimen", "moneda_no_mxn", "sin_iva", "sin_deducible", "sin_columnas"]).nullable(),
      isr: z.object({
        regime: z.enum(["resico", "actividad_empresarial"]),
        incomeWithoutVat: z.number(),
        taxCollected: z.number(),
        collectedWithTaxCount: z.number(),
        totalIncomeCount: z.number(),
        deductibleOkAmount: z.number(),
        deductibleOkCount: z.number(),
        deductibleReviewAmount: z.number(),
        deductibleReviewCount: z.number(),
        baseMonth: z.number(),
        rateApplied: z.object({ kind: z.enum(["resico", "tarifa"]), ratePct: z.number().nullable(), upTo: z.number().nullable(), fixed: z.number().nullable(), pct: z.number().nullable(), lower: z.number().nullable() }),
        isrMonth: z.number(),
        baseMonthAllDeductible: z.number().nullable(),
        isrMonthAllDeductible: z.number().nullable(),
        ytdIncomeWithoutVat: z.number(),
        ytdDeductibleOk: z.number(),
        ytdBase: z.number(),
        isrAccumulated: z.number().nullable(),
        accumulatedUnavailableReason: z.enum(["tarifas_art106_pendientes"]).nullable(),
        monthsCounted: z.number(),
        isrPayableMonth: z.null(),
        payableNote: z.string().nullable(),
      }).nullable(),
      deductibleReview: z.object({
        okAmount: z.number(), okCount: z.number(), reviewAmount: z.number(), reviewCount: z.number(),
        items: z.array(z.object({ movementId: z.number(), concept: z.string(), amount: z.number(), date: z.string(), hasInvoice: z.boolean(), isCash: z.boolean(), cashCheckSkipped: z.boolean(), reasons: z.array(z.enum(["sin_factura", "efectivo_mayor_2000"])) })),
      }).optional(),
      invoicesAvailable: z.boolean(),
      satValidationAvailable: z.boolean(),
      satValidationPremium: z.boolean(),
      satValidation: satValidationSchema.nullable(),
      // DIOT (pista #8): null sin la tabla invoices; con ella, el
      // bloque con los renglones por proveedor, los totales del mes y
      // las PPD pendientes. Los importes van al centavo (el redondeo a
      // pesos enteros lo hace el cliente al armar el archivo).
      // Candado premium (recorte §6.2): `diot` es null sin premium y
      // `diotPremium` / `diotUnavailableReason` dicen por qué (mismo
      // patrón que `isr` + `isrPremium` + `isrUnavailableReason`).
      diotPremium: z.boolean(),
      diotUnavailableReason: z.enum(["sin_premium", "sin_columnas"]).nullable(),
      diot: z.object({
        providersAvailable: z.boolean(),
        taxRateAvailable: z.boolean(),
        rows: z.array(z.object({
          issuerRfc: z.string(), issuerName: z.string(), operationType: z.string(), thirdPartyType: z.string(), borderRegion: z.string().nullable(),
          invoiceCount: z.number(),
          value16: z.number(), vat16: z.number(), valueBorderN: z.number(), vatBorderN: z.number(), valueBorderS: z.number(), vatBorderS: z.number(),
          value0: z.number(), valueExempt: z.number(), withheld: z.number(), manifest: z.string(),
          status: z.enum(["ok", "revisar"]), reasons: z.array(z.enum(["operacion_por_elegir", "region_por_elegir", "tasa_por_confirmar", "proveedor_extranjero", "iva_supera_tope"])),
          unresolvedCount: z.number(), unresolvedBase: z.number(), unresolvedVat: z.number(), unplaced8Count: z.number(), unplaced8Base: z.number(), assumedPaidCount: z.number(),
        })),
        totals: z.object({ providers: z.number(), invoices: z.number(), transferred: z.number(), withheld: z.number(), creditable: z.number(), readyRows: z.number(), reviewRows: z.number(), pendingPpdCount: z.number(), pendingPpdAmount: z.number() }),
        pendingPpd: z.array(z.object({ issuerName: z.string(), issuerRfc: z.string(), total: z.number(), issuedDate: z.string() })),
      }).nullable(),
      balances: z.object({
        accounts: z.array(z.object({ name: z.string(), balance: z.number() })),
        funds: z.array(z.object({ name: z.string(), target: z.number().nullable(), saved: z.number(), monthIn: z.number(), monthOut: z.number() })),
        goals: z.array(z.object({ name: z.string(), target: z.number(), saved: z.number(), pct: z.number(), monthIn: z.number() })),
      }),
      invoices: z.object({
        count: z.number(), creditableVat: z.number(), transferredVat: z.number(), withheldVat: z.number(), ieps: z.number(),
        linkedCount: z.number(), unlinkedCount: z.number(), unlinkedVat: z.number(),
        expensesWithoutInvoiceVat: z.number(), expensesWithoutInvoiceCount: z.number(),
        cancelledExcludedVat: z.number(), cancelledExcludedCount: z.number(),
        list: z.array(z.object({
          id: z.number(), uuid: z.string(), issuerName: z.string(), issuerRfc: z.string(), receiverRfc: z.string(),
          issuedDate: z.string(), total: z.number(), vatAmount: z.number(), vatWithheld: z.number(), iepsAmount: z.number(),
          firstConcept: z.string().nullable(), movementId: z.number().nullable(),
          linkedConcept: z.string().nullable(), linkedPrivate: z.boolean(),
          satStatus: z.enum(["vigente", "cancelada", "sin_metadata", "no_coincide", "cancelada_confirmada"]).nullable(),
          satCancelledAt: z.string().nullable(), satTotal: z.number().nullable(),
        })),
      }),
      summary: z.object({ income: z.number(), expense: z.number(), net: z.number(), setAside: z.number(), remaining: z.number(), tax: z.number(), taxPctOfExpense: z.number(), withTaxCount: z.number(), withTaxAmount: z.number(), withoutTaxCount: z.number(), withoutTaxAmount: z.number(), totalExpenseCount: z.number(), prevMonthExpense: z.number(), prevMonthTax: z.number(), taxCollected: z.number(), collectedWithTaxCount: z.number(), collectedWithTaxAmount: z.number(), collectedWithoutTaxCount: z.number(), collectedWithoutTaxAmount: z.number(), totalIncomeCount: z.number(), taxPayable: z.number(), deductibleAmount: z.number(), deductibleCount: z.number(), nonDeductibleAmount: z.number(), nonDeductibleCount: z.number(), markedExpenseCount: z.number(), unmarkedExpenseAmount: z.number() }),
      byCategory: z.array(z.object({ categoryId: z.number().nullable(), name: z.string(), expense: z.number(), tax: z.number(), invoiceTax: z.number() })),
      taxByRate: z.array(z.object({ rate: z.number().nullable(), base: z.number(), tax: z.number(), count: z.number() })),
      taxCollectedByRate: z.array(z.object({ rate: z.number().nullable(), base: z.number(), tax: z.number(), count: z.number() })),
      prevByCategory: z.array(z.object({ categoryId: z.number().nullable(), name: z.string(), expense: z.number(), tax: z.number() })),
      series: z.array(z.object({ month: z.string(), label: z.string(), income: z.number(), expense: z.number(), tax: z.number() })),
      budgets: z.array(z.object({ id: z.number(), categoryId: z.number(), name: z.string(), subcategory: z.string().nullable(), amount: z.number(), spent: z.number(), remaining: z.number(), pct: z.number(), tax: z.number() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      const [y, mo] = args.month.split("-").map(Number);
      const monthStart = `${args.month}-01`;
      const nextMonth = new Date(y!, mo!, 1);
      const monthEnd = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, "0")}-01`;
      // Serie de 12 meses: el mes pedido es el último.
      const seriesMonths: string[] = [];
      for (let k = 11; k >= 0; k--) {
        const d = new Date(y!, mo! - 1 - k, 1);
        seriesMonths.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
      }
      const seriesStart = `${seriesMonths[0]}-01`;
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
      const myProfileIds = new Set(profilesR.filter(p => p.userId === ctx.user.id).map(p => p.id));
      const isAdmin = ctx.userRole === "admin";
      // Visibilidad en SQL: el administrador ve todo; los demás solo lo
      // compartido y sus privados (misma regla que listMovements).
      const visSql = isAdmin
        ? sql`TRUE`
        : myProfileIds.size > 0
          ? sql`(visibility = 'shared' OR profile_id IN (${sql.join([...myProfileIds].map(id => sql`${id}`), sql`, `)}))`
          : sql`visibility = 'shared'`;
      const activeSql = sql`reversal_of_id IS NULL AND id NOT IN (SELECT reversal_of_id FROM movements WHERE household_id = ${hid} AND reversal_of_id IS NOT NULL)`;
      const taxAvailable = await taxColumnsExist(db, hid);
      // Suma de IVA en SQL (o 0 sin las columnas): solo IVA registrado,
      // nunca estimado; el exento (tasa 0, importe 0.00) cuenta como
      // «con IVA registrado».
      const taxSumSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND tax_amount IS NOT NULL THEN tax_amount ELSE 0 END), 0)`
        : sql`0`;
      const r2n = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
      // Sin las columnas, ninguna expresión puede mencionar tax_amount
      // (la consulta fallaría): los conteos con/sin IVA se resuelven
      // aquí mismo, y sin columnas todo el gasto queda «sin IVA
      // registrado».
      const withTaxCountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND tax_amount IS NOT NULL THEN 1 ELSE 0 END), 0)`
        : sql`0`;
      const withTaxAmountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND tax_amount IS NOT NULL THEN amount ELSE 0 END), 0)`
        : sql`0`;
      const withoutTaxCountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND tax_amount IS NULL THEN 1 ELSE 0 END), 0)`
        : sql`COALESCE(SUM(CASE WHEN type = 'expense' THEN 1 ELSE 0 END), 0)`;
      const withoutTaxAmountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND tax_amount IS NULL THEN amount ELSE 0 END), 0)`
        : sql`COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0)`;
      // IVA cobrado (mejora #3): misma puerta que el IVA pagado — sin
      // las columnas, ningún importe entra en el cobrado y todo ingreso
      // queda «sin IVA registrado». La cobertura (con/sin IVA) es por
      // ingreso, igual que la del gasto.
      const collectedSumSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'income' AND tax_amount IS NOT NULL THEN tax_amount ELSE 0 END), 0)`
        : sql`0`;
      const collectedWithTaxCountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'income' AND tax_amount IS NOT NULL THEN 1 ELSE 0 END), 0)`
        : sql`0`;
      const collectedWithTaxAmountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'income' AND tax_amount IS NOT NULL THEN amount ELSE 0 END), 0)`
        : sql`0`;
      const collectedWithoutTaxCountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'income' AND tax_amount IS NULL THEN 1 ELSE 0 END), 0)`
        : sql`COALESCE(SUM(CASE WHEN type = 'income' THEN 1 ELSE 0 END), 0)`;
      const collectedWithoutTaxAmountSql = taxAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'income' AND tax_amount IS NULL THEN amount ELSE 0 END), 0)`
        : sql`COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0)`;
      const totalIncomeCountSql = sql`COALESCE(SUM(CASE WHEN type = 'income' THEN 1 ELSE 0 END), 0)`;
      // Marca deducible (mejora #6): mismas puertas que el IVA — sin
      // la columna, ningún importe entra en los deducibles y todo gasto
      // queda «sin marca». El no deducible es el gasto menos el
      // deducible, para que cuadre exacto; el importe sin marca no se
      // deriva de los demás campos, así que se suma aparte.
      const deductibleAvailable = await deductibleColumnsExist(db, hid);
      const deductibleSumSql = deductibleAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND is_deductible IS TRUE THEN amount ELSE 0 END), 0)`
        : sql`0`;
      const deductibleCountSql = deductibleAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND is_deductible IS TRUE THEN 1 ELSE 0 END), 0)`
        : sql`0`;
      const markedExpenseCountSql = deductibleAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND is_deductible IS NOT NULL THEN 1 ELSE 0 END), 0)`
        : sql`0`;
      const unmarkedExpenseAmountSql = deductibleAvailable
        ? sql`COALESCE(SUM(CASE WHEN type = 'expense' AND is_deductible IS NULL THEN amount ELSE 0 END), 0)`
        : sql`0`;
      // Resumen del mes (una consulta agrupada).
      const monthRows = rowsOfSql<AnalysisMonthRow>(await db.execute(sql`SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income, COALESCE(SUM(CASE WHEN type IN ('expense', 'debt_payment') THEN amount ELSE 0 END), 0) AS expense, COALESCE(SUM(CASE WHEN type = 'expense' THEN 1 ELSE 0 END), 0) AS expense_count, ${taxSumSql} AS tax, ${withTaxCountSql} AS with_tax_count, ${withTaxAmountSql} AS with_tax_amount, ${withoutTaxCountSql} AS without_tax_count, ${withoutTaxAmountSql} AS without_tax_amount, ${collectedSumSql} AS tax_collected, ${collectedWithTaxCountSql} AS collected_with_tax_count, ${collectedWithTaxAmountSql} AS collected_with_tax_amount, ${collectedWithoutTaxCountSql} AS collected_without_tax_count, ${collectedWithoutTaxAmountSql} AS collected_without_tax_amount, ${totalIncomeCountSql} AS total_income_count, ${deductibleSumSql} AS deductible_amount, ${deductibleCountSql} AS deductible_count, ${markedExpenseCountSql} AS marked_expense_count, ${unmarkedExpenseAmountSql} AS unmarked_expense_amount FROM movements WHERE household_id = ${hid} AND date >= ${monthStart} AND date < ${monthEnd} AND ${activeSql} AND ${visSql}`));
      const mRow: AnalysisMonthRow = monthRows[0] ?? { income: 0, expense: 0, expense_count: 0, tax: 0, with_tax_count: 0, with_tax_amount: 0, without_tax_count: 0, without_tax_amount: 0, tax_collected: 0, collected_with_tax_count: 0, collected_with_tax_amount: 0, collected_without_tax_count: 0, collected_without_tax_amount: 0, total_income_count: 0, deductible_amount: 0, deductible_count: 0, marked_expense_count: 0, unmarked_expense_amount: 0 };
      const monthIncomeSql = r2n(mRow.income);
      const monthExpenseSql = r2n(mRow.expense);
      const withTaxCount = Math.round(r2n(mRow.with_tax_count));
      const withTaxAmount = round2(r2n(mRow.with_tax_amount));
      const withoutTaxCount = Math.round(r2n(mRow.without_tax_count));
      const withoutTaxAmount = round2(r2n(mRow.without_tax_amount));
      const monthTax = round2(r2n(mRow.tax));
      const monthTaxCollected = round2(r2n(mRow.tax_collected));
      const collectedWithTaxCount = Math.round(r2n(mRow.collected_with_tax_count));
      const collectedWithTaxAmount = round2(r2n(mRow.collected_with_tax_amount));
      const collectedWithoutTaxCount = Math.round(r2n(mRow.collected_without_tax_count));
      const collectedWithoutTaxAmount = round2(r2n(mRow.collected_without_tax_amount));
      const totalIncomeCount = Math.round(r2n(mRow.total_income_count));
      // Marca deducible (mejora #6): el no deducible es el gasto menos
      // el deducible, para que cuadre exacto; sin la columna, todo en
      // ceros y la tarjeta dice «Deducibles no disponibles».
      const deductibleAmount = deductibleAvailable ? round2(r2n(mRow.deductible_amount)) : 0;
      const deductibleCount = deductibleAvailable ? Math.round(r2n(mRow.deductible_count)) : 0;
      const markedExpenseCount = deductibleAvailable ? Math.round(r2n(mRow.marked_expense_count)) : 0;
      const unmarkedExpenseAmount = deductibleAvailable ? round2(r2n(mRow.unmarked_expense_amount)) : 0;
      const nonDeductibleAmount = deductibleAvailable ? round2(monthExpenseSql - deductibleAmount) : 0;
      const nonDeductibleCount = deductibleAvailable ? Math.round(r2n(mRow.expense_count)) - deductibleCount : 0;
      // IVA por categoría del mes (una consulta agrupada).
      const catRows = rowsOfSql<AnalysisCategoryRow>(await db.execute(sql`SELECT category_id, COALESCE(SUM(CASE WHEN type IN ('expense', 'debt_payment') THEN amount ELSE 0 END), 0) AS expense, ${taxSumSql} AS tax FROM movements WHERE household_id = ${hid} AND date >= ${monthStart} AND date < ${monthEnd} AND ${activeSql} AND ${visSql} GROUP BY category_id ORDER BY tax DESC, expense DESC`));
      const catsR = await db.select().from(schema.categories).where(eq(schema.categories.householdId, hid));
      const catName = new Map(catsR.map(c => [c.id, c.name]));
      // Facturas del mes (subida de facturas, 2026-12-05): el IVA
      // acreditable sale de las facturas recibidas; el IVA registrado
      // sale de los gastos; la comparación es el punto. Sin la tabla
      // invoices, todo queda en cero y la sección muestra «Facturas no
      // disponibles». Las facturas son documentos del hogar: su IVA se
      // suma aunque el gasto ligado sea privado de otro miembro (en ese
      // caso el listado no muestra el concepto ni el importe del gasto).
      const invoicesAvailable = await invoicesTableExists(db, hid);
      const allInvoices = invoicesAvailable ? await readInvoices(db, hid) : [];
      const monthInvoices = allInvoices.filter((inv) => inv.issuedDate.startsWith(args.month));
      // Validación SAT (pista #5): la puerta es el SQL aplicado (las dos
      // migraciones) y el premium (plan Familiar pagado). Sin el SQL, la
      // validación no existe y el acreditable no cambia; sin premium, el
      // análisis no trae la validación (satValidation: null). La exclusión
      // confirmada, en cambio, es un hecho de la factura y se aplica
      // aunque el premium haya vencido.
      const satAvailable = invoicesAvailable && (await satColumnsExist(db, hid)) && (await satValidationsExist(db, hid));
      const satPremium = await readHouseholdPremium(db, hid);
      const satMarks = await readInvoiceSatMarks(db, hid);
      const latestSatValidation = satAvailable && satPremium ? await readLatestSatValidation(db, hid, args.month) : null;
      const allLinkedMovementIds = new Set(allInvoices.filter((inv) => inv.movementId != null).map((inv) => inv.movementId as number));
      const monthLinkedIds = [...new Set(monthInvoices.filter((inv) => inv.movementId != null).map((inv) => inv.movementId as number))];
      const monthLinkedMovs = monthLinkedIds.length > 0
        ? await db.select().from(schema.movements).where(inArray(schema.movements.id, monthLinkedIds))
        : [];
      const monthLinkedById = new Map(monthLinkedMovs.map((m) => [m.id, m]));
      const canSeeLinked = (m: { visibility: string; profileId: number | null }): boolean =>
        isAdmin || m.visibility === "shared" || (m.profileId != null && myProfileIds.has(m.profileId));
      const invoiceTaxByCategory = new Map<number | null, number>();
      let invCreditable = 0, invTransferred = 0, invWithheld = 0, invIeps = 0, invLinked = 0, invUnlinkedVat = 0;
      let invCancelledExcluded = 0, invCancelledCount = 0;
      for (const inv of monthInvoices) {
        const creditable = round2(inv.vatAmount - inv.vatWithheld);
        invTransferred = round2(invTransferred + inv.vatAmount);
        invWithheld = round2(invWithheld + inv.vatWithheld);
        invIeps = round2(invIeps + inv.iepsAmount);
        // Validación SAT (pista #5): la cancelada confirmada sale del
        // acreditable (solo ella: vigentes, sin verificar y no coincidentes
        // siguen contando). Sin el SQL, ninguna está excluida y la fórmula
        // es la de hoy. El gasto ligado conserva su IVA: la exclusión toca
        // solo el acreditable, no movements.tax_amount.
        if (satMarks.get(inv.id)?.status === "cancelada_confirmada") {
          invCancelledExcluded = round2(invCancelledExcluded + creditable);
          invCancelledCount++;
        } else {
          invCreditable = round2(invCreditable + creditable);
        }
        if (inv.movementId != null) {
          invLinked++;
          const m = monthLinkedById.get(inv.movementId);
          if (m) invoiceTaxByCategory.set(m.categoryId ?? null, round2((invoiceTaxByCategory.get(m.categoryId ?? null) ?? 0) + creditable));
        } else {
          invUnlinkedVat = round2(invUnlinkedVat + creditable);
        }
      }
      // Gastos del mes con IVA registrado y sin ninguna factura ligada
      // (la factura ligada puede ser de otro mes: manda el ligado, no
      // la fecha de la factura).
      let expensesWithoutInvoiceVat = 0;
      let expensesWithoutInvoiceCount = 0;
      if (taxAvailable) {
        const monthMovsR = await db.select().from(schema.movements).where(and(eq(schema.movements.householdId, hid), gte(schema.movements.date, monthStart), lt(schema.movements.date, monthEnd)));
        const reversedIds = new Set(monthMovsR.filter((mm) => mm.reversalOfId != null).map((mm) => mm.reversalOfId as number));
        const taxMapAll = await readMovementTax(db, hid);
        for (const mm of monthMovsR) {
          if (mm.type !== "expense" || mm.reversalOfId != null || reversedIds.has(mm.id)) continue;
          if (!(isAdmin || mm.visibility === "shared" || (mm.profileId != null && myProfileIds.has(mm.profileId)))) continue;
          if (allLinkedMovementIds.has(mm.id)) continue;
          const t = taxMapAll.get(mm.id)?.taxAmount;
          if (t == null) continue;
          expensesWithoutInvoiceVat = round2(expensesWithoutInvoiceVat + t);
          expensesWithoutInvoiceCount++;
        }
      }
      const invoiceList = monthInvoices.map((inv) => {
        const m = inv.movementId != null ? monthLinkedById.get(inv.movementId) : undefined;
        const linkedPrivate = m != null && !canSeeLinked(m);
        const mark = satMarks.get(inv.id);
        return {
          id: inv.id, uuid: inv.uuid, issuerName: inv.issuerName ?? "", issuerRfc: inv.issuerRfc, receiverRfc: inv.receiverRfc,
          issuedDate: inv.issuedDate, total: inv.total, vatAmount: inv.vatAmount, vatWithheld: inv.vatWithheld, iepsAmount: inv.iepsAmount,
          firstConcept: inv.firstConcept, movementId: inv.movementId,
          linkedConcept: m == null ? null : (linkedPrivate ? null : m.concept),
          linkedPrivate,
          satStatus: mark?.status ?? null,
          satCancelledAt: mark?.cancelledAt ?? null,
          satTotal: mark?.total ?? null,
        };
      });
      // DIOT (pista #8 del paquete contable): renglones por (RFC, tipo
      // de operación) del mes, sobre lo pagado, no lo facturado: PUE
      // entra en el mes de su issued_date (sin método de pago se toma
      // como pagada y se avisa); PPD queda fuera y se lista como
      // pendiente. Las facturas son documentos del hogar: entran todas
      // las del mes, ligadas o no. Solo se descarga lo resuelto: un
      // renglón con algo por revisar no entra en el archivo. Sin la
      // tabla invoices, diot es null y la vista muestra el mensaje de
      // migración; sin diot_providers, operación 85 por defecto; sin
      // la columna tax_rate, las tasas se derivan (§4.4).
      const taxRateAvailable = invoicesAvailable ? await invoicesTaxRateColumnExists(db, hid) : false;
      const diotProvidersAvailable = invoicesAvailable ? await diotProvidersTableExists(db, hid) : false;
      const diotSettings = invoicesAvailable ? await readDiotProviders(db, hid) : new Map<string, DiotProviderSetting>();
      let diot: DiotBlock | null = null;
      // Candado premium (recorte §6.2): sin el plan Familiar pagado el
      // bloque no se calcula ni se devuelve (diot: null).
      if (invoicesAvailable && satPremium) {
        const movementTaxMap = await readMovementTax(db, hid);
        const pueInvoices = monthInvoices.filter((inv) => inv.paymentMethod == null || inv.paymentMethod === "PUE");
        const ppdInvoices = monthInvoices.filter((inv) => inv.paymentMethod != null && inv.paymentMethod !== "PUE");
        const byKey = new Map<string, DiotRow & { key: string }>();
        let diotTransferred = 0, diotWithheld = 0;
        for (const inv of pueInvoices) {
          const creditable = round2(inv.vatAmount - inv.vatWithheld);
          diotTransferred = round2(diotTransferred + inv.vatAmount);
          diotWithheld = round2(diotWithheld + inv.vatWithheld);
          const rfc = inv.issuerRfc.toUpperCase();
          const setting = diotSettings.get(rfc);
          const operationType = setting?.operationType ?? "85";
          const thirdPartyType = setting?.thirdPartyType ?? "04";
          const borderRegion = setting?.borderRegion ?? null;
          const key = `${rfc}|${operationType}`;
          let row = byKey.get(key);
          if (!row) {
            row = {
              key, issuerRfc: rfc, issuerName: inv.issuerName ?? "", operationType, thirdPartyType, borderRegion,
              invoiceCount: 0, value16: 0, vat16: 0, valueBorderN: 0, vatBorderN: 0, valueBorderS: 0, vatBorderS: 0,
              value0: 0, valueExempt: 0, withheld: 0, manifest: "01", status: "ok", reasons: [],
              unresolvedCount: 0, unresolvedBase: 0, unresolvedVat: 0, unplaced8Count: 0, unplaced8Base: 0, assumedPaidCount: 0,
            };
            byKey.set(key, row);
          }
          if (!row.issuerName && inv.issuerName) row.issuerName = inv.issuerName;
          row.invoiceCount++;
          row.withheld = round2(row.withheld + inv.vatWithheld);
          if (inv.paymentMethod == null) row.assumedPaidCount++;
          const base = round2(inv.subtotal - inv.discount);
          const movementTaxRate = inv.movementId != null ? (movementTaxMap.get(inv.movementId)?.taxRate ?? null) : null;
          const rate = resolveDiotRate(inv, movementTaxRate, taxRateAvailable);
          if (rate === "16") { row.value16 = round2(row.value16 + base); row.vat16 = round2(row.vat16 + creditable); }
          else if (rate === "8") {
            if (borderRegion === "N") { row.valueBorderN = round2(row.valueBorderN + base); row.vatBorderN = round2(row.vatBorderN + creditable); }
            else if (borderRegion === "S") { row.valueBorderS = round2(row.valueBorderS + base); row.vatBorderS = round2(row.vatBorderS + creditable); }
            else { row.unplaced8Count++; row.unplaced8Base = round2(row.unplaced8Base + base); }
          }
          else if (rate === "0") {
            row.value0 = round2(row.value0 + base);
            if (round2(creditable) !== 0) row.reasons.push("tasa_por_confirmar");
          }
          else if (rate === "exento") {
            row.valueExempt = round2(row.valueExempt + base);
            if (round2(creditable) !== 0) row.reasons.push("tasa_por_confirmar");
          }
          else { row.unresolvedCount++; row.unresolvedBase = round2(row.unresolvedBase + base); row.unresolvedVat = round2(row.unresolvedVat + creditable); }
        }
        const rows: DiotRow[] = [...byKey.values()].map(({ key: _key, ...row }) => {
          const reasons = [...new Set(row.reasons)] as DiotRowReason[];
          if (row.issuerRfc === DIOT_FOREIGN_GENERIC_RFC) reasons.push("proveedor_extranjero");
          const validOps = row.thirdPartyType === "15" ? DIOT_OPERATIONS_15 : DIOT_OPERATIONS_04;
          if (!validOps.includes(row.operationType)) reasons.push("operacion_por_elegir");
          if (row.unplaced8Count > 0) reasons.push("region_por_elegir");
          if (row.unresolvedCount > 0) reasons.push("tasa_por_confirmar");
          if (
            !diotBlockCapOk(roundDiotPesos(row.value16), roundDiotPesos(row.vat16)) ||
            !diotBlockCapOk(roundDiotPesos(row.valueBorderN), roundDiotPesos(row.vatBorderN)) ||
            !diotBlockCapOk(roundDiotPesos(row.valueBorderS), roundDiotPesos(row.vatBorderS))
          ) reasons.push("iva_supera_tope");
          return { ...row, reasons, status: reasons.length === 0 ? ("ok" as const) : ("revisar" as const) };
        });
        rows.sort((a, b) => a.issuerRfc.localeCompare(b.issuerRfc) || a.operationType.localeCompare(b.operationType));
        const readyRows = rows.filter((r) => r.status === "ok").length;
        diot = {
          providersAvailable: diotProvidersAvailable,
          taxRateAvailable,
          rows,
          totals: {
            providers: new Set(rows.map((r) => r.issuerRfc)).size,
            invoices: pueInvoices.length,
            transferred: diotTransferred,
            withheld: diotWithheld,
            creditable: round2(diotTransferred - diotWithheld),
            readyRows,
            reviewRows: rows.length - readyRows,
            pendingPpdCount: ppdInvoices.length,
            pendingPpdAmount: round2(ppdInvoices.reduce((s, inv) => s + inv.total, 0)),
          },
          pendingPpd: ppdInvoices
            .map((inv) => ({ issuerName: inv.issuerName ?? "", issuerRfc: inv.issuerRfc.toUpperCase(), total: inv.total, issuedDate: inv.issuedDate }))
            .sort((a, b) => a.issuedDate.localeCompare(b.issuedDate) || a.issuerRfc.localeCompare(b.issuerRfc)),
        };
      }
      const byCategory = catRows
        .map(r => ({ categoryId: r.category_id as number | null, name: r.category_id == null ? "Sin categoría" : (catName.get(r.category_id as number) ?? "Sin categoría"), expense: round2(r2n(r.expense)), tax: taxAvailable ? round2(r2n(r.tax)) : 0, invoiceTax: invoiceTaxByCategory.get(r.category_id as number | null) ?? 0 }))
        .filter(c => c.expense > 0);
      // IVA por tasa del mes (una consulta agrupada): base e IVA por tasa
      // 16/8/0, más la fila «Sin tasa» (IVA conocido, tasa nula: factura
      // ligada después o comprobante sin línea de tasa). La tasa nunca se
      // estima: la fila «Sin tasa» es lo que hace cuadrar el total con
      // summary.tax. Sin las columnas de IVA no se consulta (taxByRate
      // llega vacío). Mismos filtros que el resumen: mes, solo gastos,
      // sin reversiones, misma visibilidad. La factura ligada ya manda
      // en movements (applyInvoiceTaxToMovement escribe su IVA y su tasa),
      // así que la agrupación la refleja sin más lógica.
      type TaxByRateRow = { rate: number | null; base: number; tax: number; count: number };
      let taxByRate: TaxByRateRow[] = [];
      if (taxAvailable) {
        const rateRows = rowsOfSql<AnalysisTaxRateRow>(await db.execute(sql`SELECT tax_rate, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount, COALESCE(SUM(tax_amount), 0) AS tax FROM movements WHERE household_id = ${hid} AND date >= ${monthStart} AND date < ${monthEnd} AND type = 'expense' AND tax_amount IS NOT NULL AND ${activeSql} AND ${visSql} GROUP BY tax_rate`));
        const byRate = new Map<number | null, { base: number; tax: number; count: number }>();
        for (const r of rateRows) {
          byRate.set(r.tax_rate as number | null, { base: round2(r2n(r.amount) - r2n(r.tax)), tax: round2(r2n(r.tax)), count: Math.round(r2n(r.count)) });
        }
        taxByRate = [16, 8, 0].map((rate) => ({ rate, ...(byRate.get(rate) ?? { base: 0, tax: 0, count: 0 }) }));
        const noRate = byRate.get(null);
        if (noRate && noRate.count > 0) taxByRate.push({ rate: null, ...noRate });
      }
      // IVA cobrado por tasa (mejora #3): misma agrupación que el IVA
      // pagado, pero sobre los ingresos con IVA registrado del mes
      // (mismos filtros: mes, sin reversiones, misma visibilidad). El
      // ingreso con IVA no necesita factura ligada: basta el campo.
      let taxCollectedByRate: TaxByRateRow[] = [];
      if (taxAvailable) {
        const collectedRows = rowsOfSql<AnalysisTaxRateRow>(await db.execute(sql`SELECT tax_rate, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount, COALESCE(SUM(tax_amount), 0) AS tax FROM movements WHERE household_id = ${hid} AND date >= ${monthStart} AND date < ${monthEnd} AND type = 'income' AND tax_amount IS NOT NULL AND ${activeSql} AND ${visSql} GROUP BY tax_rate`));
        const collectedByRate = new Map<number | null, { base: number; tax: number; count: number }>();
        for (const r of collectedRows) {
          collectedByRate.set(r.tax_rate as number | null, { base: round2(r2n(r.amount) - r2n(r.tax)), tax: round2(r2n(r.tax)), count: Math.round(r2n(r.count)) });
        }
        taxCollectedByRate = [16, 8, 0].map((rate) => ({ rate, ...(collectedByRate.get(rate) ?? { base: 0, tax: 0, count: 0 }) }));
        const noRateCollected = collectedByRate.get(null);
        if (noRateCollected && noRateCollected.count > 0) taxCollectedByRate.push({ rate: null, ...noRateCollected });
      }
      // Gasto e IVA por categoría del mes anterior (una consulta agrupada
      // más, misma forma que byCategory y mismo filtro de visibilidad):
      // solo la necesita la regla 5 de las sugerencias (la categoría que
      // más subió); sin este dato el cliente no puede calcularla.
      const prevMonth = seriesMonths.length >= 2 ? seriesMonths[seriesMonths.length - 2]! : args.month;
      const prevMonthStart = `${prevMonth}-01`;
      const prevCatRows = rowsOfSql<AnalysisCategoryRow>(await db.execute(sql`SELECT category_id, COALESCE(SUM(CASE WHEN type IN ('expense', 'debt_payment') THEN amount ELSE 0 END), 0) AS expense, ${taxSumSql} AS tax FROM movements WHERE household_id = ${hid} AND date >= ${prevMonthStart} AND date < ${monthStart} AND ${activeSql} AND ${visSql} GROUP BY category_id ORDER BY tax DESC, expense DESC`));
      const prevByCategory = prevCatRows
        .map(r => ({ categoryId: r.category_id as number | null, name: r.category_id == null ? "Sin categoría" : (catName.get(r.category_id as number) ?? "Sin categoría"), expense: round2(r2n(r.expense)), tax: taxAvailable ? round2(r2n(r.tax)) : 0 }))
        .filter(c => c.expense > 0);
      // Serie de 12 meses (una consulta agrupada por mes).
      const seriesRows = rowsOfSql<AnalysisSeriesRow>(await db.execute(sql`SELECT substr(date, 1, 7) AS month, COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income, COALESCE(SUM(CASE WHEN type IN ('expense', 'debt_payment') THEN amount ELSE 0 END), 0) AS expense, ${taxSumSql} AS tax FROM movements WHERE household_id = ${hid} AND date >= ${seriesStart} AND date < ${monthEnd} AND ${activeSql} AND ${visSql} GROUP BY substr(date, 1, 7) ORDER BY month`));
      const seriesByMonth = new Map<string, { income: number; expense: number; tax: number }>();
      for (const r of seriesRows) seriesByMonth.set(String(r.month), { income: r2n(r.income), expense: r2n(r.expense), tax: taxAvailable ? r2n(r.tax) : 0 });
      // El saldo inicial cuenta como ingreso en el mes en que se creó la
      // cuenta (misma regla que monthlySeries de Inicio).
      const accountsR = await db.select().from(schema.accounts).where(eq(schema.accounts.householdId, hid));
      const initByMonth = new Map<string, number>();
      for (const a of accountsR) {
        const ym = createdMonthOf(a.createdAt);
        if (ym != null) initByMonth.set(ym, round2((initByMonth.get(ym) ?? 0) + a.initialBalance));
      }
      const monthLabel = (ym: string) => { const [yy = 2026, mm = 1] = ym.split("-").map(Number); return new Date(yy, (mm || 1) - 1, 1).toLocaleDateString("es-MX", { month: "short" }); };
      const series = seriesMonths.map(ym => {
        const s = seriesByMonth.get(ym) ?? { income: 0, expense: 0, tax: 0 };
        const init = initByMonth.get(ym) ?? 0;
        return { month: ym, label: monthLabel(ym), income: round2(s.income + init), expense: round2(s.expense), tax: round2(s.tax) };
      });
      const monthInit = initByMonth.get(args.month) ?? 0;
      const monthIncome = round2(monthIncomeSql + monthInit);
      const monthExpense = round2(monthExpenseSql);
      // Apartado del mes: aportes netos a fondos con fecha del mes, sin
      // el «Saldo inicial de la meta» (misma regla que monthSetAside).
      const fundMovsR = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.householdId, hid));
      const setAside = Math.round(fundMovsR.filter(f => f.date.startsWith(args.month) && f.note !== "Saldo inicial de la meta").reduce((s, f) => s + (f.type === "contribution" ? f.amount : -f.amount), 0) * 100) / 100;
      // Presupuestos del mes con su IVA: el gastado sale de
      // computeBudgetSpents (conteo único, sin duplicar lógica) y el IVA
      // suma el tax_amount de los gastos que cuentan en cada presupuesto
      // (misma asignación, vía claimBudgetForMovement).
      const budgetsR = await db.select().from(schema.budgets).where(eq(schema.budgets.householdId, hid));
      const monthBudgets = budgetsR.filter(b => b.month === args.month);
      let budgets: { id: number; categoryId: number; name: string; subcategory: string | null; amount: number; spent: number; remaining: number; pct: number; tax: number }[] = [];
      if (monthBudgets.length > 0) {
        const extras = await readBudgetExtras(db, hid);
        const startDates = await readBudgetStartDates(db, hid);
        const monthMovsR = await db.select().from(schema.movements).where(and(eq(schema.movements.householdId, hid), gte(schema.movements.date, monthStart), lt(schema.movements.date, monthEnd)));
        const reversedIds = new Set(monthMovsR.filter(mm => mm.reversalOfId != null).map(mm => mm.reversalOfId as number));
        const canSee = (mm: { visibility: string; profileId: number | null }): boolean => isAdmin || mm.visibility === "shared" || (mm.profileId != null && myProfileIds.has(mm.profileId));
        const activeMonthMovs = monthMovsR.filter(mm => canSee(mm) && mm.reversalOfId == null && !reversedIds.has(mm.id));
        const budgetIds = await readMovementBudgetIds(db, hid);
        const taxMap = await readMovementTax(db, hid);
        const withBudget = activeMonthMovs.map(mm => ({ ...mm, budgetId: budgetIds.get(mm.id) ?? null }));
        const budgetsCalc: BudgetCalc[] = monthBudgets.map(b => ({ id: b.id, categoryId: b.categoryId, month: b.month, ...(extras.get(b.id) ?? { subcategory: null, includePrior: true, createdAt: null }), startDate: startDates.get(b.id) ?? null }));
        const spents = computeBudgetSpents(withBudget, budgetsCalc);
        const taxByBudget = new Map<number, number>();
        for (const mm of withBudget) {
          const t = taxMap.get(mm.id)?.taxAmount;
          if (t == null) continue;
          const claimed = claimBudgetForMovement(mm, budgetsCalc);
          if (claimed != null) taxByBudget.set(claimed, round2((taxByBudget.get(claimed) ?? 0) + t));
        }
        budgets = monthBudgets.map(b => {
          const spent = spents.get(b.id) ?? 0;
          return { id: b.id, categoryId: b.categoryId, name: catName.get(b.categoryId) ?? "Sin categoría", subcategory: extras.get(b.id)?.subcategory ?? null, amount: b.amount, spent: round2(spent), remaining: round2(b.amount - spent), pct: b.amount > 0 ? Math.round(spent / b.amount * 100) : 0, tax: taxByBudget.get(b.id) ?? 0 };
        });
      }
      const prev = series.length >= 2 ? series[series.length - 2]! : { expense: 0, tax: 0 };
      const currency = await householdCurrencyOf(db, hid);
      // Saldos al cierre del mes para el exportar (mejora #2 del pull de
      // 1,000): cuentas, fondos y metas. Las cuentas llevan su saldo al
      // cierre del mes exportado (no el de hoy): inicial + movimientos
      // con fecha < fin de mes, con la misma fórmula de getOverview
      // (ingreso − gasto/pago de deuda − traspaso que sale + traspaso
      // que entra − aportes a fondos + retiros), y la misma visibilidad
      // que el resto del análisis (el administrador ve todo; los demás
      // solo lo compartido y sus privados). La cuenta creada después del
      // mes no aparece (su inicial aún no existía). Un fondo privado
      // ajeno no aparece ni descuenta del saldo que ve quien no lo ve:
      // el exportar solo muestra lo que quien exporta puede ver.
      const hhNameRow = (await db.select({ name: schema.households.name }).from(schema.households).where(eq(schema.households.id, hid)).limit(1))[0];
      const householdName = hhNameRow?.name ?? "";
      const fundsR = await db.select().from(schema.funds).where(eq(schema.funds.householdId, hid));
      const visibleFundIds = new Set(fundsR.filter((f) => isAdmin || f.visibility === "shared").map((f) => f.id));
      // Movimientos antes del fin de mes por cuenta (salida) y traspasos
      // que entran (entrada): dos consultas agrupadas, mismos filtros
      // que el resumen (mes abierto por la derecha, sin reversiones,
      // misma visibilidad).
      type BalanceOutRow = { account_id: number; delta: number };
      type BalanceInRow = { to_account_id: number; delta: number };
      const outRows = rowsOfSql<BalanceOutRow>(await db.execute(sql`SELECT account_id, COALESCE(SUM(CASE WHEN type = 'income' THEN amount WHEN type IN ('expense', 'debt_payment', 'transfer') THEN -amount ELSE 0 END), 0) AS delta FROM movements WHERE household_id = ${hid} AND date < ${monthEnd} AND account_id IS NOT NULL AND ${activeSql} AND ${visSql} GROUP BY account_id`));
      const inRows = rowsOfSql<BalanceInRow>(await db.execute(sql`SELECT to_account_id, COALESCE(SUM(amount), 0) AS delta FROM movements WHERE household_id = ${hid} AND date < ${monthEnd} AND type = 'transfer' AND to_account_id IS NOT NULL AND ${activeSql} AND ${visSql} GROUP BY to_account_id`));
      const outByAccount = new Map<number, number>();
      for (const r of outRows) outByAccount.set(r.account_id, r2n(r.delta));
      const inByAccount = new Map<number, number>();
      for (const r of inRows) inByAccount.set(r.to_account_id, r2n(r.delta));
      // Aportes y retiros de fondos con fecha < fin de mes, por cuenta
      // (solo de fondos visibles para quien exporta).
      const fundDeltaByAccount = new Map<number, number>();
      for (const fm of fundMovsR) {
        const fmAccountId = (fm as unknown as { accountId?: number | null }).accountId;
        if (fmAccountId == null || fm.date >= monthEnd) continue;
        if (!visibleFundIds.has(fm.fundId)) continue;
        fundDeltaByAccount.set(fmAccountId, round2((fundDeltaByAccount.get(fmAccountId) ?? 0) + (fm.type === "contribution" ? -fm.amount : fm.amount)));
      }
      const accountsBal = accountsR
        .filter((a) => {
          const createdYm = createdMonthOf(a.createdAt);
          if (createdYm != null && createdYm > args.month) return false;
          return isAdmin || a.visibility === "shared" || (a.ownerProfileId != null && myProfileIds.has(a.ownerProfileId));
        })
        .map((a) => ({ name: a.name, balance: round2(a.initialBalance + (outByAccount.get(a.id) ?? 0) + (inByAccount.get(a.id) ?? 0) + (fundDeltaByAccount.get(a.id) ?? 0)) }));
      // Fondos: ahorrado al cierre = Σ movimientos del fondo con fecha <
      // fin de mes; aportado/retirado del mes = los del mes exportado. El
      // aporte con nota «Saldo inicial de la meta» suma al ahorrado pero
      // NO al aportado del mes (misma regla que el apartado del resumen).
      const fundsBal = fundsR
        .filter((f) => isAdmin || f.visibility === "shared")
        .map((f) => {
          const fms = fundMovsR.filter((x) => x.fundId === f.id);
          const saved = round2(fms.filter((x) => x.date < monthEnd).reduce((s, x) => s + (x.type === "contribution" ? x.amount : -x.amount), 0));
          const monthIn = round2(fms.filter((x) => x.date.startsWith(args.month) && x.type === "contribution" && x.note !== "Saldo inicial de la meta").reduce((s, x) => s + x.amount, 0));
          const monthOut = round2(fms.filter((x) => x.date.startsWith(args.month) && x.type === "withdrawal").reduce((s, x) => s + x.amount, 0));
          return { name: f.name, target: f.targetAmount ?? null, saved, monthIn, monthOut };
        });
      // Metas: `saved` es el saldo guardado de la meta (el de hoy, por
      // eso el exportar lo etiqueta «ahorrado hasta hoy»); `monthIn` es
      // lo aportado en el mes al fondo ligado por el plan de la meta
      // (goalPlans.fundId); sin plan o sin fondo visible, $0.
      const goalsR = await db.select().from(schema.goals).where(eq(schema.goals.householdId, hid));
      const plansR = goalsR.length > 0 ? await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, hid)) : [];
      const planFundByGoal = new Map<number, number | null>();
      for (const p of plansR) {
        if (p.status === "cancelado") continue;
        if (!planFundByGoal.has(p.goalId)) planFundByGoal.set(p.goalId, p.fundId ?? null);
      }
      const goalsBal = goalsR
        .filter((g) => isAdmin || g.visibility === "shared")
        .map((g) => {
          const fundId = planFundByGoal.get(g.id) ?? null;
          const monthIn = fundId == null || !visibleFundIds.has(fundId) ? 0 : round2(fundMovsR.filter((x) => x.fundId === fundId && x.date.startsWith(args.month) && x.type === "contribution" && x.note !== "Saldo inicial de la meta").reduce((s, x) => s + x.amount, 0));
          return { name: g.name, target: g.targetAmount, saved: round2(g.savedAmount), pct: g.targetAmount > 0 ? Math.round(g.savedAmount / g.targetAmount * 100) : 0, monthIn };
        });
      // Revisión de deducibles según las reglas generales del SAT
      // (mejora #6, art. 27, fr. III, LISR): lista de revisión, no
      // veredicto. Sin la columna, el bloque no viene.
      let deductibleReview: DeductibleReview | undefined;
      if (deductibleAvailable) {
        deductibleReview = await computeDeductibleReview(db, hid, monthStart, monthEnd, { isAdmin, myProfileIds, accounts: accountsR, allLinkedMovementIds, currency });
      }
      // Estimación de ISR (pista ISR del paquete contable, 2026-12-06):
      // régimen elegido una vez por hogar (solo admin), candado premium
      // en el servidor. Sin premium, sin régimen, en moneda distinta de
      // MXN o sin IVA/deducibles, isr es null y la vista dice el motivo
      // exacto. El ISR a pagar del mes NO se calcula en v1: la app no
      // guarda los pagos provisionales anteriores ni las retenciones
      // (isrPayableMonth siempre null, «sin dato», nunca un número sin
      // esa resta). El acumulado de actividad empresarial solo se
      // calcula en enero (N = 1, tarifa mensual) y en diciembre (N =
      // 12, tarifa anual): las tarifas del art. 106 de febrero a
      // noviembre no están verificadas renglón por renglón y no se
      // inventan (isrAccumulated null con su motivo).
      const taxSettings = await readHouseholdTaxSettings(db, hid);
      const isrPremium = isPremiumHousehold(taxSettings);
      const isrRegime = taxSettings.taxRegime;
      let isrUnavailableReason: "sin_premium" | "sin_regimen" | "moneda_no_mxn" | "sin_iva" | "sin_deducible" | "sin_columnas" | null = null;
      if (!taxSettings.columnsExist) isrUnavailableReason = "sin_columnas";
      else if (!isrPremium) isrUnavailableReason = "sin_premium";
      else if (currency !== "MXN") isrUnavailableReason = "moneda_no_mxn";
      else if (!taxAvailable) isrUnavailableReason = "sin_iva";
      else if (!deductibleAvailable) isrUnavailableReason = "sin_deducible";
      else if (isrRegime == null) isrUnavailableReason = "sin_regimen";
      let isr: {
        regime: "resico" | "actividad_empresarial";
        incomeWithoutVat: number; taxCollected: number; collectedWithTaxCount: number; totalIncomeCount: number;
        deductibleOkAmount: number; deductibleOkCount: number; deductibleReviewAmount: number; deductibleReviewCount: number;
        baseMonth: number;
        rateApplied: { kind: "resico" | "tarifa"; ratePct: number | null; upTo: number | null; fixed: number | null; pct: number | null; lower: number | null };
        isrMonth: number; baseMonthAllDeductible: number | null; isrMonthAllDeductible: number | null;
        ytdIncomeWithoutVat: number; ytdDeductibleOk: number; ytdBase: number;
        isrAccumulated: number | null; accumulatedUnavailableReason: "tarifas_art106_pendientes" | null;
        monthsCounted: number; isrPayableMonth: null; payableNote: string | null;
      } | null = null;
      if (isrUnavailableReason == null && isrRegime != null) {
        const incomeWithoutVat = round2(monthIncome - monthTaxCollected);
        const okAmount = deductibleReview?.okAmount ?? 0;
        const okCount = deductibleReview?.okCount ?? 0;
        const reviewAmount = deductibleReview?.reviewAmount ?? 0;
        const reviewCount = deductibleReview?.reviewCount ?? 0;
        // Acumulado enero–mes: ingresos y IVA cobrado por mes (mismos
        // filtros que el resumen) + revisión de deducibles del ejercicio.
        // El saldo inicial cuenta como ingreso del mes en que se creó la
        // cuenta (misma regla que summary.income), así que también suma
        // aquí: la identidad incomeWithoutVat + taxCollected =
        // summary.income se mantiene mes a mes.
        const yearStart = `${y}-01-01`;
        const collectedYtdSql = sql`COALESCE(SUM(CASE WHEN type = 'income' AND tax_amount IS NOT NULL THEN tax_amount ELSE 0 END), 0)`;
        const ytdRows = rowsOfSql<{ month: string; income: number; collected: number }>(await db.execute(sql`SELECT substr(date, 1, 7) AS month, COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income, ${collectedYtdSql} AS collected FROM movements WHERE household_id = ${hid} AND date >= ${yearStart} AND date < ${monthEnd} AND ${activeSql} AND ${visSql} GROUP BY substr(date, 1, 7)`));
        const ytdByMonth = new Map<string, { income: number; collected: number }>();
        for (const r of ytdRows) ytdByMonth.set(String(r.month), { income: r2n(r.income), collected: r2n(r.collected) });
        const ytdMonths: string[] = [];
        for (let k = 0; k < mo!; k++) ytdMonths.push(`${y}-${String(k + 1).padStart(2, "0")}`);
        let ytdIncomeWithoutVat = 0;
        let ytdResicoAccumulated = 0;
        for (const ym of ytdMonths) {
          const m = ytdByMonth.get(ym) ?? { income: 0, collected: 0 };
          const iw = round2((m.income + (initByMonth.get(ym) ?? 0)) - m.collected);
          ytdIncomeWithoutVat = round2(ytdIncomeWithoutVat + iw);
          ytdResicoAccumulated = round2(ytdResicoAccumulated + resicoMonthIsr(iw).isr);
        }
        const ytdReview = await computeDeductibleReview(db, hid, yearStart, monthEnd, { isAdmin, myProfileIds, accounts: accountsR, allLinkedMovementIds, currency });
        const ytdDeductibleOk = ytdReview.okAmount;
        const ytdBase = round2(ytdIncomeWithoutVat - ytdDeductibleOk);
        const common = {
          incomeWithoutVat, taxCollected: monthTaxCollected, collectedWithTaxCount, totalIncomeCount,
          deductibleOkAmount: okAmount, deductibleOkCount: okCount,
          deductibleReviewAmount: reviewAmount, deductibleReviewCount: reviewCount,
          ytdIncomeWithoutVat, ytdDeductibleOk, ytdBase,
          monthsCounted: mo!, isrPayableMonth: null as null,
        };
        if (isrRegime === "resico") {
          const r = resicoMonthIsr(incomeWithoutVat);
          isr = {
            ...common,
            regime: "resico" as const,
            baseMonth: incomeWithoutVat,
            rateApplied: { kind: "resico" as const, ratePct: round2(r.rate * 100), upTo: r.upTo, fixed: null, pct: null, lower: null },
            isrMonth: r.isr,
            baseMonthAllDeductible: null,
            isrMonthAllDeductible: null,
            isrAccumulated: ytdResicoAccumulated,
            accumulatedUnavailableReason: null,
            payableNote: null,
          };
        } else {
          const baseMonth = round2(incomeWithoutVat - okAmount);
          const applied = applyTariff(baseMonth, ART96_MONTHLY);
          const baseMonthAllDeductible = round2(incomeWithoutVat - deductibleAmount);
          const appliedAll = applyTariff(baseMonthAllDeductible, ART96_MONTHLY);
          let isrAccumulated: number | null = null;
          let accumulatedUnavailableReason: "tarifas_art106_pendientes" | null = null;
          if (mo! === 12) isrAccumulated = applyTariff(ytdBase, ART152_ANNUAL).isr;
          else if (mo! === 1) isrAccumulated = applyTariff(ytdBase, ART96_MONTHLY).isr;
          else accumulatedUnavailableReason = "tarifas_art106_pendientes";
          isr = {
            ...common,
            regime: "actividad_empresarial" as const,
            baseMonth,
            rateApplied: { kind: "tarifa" as const, ratePct: null, upTo: null, fixed: applied.row.fixed, pct: applied.row.pct, lower: applied.row.lower },
            isrMonth: applied.isr,
            baseMonthAllDeductible,
            isrMonthAllDeductible: appliedAll.isr,
            isrAccumulated,
            accumulatedUnavailableReason,
            payableNote: "La app no conoce sus pagos provisionales anteriores ni las retenciones que le hicieron: réstelos con su contador.",
          };
        }
      }
      return {
        ok: true as const,
        month: args.month,
        currency,
        householdName,
        taxAvailable,
        deductibleAvailable,
        isAdmin,
        taxRegime: isrRegime,
        taxRegimeSetAt: taxSettings.taxRegimeSetAt,
        isrPremium,
        isrUnavailableReason,
        isr,
        deductibleReview,
        invoicesAvailable,
        satValidationAvailable: satAvailable,
        satValidationPremium: satPremium,
        satValidation: latestSatValidation,
        diot,
        diotPremium: satPremium,
        // «sin_columnas» cuando no se puede verificar el premium (falta
        // el SQL del régimen); «sin_premium» cuando hay columnas y no
        // hay plan; null con premium (recorte §6.1).
        diotUnavailableReason: !taxSettings.columnsExist ? "sin_columnas" : (satPremium ? null : "sin_premium"),
        balances: { accounts: accountsBal, funds: fundsBal, goals: goalsBal },
        invoices: {
          count: monthInvoices.length,
          creditableVat: invCreditable,
          transferredVat: invTransferred,
          withheldVat: invWithheld,
          ieps: invIeps,
          linkedCount: invLinked,
          unlinkedCount: monthInvoices.length - invLinked,
          unlinkedVat: invUnlinkedVat,
          expensesWithoutInvoiceVat,
          expensesWithoutInvoiceCount,
          cancelledExcludedVat: invCancelledExcluded,
          cancelledExcludedCount: invCancelledCount,
          list: invoiceList,
        },
        summary: {
          income: monthIncome,
          expense: monthExpense,
          net: round2(monthIncome - monthExpense),
          setAside,
          remaining: round2(monthIncome - monthExpense - setAside),
          tax: monthTax,
          taxPctOfExpense: monthExpense > 0 ? Math.round(monthTax / monthExpense * 10000) / 100 : 0,
          withTaxCount,
          withTaxAmount,
          withoutTaxCount,
          withoutTaxAmount,
          totalExpenseCount: Math.round(r2n(mRow.expense_count)),
          prevMonthExpense: round2(prev.expense),
          prevMonthTax: round2(prev.tax),
          // IVA a pagar = cobrado − acreditable (solo facturas
          // recibidas). El IVA de gastos sin factura no entra: vive en
          // expensesWithoutInvoiceVat y no se resta aquí. Negativo =
          // saldo a favor (el cliente lo muestra por su valor absoluto).
          taxCollected: monthTaxCollected,
          collectedWithTaxCount,
          collectedWithTaxAmount,
          collectedWithoutTaxCount,
          collectedWithoutTaxAmount,
          totalIncomeCount,
          taxPayable: round2(monthTaxCollected - invCreditable),
          deductibleAmount,
          deductibleCount,
          nonDeductibleAmount,
          nonDeductibleCount,
          markedExpenseCount,
          unmarkedExpenseAmount,
        },
        byCategory,
        taxByRate,
        taxCollectedByRate,
        prevByCategory,
        series,
        budgets,
      };
    },
  }),

  // Apartados 50/30/20 (idea de Rebeca, 2026-12-15): tablero de
  // referencia del mes. Base = ingreso del mes sin negocio, sin
  // reembolsos y sin ingresos etiquetados ahorro (la entrega de la
  // tanda no es ingreso nuevo). Necesidades/entretenimiento = gastos
  // clasificados por la etiqueta de su categoría (con excepción por
  // subcategoría); ahorro = aportes netos a fondos del mes (sin el
  // «Saldo inicial de la meta») + gastos etiquetados ahorro. Solo
  // movimientos y fondos visibles para quien mira, misma regla que
  // getFinancialAnalysis. Sin ingreso registrado: importes sin
  // porcentajes (hasIncome=false) y la vista avisa.
  getApartados: defineAction({
    description: "Monthly 50/30/20 apartados board: needs (50%), entertainment (30%) and savings (20%) against the month's income base (excluding business income, refunds and savings-labelled income such as a tanda payout). Savings counts net fund contributions for the month (excluding the goal opening balance) plus expenses labelled savings. Business and unclassified expenses are shown apart, outside the percentages. Only movements and funds visible to the caller count.",
    request: z.object({ householdId: z.number().int().positive(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), period: z.enum(["mes", "q1", "q2"]).default("mes") }),
    response: z.object({
      ok: z.literal(true),
      month: z.string(),
      period: z.enum(["mes", "q1", "q2"]),
      base: z.number(),
      hasIncome: z.boolean(),
      necesidades: z.object({ amount: z.number(), pct: z.number().nullable(), goalPct: z.number(), goalAmount: z.number().nullable(), diff: z.number().nullable() }),
      entretenimiento: z.object({ amount: z.number(), pct: z.number().nullable(), goalPct: z.number(), goalAmount: z.number().nullable(), diff: z.number().nullable() }),
      ahorro: z.object({ amount: z.number(), pct: z.number().nullable(), goalPct: z.number(), goalAmount: z.number().nullable(), diff: z.number().nullable(), fromFunds: z.number(), fromExpenses: z.number() }),
      negocio: z.object({ expense: z.number(), income: z.number(), net: z.number() }),
      sinClasificar: z.object({ amount: z.number(), pct: z.number().nullable() }),
      excludedIncome: z.number(),
      monthExpense: z.number(),
      classifiedExpense: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      // Interruptor por hogar (opción A): apagado, el servidor no
      // entrega el tablero aunque se llame directo a la API.
      if (!(await readApartadosEnabled(db, hid))) {
        throw new Error("Los Apartados 50/30/20 están apagados en este hogar. Actívelos en Configuración.");
      }
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
      const myProfileIds = new Set(profilesR.filter(p => p.userId === ctx.user.id).map(p => p.id));
      const isAdmin = ctx.userRole === "admin";
      const canSee = (m: { visibility: string; profileId: number | null }): boolean =>
        isAdmin || m.visibility === "shared" || (m.profileId != null && myProfileIds.has(m.profileId));
      const catsR = await db.select().from(schema.categories).where(eq(schema.categories.householdId, hid));
      const catApartados = await readCategoryApartados(db, hid);
      const movsR = await db.select().from(schema.movements).where(eq(schema.movements.householdId, hid));
      const reversedIds = new Set(movsR.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
      // Periodo (ajuste Rebeca 2026-12-15): mes completo o quincena del
      // mes calendario (q1 = días 1-15, q2 = 16-fin de mes), como cobra.
      const inPeriod = (date: string): boolean => {
        if (!date.startsWith(args.month)) return false;
        if (args.period === "mes") return true;
        const day = Number(date.slice(8, 10));
        return args.period === "q1" ? day <= 15 : day >= 16;
      };
      const monthMovs = movsR.filter(m =>
        inPeriod(m.date) && m.reversalOfId == null && !reversedIds.has(m.id) && canSee(m));
      const fundsR = await db.select({ id: schema.funds.id, visibility: schema.funds.visibility }).from(schema.funds).where(eq(schema.funds.householdId, hid));
      const visibleFundIds = new Set(fundsR.filter(f => isAdmin || f.visibility === "shared").map(f => f.id));
      const fundMovsR = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.householdId, hid));
      const monthFundMovs = fundMovsR.filter(f => inPeriod(f.date) && visibleFundIds.has(f.fundId));
      const board = computeApartadosBoard({
        month: args.month,
        categories: catsR.map(c => ({ id: c.id, kind: c.kind, name: c.name })),
        stored: catApartados.byId,
        movements: monthMovs.map(m => ({ type: m.type, amount: m.amount, categoryId: m.categoryId ?? null, subcategory: m.subcategory ?? null })),
        fundMovements: monthFundMovs.map(f => ({ type: f.type, amount: f.amount, note: f.note ?? null })),
      });
      return { ok: true as const, period: args.period, ...board };
    },
  }),

  // Interruptor «Activar Apartados 50/30/20» (opción A, 2026-12-16):
  // apagado por defecto por hogar. Solo el administrador o el dueño en
  // su espacio personal puede cambiarlo (mismo permiso que las
  // etiquetas); el servidor lo verifica, no solo la pantalla.
  // saved=false si falta la tabla app_settings: no se rompe nada y el
  // interruptor sigue en su estado anterior.
  setApartadosEnabled: defineAction({
    description: "Turns the 50/30/20 apartados board on or off for the household (off by default). Only the household admin, or the owner in their personal space, may change it. saved=false means the app_settings table is not there yet and nothing was stored.",
    request: z.object({ householdId: z.number().int().positive(), enabled: z.boolean() }),
    response: z.object({ ok: z.literal(true), enabled: z.boolean(), saved: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, hid)).limit(1);
      const hh = hhRows[0];
      if (!hh) throw new Error("Hogar no encontrado.");
      const canToggle = ctx.userRole === "admin" || (hh.mode === "personal" && hh.ownerUserId === ctx.user.id);
      if (!canToggle) throw new Error("Solo el administrador del hogar, o el dueño en su espacio personal, puede activar o apagar los Apartados 50/30/20.");
      const saved = await writeApartadosEnabled(db, hid, args.enabled);
      const enabled = saved ? args.enabled : await readApartadosEnabled(db, hid);
      ctx.invalidateQueries();
      return { ok: true as const, enabled, saved };
    },
  }),

  // Subida de facturas (CFDI) dentro del módulo de Análisis (2026-12-05).
  // El XML se lee en el teléfono y solo viajan los campos extraídos; el
  // servidor nunca ve el XML crudo (el esquema .strict() rechaza
  // cualquier clave extra). Sin la tabla invoices (falta correr
  // add-invoices.sql), las acciones fallan con mensaje formal en vez de
  // romperse. El ligado es uno a uno en v1 y siempre lo confirma quien
  // sube: nada se liga solo.
  saveInvoices: defineAction({
    description: "Saves a batch of extracted CFDI 4.0 invoice fields (never the raw XML) into the household, optionally linking each to an expense. The invoice rules over the expense VAT when linked. Returns a per-file result (saved / duplicate / error).",
    request: z.object({ householdId: z.number().int().positive(), invoices: z.array(invoiceInputSchema).min(1).max(20) }),
    response: z.object({ ok: z.literal(true), results: z.array(z.object({ index: z.number(), status: z.enum(["saved", "duplicate", "error"]), message: z.string().nullable(), invoiceId: z.number().nullable(), taxApplied: z.boolean() })) }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      if (!(await invoicesTableExists(db, hid))) throw invoicesMissingError();
      // La tasa del XML se guarda en invoices.tax_rate (pista #8); sin
      // la columna, la subida sigue como antes (la tasa solo sobrevive
      // en el gasto si se liga).
      const taxRateColumn = await invoicesTaxRateColumnExists(db, hid);
      const existing = await readInvoices(db, hid);
      const existingUuids = new Map(existing.map((inv) => [inv.uuid.toLowerCase(), inv.id]));
      const profs = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(and(eq(schema.profiles.householdId, hid), eq(schema.profiles.userId, ctx.user.id)));
      const creatorId = profs[0]?.id ?? null;
      const results: { index: number; status: "saved" | "duplicate" | "error"; message: string | null; invoiceId: number | null; taxApplied: boolean }[] = [];
      const batchUuids = new Set<string>();
      for (let idx = 0; idx < args.invoices.length; idx++) {
        const inv = args.invoices[idx] as InvoiceInput;
        try {
          const key = inv.uuid.toLowerCase();
          if (existingUuids.has(key) || batchUuids.has(key)) {
            results.push({ index: idx, status: "duplicate", message: "Esta factura ya está registrada", invoiceId: existingUuids.get(key) ?? null, taxApplied: false });
            continue;
          }
          if (inv.discount > inv.subtotal + 0.005) throw new Error("El descuento no puede ser mayor que el subtotal.");
          if (!(inv.vatAmount < inv.total)) throw new Error("El IVA de la factura debe ser menor que su total.");
          if (inv.vatAmount + inv.vatWithheld > inv.total + 0.005) throw new Error("El IVA de la factura no cuadra con su total.");
          let movementId: number | null = inv.movementId;
          if (movementId != null) {
            const movement = await validateInvoiceLink(db, hid, movementId);
            await requireMovementVisibleRow(ctx, db, movement, hid);
            checkInvoiceAmountMatch(movement, inv.total);
          }
          const res = taxRateColumn
            ? (await db.execute(sql`INSERT INTO invoices (household_id, uuid, issued_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, cfdi_type, serie, folio, subtotal, discount, total, currency, vat_amount, vat_withheld, ieps_amount, tax_rate, cfdi_use, payment_form, payment_method, concepts_count, first_concept, movement_id, linked_at, created_by_profile_id) VALUES (${hid}, ${inv.uuid}, ${inv.issuedDate}, ${inv.issuerRfc}, ${inv.issuerName}, ${inv.receiverRfc}, ${inv.receiverName}, ${inv.cfdiType}, ${inv.serie}, ${inv.folio}, ${inv.subtotal}, ${inv.discount}, ${inv.total}, ${inv.currency}, ${inv.vatAmount}, ${inv.vatWithheld}, ${inv.iepsAmount}, ${inv.taxRate}, ${inv.cfdiUse}, ${inv.paymentForm}, ${inv.paymentMethod}, ${inv.conceptsCount}, ${inv.firstConcept}, ${movementId}, ${movementId != null ? new Date().toISOString() : null}, ${creatorId}) RETURNING id`)) as unknown as { rows?: { id: number }[] } | { id: number }[]
            : (await db.execute(sql`INSERT INTO invoices (household_id, uuid, issued_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, cfdi_type, serie, folio, subtotal, discount, total, currency, vat_amount, vat_withheld, ieps_amount, cfdi_use, payment_form, payment_method, concepts_count, first_concept, movement_id, linked_at, created_by_profile_id) VALUES (${hid}, ${inv.uuid}, ${inv.issuedDate}, ${inv.issuerRfc}, ${inv.issuerName}, ${inv.receiverRfc}, ${inv.receiverName}, ${inv.cfdiType}, ${inv.serie}, ${inv.folio}, ${inv.subtotal}, ${inv.discount}, ${inv.total}, ${inv.currency}, ${inv.vatAmount}, ${inv.vatWithheld}, ${inv.iepsAmount}, ${inv.cfdiUse}, ${inv.paymentForm}, ${inv.paymentMethod}, ${inv.conceptsCount}, ${inv.firstConcept}, ${movementId}, ${movementId != null ? new Date().toISOString() : null}, ${creatorId}) RETURNING id`)) as unknown as { rows?: { id: number }[] } | { id: number }[];
          const rawNewId = rowsOfSql<{ id: number | string }>(res)[0]?.id ?? null;
          const newId = rawNewId == null ? null : Number(rawNewId);
          batchUuids.add(key);
          let taxApplied = true;
          if (movementId != null && newId != null) taxApplied = await applyInvoiceTaxToMovement(db, movementId, inv.vatAmount, inv.taxRate);
          results.push({ index: idx, status: "saved", message: null, invoiceId: newId, taxApplied });
        } catch (e) {
          results.push({ index: idx, status: "error", message: e instanceof Error ? e.message : "No se pudo guardar la factura.", invoiceId: null, taxApplied: false });
        }
      }
      ctx.invalidateQueries();
      return { ok: true as const, results };
    },
  }),

  // Propuesta de ligado: el servidor busca candidatos entre los gastos
  // visibles (monto exacto ±$0.01, fecha ±3 días, sin reversión ni parte
  // dividida ni factura previa). La confirmación siempre es manual en el
  // cliente: esta acción solo propone.
  suggestInvoiceLinks: defineAction({
    description: "Suggests expense candidates to link each invoice to, by exact amount (within $0.01) and date (within 3 days), among visible expenses without a linked invoice. Nothing is linked by this action.",
    request: z.object({ householdId: z.number().int().positive(), invoices: z.array(z.object({ total: z.number().positive(), issuedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).min(1).max(20) }),
    response: z.object({ ok: z.literal(true), suggestions: z.array(z.object({ candidates: z.array(z.object({ id: z.number(), concept: z.string(), amount: z.number(), date: z.string() })) })) }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      if (!(await invoicesTableExists(db, hid))) throw invoicesMissingError();
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
      const myProfileIds = new Set(profilesR.filter((p) => p.userId === ctx.user.id).map((p) => p.id));
      const isAdmin = ctx.userRole === "admin";
      const linkedIds = new Set((await readInvoices(db, hid)).filter((inv) => inv.movementId != null).map((inv) => inv.movementId as number));
      const splitGroups = await readMovementSplitGroups(db, hid);
      const movsR = await db.select().from(schema.movements).where(eq(schema.movements.householdId, hid));
      const reversedIds = new Set(movsR.filter((m) => m.reversalOfId != null).map((m) => m.reversalOfId as number));
      const canSee = (m: { visibility: string; profileId: number | null }): boolean =>
        isAdmin || m.visibility === "shared" || (m.profileId != null && myProfileIds.has(m.profileId));
      const dayMs = 24 * 60 * 60 * 1000;
      const dayNum = (d: string): number => {
        const [y, mo, dd] = d.split("-").map(Number);
        return Date.UTC(y ?? 2026, (mo ?? 1) - 1, dd ?? 1) / dayMs;
      };
      const suggestions = args.invoices.map((req) => {
        const target = dayNum(req.issuedDate);
        const candidates = movsR
          .filter((m) => m.type === "expense" && m.reversalOfId == null && !reversedIds.has(m.id) && !splitGroups.has(m.id) && !linkedIds.has(m.id) && canSee(m) && Math.abs(m.amount - req.total) <= 0.01 && Math.abs(dayNum(m.date) - target) <= 3)
          .map((m) => ({ id: m.id, concept: m.concept, amount: m.amount, date: m.date, diff: Math.abs(dayNum(m.date) - target) }))
          .sort((a, b) => a.diff - b.diff || a.date.localeCompare(b.date) || a.id - b.id)
          .map(({ id, concept, amount, date }) => ({ id, concept, amount, date }));
        return { candidates };
      });
      return { ok: true as const, suggestions };
    },
  }),

  // Liga después una factura sin ligar. La factura manda sobre el IVA
  // del gasto; la tasa queda nula (el XML ya no está en el teléfono).
  linkInvoice: defineAction({
    description: "Links an unlinked invoice to an expense. The invoice VAT replaces the expense VAT; the rate is left null because the XML is no longer available. Manual linking only requires the amounts to match (within $0.01).",
    request: z.object({ householdId: z.number().int().positive(), invoiceId: z.number().int().positive(), movementId: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true), invoiceId: z.number(), taxApplied: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      if (!(await invoicesTableExists(db, hid))) throw invoicesMissingError();
      const inv = (await readInvoices(db, hid)).find((x) => x.id === args.invoiceId);
      if (!inv) throw new Error("Factura no encontrada.");
      if (inv.movementId != null) throw new Error("Esa factura ya está ligada a un gasto. Deslíguela primero.");
      const movement = await validateInvoiceLink(db, hid, args.movementId);
      await requireMovementVisibleRow(ctx, db, movement, hid);
      checkInvoiceAmountMatch(movement, inv.total);
      await db.execute(sql`UPDATE invoices SET movement_id = ${args.movementId}, linked_at = ${new Date().toISOString()} WHERE id = ${args.invoiceId}`);
      const taxApplied = await applyInvoiceTaxToMovement(db, args.movementId, inv.vatAmount, null);
      ctx.invalidateQueries();
      return { ok: true as const, invoiceId: args.invoiceId, taxApplied };
    },
  }),

  // Quita el ligado. El gasto conserva su IVA (ya quedó confirmado desde
  // el documento); si el ligado era erróneo, el IVA se corrige editando
  // el gasto.
  unlinkInvoice: defineAction({
    description: "Unlinks an invoice from its expense. The expense keeps its VAT.",
    request: z.object({ householdId: z.number().int().positive(), invoiceId: z.number().int().positive() }),
    response: okRes,
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      if (!(await invoicesTableExists(db, hid))) throw invoicesMissingError();
      const inv = (await readInvoices(db, hid)).find((x) => x.id === args.invoiceId);
      if (!inv) throw new Error("Factura no encontrada.");
      await db.execute(sql`UPDATE invoices SET movement_id = NULL, linked_at = NULL WHERE id = ${args.invoiceId}`);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  // Ajustes DIOT por proveedor (pista #8 del paquete contable): el tipo
  // de operación, el tipo de tercero y la región fronteriza se eligen
  // una vez por proveedor en la vista DIOT y se guardan para los meses
  // siguientes. Sin la tabla diot_providers, la lectura devuelve vacío
  // (operación 85 por defecto) y el guardado falla con mensaje formal.
  // Validación (instructivo SAT §3.4): para tercero 04 valen 02, 03,
  // 06, 08 y 85; para tercero 15 solo 87. El extranjero (05) queda
  // fuera de v1. El manifiesto (campo 54) no se guarda: es 01 por
  // defecto y su interruptor vive solo en la vista.
  getDiotProviders: defineAction({
    description: "Reads the household's DIOT provider settings (operation type, third-party type and border region per RFC). Returns an empty list when the diot_providers table is missing.",
    request: z.object({ householdId: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true), providers: z.array(z.object({ issuerRfc: z.string(), operationType: z.string(), thirdPartyType: z.string(), borderRegion: z.string().nullable() })) }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      // Candado premium (recorte §6.2): la DIOT es parte del plan
      // Familiar. La puerta va antes de la lectura, con el mismo
      // mensaje que el candado de la vista.
      if (!(await readHouseholdPremium(db, hid))) throw new Error("La DIOT es parte del plan Familiar.");
      if (!(await diotProvidersTableExists(db, hid))) return { ok: true as const, providers: [] as { issuerRfc: string; operationType: string; thirdPartyType: string; borderRegion: string | null }[] };
      const settings = await readDiotProviders(db, hid);
      const providers = [...settings.entries()]
        .map(([issuerRfc, s]) => ({ issuerRfc, operationType: s.operationType, thirdPartyType: s.thirdPartyType, borderRegion: s.borderRegion }))
        .sort((a, b) => a.issuerRfc.localeCompare(b.issuerRfc));
      return { ok: true as const, providers };
    },
  }),

  saveDiotProvider: defineAction({
    description: "Saves (upserts) one DIOT provider setting for the household: operation type, third-party type and border region for an RFC.",
    request: z.object({
      householdId: z.number().int().positive(),
      issuerRfc: z.string().min(12).max(13),
      operationType: z.string(),
      thirdPartyType: z.string(),
      borderRegion: z.string().nullable(),
    }),
    response: z.object({ ok: z.literal(true), provider: z.object({ issuerRfc: z.string(), operationType: z.string(), thirdPartyType: z.string(), borderRegion: z.string().nullable() }) }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      // Candado premium (recorte §6.2): la DIOT es parte del plan
      // Familiar. La puerta va antes de la escritura.
      if (!(await readHouseholdPremium(db, hid))) throw new Error("La DIOT es parte del plan Familiar.");
      if (!(await diotProvidersTableExists(db, hid))) throw diotProvidersMissingError();
      const issuerRfc = args.issuerRfc.trim().toUpperCase();
      if (!/^[A-Z0-9]{12,13}$/.test(issuerRfc)) throw new Error("El RFC del proveedor no es válido.");
      if (args.thirdPartyType !== "04" && args.thirdPartyType !== "15") throw new Error("El tipo de tercero no es válido.");
      const validOps = args.thirdPartyType === "15" ? DIOT_OPERATIONS_15 : DIOT_OPERATIONS_04;
      if (!validOps.includes(args.operationType)) throw new Error("El tipo de operación no corresponde al tipo de tercero.");
      if (args.borderRegion !== null && args.borderRegion !== "N" && args.borderRegion !== "S") throw new Error("La región fronteriza no es válida.");
      await db.execute(sql`INSERT INTO diot_providers (household_id, issuer_rfc, operation_type, third_party_type, border_region) VALUES (${hid}, ${issuerRfc}, ${args.operationType}, ${args.thirdPartyType}, ${args.borderRegion}) ON CONFLICT (household_id, issuer_rfc) DO UPDATE SET operation_type = EXCLUDED.operation_type, third_party_type = EXCLUDED.third_party_type, border_region = EXCLUDED.border_region, updated_at = now()`);
      ctx.invalidateQueries();
      return { ok: true as const, provider: { issuerRfc, operationType: args.operationType, thirdPartyType: args.thirdPartyType, borderRegion: args.borderRegion } };
    },
  }),

  // Borra el registro de la factura. La puede borrar el administrador del
  // hogar o quien la subió (misma regla que el borrado de patrimonio). El
  // gasto ligado conserva su IVA; la factura puede volver a subirse.
  deleteInvoice: defineAction({
    description: "Deletes an invoice record. Only the household admin or the profile that uploaded it can delete it. The linked expense keeps its VAT; the UUID can be uploaded again.",
    request: z.object({ householdId: z.number().int().positive(), invoiceId: z.number().int().positive() }),
    response: okRes,
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      if (!(await invoicesTableExists(db, hid))) throw invoicesMissingError();
      const inv = (await readInvoices(db, hid)).find((x) => x.id === args.invoiceId);
      if (!inv) throw new Error("Factura no encontrada.");
      if (ctx.userRole !== "admin") {
        const creator = inv.createdByProfileId;
        if (creator == null) throw new Error("Solo el administrador del hogar o quien subió esta factura puede borrarla.");
        const profs = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(and(eq(schema.profiles.householdId, hid), eq(schema.profiles.userId, ctx.user.id)));
        if (!profs.some((p) => p.id === creator)) throw new Error("Solo el administrador del hogar o quien subió esta factura puede borrarla.");
      }
      await db.execute(sql`DELETE FROM invoices WHERE id = ${args.invoiceId}`);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  // Validación SAT por metadata (pista #5 del paquete contable): recibe
  // la metadata ya parseada en el teléfono, cruza por UUID + total en 5
  // estados y guarda la corrida en `pendiente` SIN aplicar nada. Subir no
  // cambia ninguna cifra: solo confirmSatValidation excluye las canceladas
  // del acreditable. Solo el administrador, solo con premium (plan
  // Familiar pagado); sin premium o sin el SQL, 400 con mensaje formal.
  validateSatMetadata: defineAction({
    description: "Crosses SAT metadata rows (already parsed on the phone) against the household invoices by UUID and total, and stores the run as pending. Uploading changes no figure; only confirmSatValidation excludes cancelled invoices from the creditable VAT. Admin only, premium only.",
    request: z.object({ householdId: z.number().int().positive(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), fileName: z.string().min(1).max(200), rows: z.array(satMetadataRowSchema).min(1).max(2000) }),
    response: z.object({ ok: z.literal(true), validation: satValidationSchema, rejected: z.array(z.object({ index: z.number(), reason: z.string() })) }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      requireSatAdmin(ctx);
      // La disponibilidad de la función se comprueba antes que el
      // candado premium: si falta el SQL, el mensaje de migración debe
      // llegar aunque falten también las columnas del premium (DB2).
      if (!(await invoicesTableExists(db, hid))) throw invoicesMissingError();
      if (!(await satColumnsExist(db, hid)) || !(await satValidationsExist(db, hid))) throw satValidationsMissingError();
      await requirePremiumHousehold(db, hid);
      const [y, mo] = args.month.split("-").map(Number);
      const monthStart = `${args.month}-01`;
      const nextMonth = new Date(y!, mo!, 1);
      const monthEnd = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, "0")}-01`;
      // IVA cobrado del mes (misma fórmula y mismos filtros que
      // getFinancialAnalysis): solo para el antes/después propuesto.
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
      const myProfileIds = new Set(profilesR.filter((p) => p.userId === ctx.user.id).map((p) => p.id));
      const isAdmin = ctx.userRole === "admin";
      const visSql = isAdmin
        ? sql`TRUE`
        : myProfileIds.size > 0
          ? sql`(visibility = 'shared' OR profile_id IN (${sql.join([...myProfileIds].map((id) => sql`${id}`), sql`, `)}))`
          : sql`visibility = 'shared'`;
      const activeSql = sql`reversal_of_id IS NULL AND id NOT IN (SELECT reversal_of_id FROM movements WHERE household_id = ${hid} AND reversal_of_id IS NOT NULL)`;
      let taxCollected = 0;
      if (await taxColumnsExist(db, hid)) {
        const taxRows = rowsOfSql<{ c: number }>(await db.execute(sql`SELECT COALESCE(SUM(CASE WHEN type = 'income' AND tax_amount IS NOT NULL THEN tax_amount ELSE 0 END), 0) AS c FROM movements WHERE household_id = ${hid} AND date >= ${monthStart} AND date < ${monthEnd} AND ${activeSql} AND ${visSql}`));
        taxCollected = round2(Number(taxRows[0]?.c ?? 0));
      }
      const allInvoices = await readInvoices(db, hid);
      const monthInvoices = allInvoices.filter((inv) => inv.issuedDate.startsWith(args.month));
      const marks = await readInvoiceSatMarks(db, hid);
      const byUuid = new Map<string, InvoiceRow>();
      for (const inv of allInvoices) byUuid.set(inv.uuid.toLowerCase(), inv);
      // Validación por fila: UUID duplicado (se toma la primera aparición)
      // y estado distinto de Vigente/Cancelado se rechazan con su motivo,
      // sin abortar la corrida. Efecto distinto de `I` («otro efecto»: sin
      // notas de crédito en v1) no entra en el cruce: se guarda y cuenta
      // como solo en SAT, con su efecto a la vista.
      const rejected: { index: number; reason: string }[] = [];
      const seen = new Set<string>();
      type AcceptedRow = SatMetadataRowInput & { pos: number; statusNorm: "Vigente" | "Cancelado"; otroEfecto: boolean };
      const accepted: AcceptedRow[] = [];
      for (let i = 0; i < args.rows.length; i++) {
        const row = args.rows[i]!;
        const key = row.uuid.toLowerCase();
        if (seen.has(key)) { rejected.push({ index: i, reason: "UUID duplicado en el archivo" }); continue; }
        const statusLower = row.status.trim().toLowerCase();
        if (statusLower !== "vigente" && statusLower !== "cancelado") { rejected.push({ index: i, reason: "Estado no válido (debe ser Vigente o Cancelado)" }); continue; }
        // Solo una fila aceptada reserva su UUID: una fila rechazada por
        // estado no bloquea otra fila con el mismo UUID (D7/D8).
        seen.add(key);
        const efectoNorm = row.efecto == null ? null : row.efecto.trim().toUpperCase() || null;
        accepted.push({ ...row, pos: accepted.length, statusNorm: statusLower === "vigente" ? "Vigente" : "Cancelado", otroEfecto: efectoNorm != null && efectoNorm !== "I" });
      }
      // Cruce por UUID (sin distinguir mayúsculas; manda el UUID, no la
      // fecha: una factura de otro mes cruzada se marca en su mes).
      const matchedByPos = new Map<number, InvoiceRow>();
      for (const row of accepted) {
        if (row.otroEfecto) continue;
        const inv = byUuid.get(row.uuid.toLowerCase());
        if (inv) matchedByPos.set(row.pos, inv);
      }
      const rowByInvoiceId = new Map<number, AcceptedRow>();
      for (const row of accepted) {
        const inv = matchedByPos.get(row.pos);
        if (inv) rowByInvoiceId.set(inv.id, row);
      }
      // Clasificación de las facturas del mes, en orden de prioridad: sin
      // metadata; cancelada (el estado manda aunque el total no coincida:
      // la cancelación es del folio); vigente con total igual (±$0.01);
      // vigente con total distinto. La exclusión ya confirmada no se toca:
      // si la metadata nueva ya no trae ese UUID, la factura queda «sin
      // metadata» pero su exclusión se mantiene (§10.6).
      const vatOf = (inv: InvoiceRow): number => round2(inv.vatAmount - inv.vatWithheld);
      const vigentes: SatValidationAnalysis["vigentes"] = [];
      const canceladas: SatValidationAnalysis["canceladas"] = [];
      const noCoinciden: SatValidationAnalysis["noCoinciden"] = [];
      const sinMetadata: SatValidationAnalysis["sinMetadata"] = [];
      let excludedVat = 0;
      let keptExcludedVat = 0;
      let keptExcludedCount = 0;
      for (const inv of monthInvoices) {
        const alreadyExcluded = marks.get(inv.id)?.status === "cancelada_confirmada";
        const row = rowByInvoiceId.get(inv.id);
        const vat = vatOf(inv);
        const issuerName = inv.issuerName ?? inv.issuerRfc;
        if (!row) {
          sinMetadata.push({ invoiceId: inv.id, issuerName, total: inv.total, vat, previouslyExcluded: alreadyExcluded });
          if (alreadyExcluded) { keptExcludedVat = round2(keptExcludedVat + vat); keptExcludedCount++; }
          continue;
        }
        if (row.statusNorm === "Cancelado") {
          canceladas.push({ invoiceId: inv.id, issuerName, total: inv.total, vat, cancelledAt: row.cancelledAt, alreadyExcluded });
          if (alreadyExcluded) { keptExcludedVat = round2(keptExcludedVat + vat); keptExcludedCount++; }
          else excludedVat = round2(excludedVat + vat);
        } else if (Math.abs(inv.total - row.total) <= 0.01) {
          vigentes.push({ invoiceId: inv.id, issuerName, total: inv.total, vat });
        } else {
          noCoinciden.push({ invoiceId: inv.id, issuerName, appTotal: inv.total, satTotal: row.total, vat });
        }
      }
      const soloSat: SatValidationAnalysis["soloSat"] = accepted
        .filter((r) => r.otroEfecto || !matchedByPos.has(r.pos))
        .map((r) => ({ uuid: r.uuid, issuerName: r.issuerName ?? r.issuerRfc, issuerRfc: r.issuerRfc, total: r.total, issuedDate: r.issuedDate, status: r.statusNorm, efecto: r.efecto }));
      const counts = {
        rows: accepted.length,
        matched: matchedByPos.size,
        vigente: vigentes.length,
        cancelada: canceladas.length,
        noCoincide: noCoinciden.length,
        sinMetadata: sinMetadata.length,
        soloSat: soloSat.length,
      };
      // Antes/después PROPUESTO (no aplicado): el acreditable de hoy
      // excluye solo lo ya confirmado; el excluido nuevo es solo lo que
      // esta corrida cancelaría por primera vez.
      let creditableBefore = 0;
      for (const inv of monthInvoices) {
        if (marks.get(inv.id)?.status === "cancelada_confirmada") continue;
        creditableBefore = round2(creditableBefore + vatOf(inv));
      }
      const creditableAfter = round2(creditableBefore - excludedVat);
      const taxPayableBefore = round2(taxCollected - creditableBefore);
      const taxPayableAfter = round2(taxCollected - creditableAfter);
      const delta = round2(taxPayableAfter - taxPayableBefore);
      let summary = `Se cruzaron ${monthInvoices.length} facturas de ${monthLabelEs(args.month)} con ${counts.rows} filas de la metadata del SAT. Coinciden ${counts.vigente}. Cancelada ${counts.cancelada}. Sin metadata ${counts.sinMetadata}. No coincide ${counts.noCoincide}. Solo en el SAT ${counts.soloSat}.`;
      if (keptExcludedCount > 0) {
        summary += ` Exclusión confirmada antes: ${keptExcludedCount} ${keptExcludedCount === 1 ? "factura" : "facturas"} por ${fmtMoneySat(keptExcludedVat)} ${keptExcludedCount === 1 ? "sigue" : "siguen"} fuera del acreditable.`;
      }
      const analysis: SatValidationAnalysis = {
        summary,
        counts,
        vigentes,
        canceladas,
        noCoinciden,
        sinMetadata,
        soloSat,
        efecto: { creditableBefore, creditableAfter, taxPayableBefore, taxPayableAfter, delta },
        checklist: [
          "Pida al emisor de la factura cancelada el comprobante que la sustituye (motivo 01) y suba su XML.",
          "Si la factura cancelada ya se declaró en un mes anterior, la corrección es con declaración complementaria: lo confirma su contador.",
          "Revise la factura que no coincide en total: el UUID es el mismo, el total no. Puede ser un error del archivo o una factura distinta.",
          "Revise si la factura solo en el SAT es suya: si lo es, suba su XML; si no, no haga nada.",
        ],
      };
      const uploaderId = await myProfileIdOf(db, hid, ctx.user.id);
      const nowIso = new Date().toISOString();
      const ins = (await db.execute(sql`INSERT INTO sat_validations (household_id, month, file_name, uploaded_at, uploaded_by_profile_id, status, rows_count, matched_count, vigente_count, cancelada_count, no_coincide_count, sin_metadata_count, solo_sat_count, analysis_json) VALUES (${hid}, ${args.month}, ${args.fileName}, ${nowIso}, ${uploaderId}, 'pendiente', ${counts.rows}, ${counts.matched}, ${counts.vigente}, ${counts.cancelada}, ${counts.noCoincide}, ${counts.sinMetadata}, ${counts.soloSat}, ${JSON.stringify(analysis)}) RETURNING id`)) as unknown as { rows?: { id: number | string }[] } | { id: number | string }[];
      // postgres.js devuelve el bigint (int8) como TEXTO (mismo defecto
      // que revocar passkeys y ligar facturas): Number() antes de
      // comparar o guardar, o la confirmación no encontraría la corrida.
      const rawId = rowsOfSql<{ id: number | string }>(ins)[0]?.id ?? null;
      const validationId = rawId == null ? null : Number(rawId);
      if (validationId == null) throw new Error("No se pudo guardar la validación.");
      for (const row of accepted) {
        const matched = matchedByPos.get(row.pos);
        await db.execute(sql`INSERT INTO sat_metadata_rows (validation_id, household_id, uuid, issuer_rfc, issuer_name, total, issued_date, status, cancelled_at, efecto, matched_invoice_id) VALUES (${validationId}, ${hid}, ${row.uuid}, ${row.issuerRfc}, ${row.issuerName}, ${row.total}, ${row.issuedDate}, ${row.statusNorm}, ${row.cancelledAt}, ${row.efecto}, ${matched ? matched.id : null})`);
      }
      // Marcas informativas en las facturas (no cambian el acreditable).
      // La exclusión ya confirmada no se toca: se mantiene aunque la
      // metadata nueva diga otra cosa (§10.6).
      const verifiedAt = nowIso;
      const markInvoice = async (inv: InvoiceRow, status: SatStatus, cancelledAt: string | null, satTotal: number | null): Promise<void> => {
        await db.execute(sql`UPDATE invoices SET sat_status = ${status}, sat_verified_at = ${verifiedAt}, sat_cancelled_at = ${cancelledAt}, sat_total = ${satTotal} WHERE id = ${inv.id}`);
      };
      for (const inv of monthInvoices) {
        if (marks.get(inv.id)?.status === "cancelada_confirmada") continue;
        const row = rowByInvoiceId.get(inv.id);
        if (!row) await markInvoice(inv, "sin_metadata", null, null);
        else if (row.statusNorm === "Cancelado") await markInvoice(inv, "cancelada", row.cancelledAt, row.total);
        else if (Math.abs(inv.total - row.total) <= 0.01) await markInvoice(inv, "vigente", null, row.total);
        else await markInvoice(inv, "no_coincide", null, row.total);
      }
      // Facturas de otros meses cruzadas por UUID: marca informativa
      // (vigente / cancelada / no coincide), nunca sin_metadata: el
      // archivo es del mes que se está viendo.
      for (const [pos, inv] of matchedByPos) {
        if (inv.issuedDate.startsWith(args.month)) continue;
        if (marks.get(inv.id)?.status === "cancelada_confirmada") continue;
        const row = accepted[pos]!;
        if (row.statusNorm === "Cancelado") await markInvoice(inv, "cancelada", row.cancelledAt, row.total);
        else if (Math.abs(inv.total - row.total) <= 0.01) await markInvoice(inv, "vigente", null, row.total);
        else await markInvoice(inv, "no_coincide", null, row.total);
      }
      ctx.invalidateQueries();
      return {
        ok: true as const,
        validation: {
          validationId, status: "pendiente" as const, fileName: args.fileName, uploadedAt: nowIso, confirmedAt: null,
          counts, creditableBefore, creditableAfter, taxPayableBefore, taxPayableAfter, excludedVat, analysis,
        },
        rejected,
      };
    },
  }),

  // Confirma una corrida de validación: las canceladas de esa corrida
  // pasan a `cancelada_confirmada` y salen del acreditable a partir de
  // ahí. Confirmación de la corrida completa, tal como se muestra (las
  // canceladas se excluyen, el resto se mantiene); si una cancelada no
  // debe excluirse, no se confirma esa corrida. Idempotente: confirmar
  // dos veces la misma corrida no duplica nada.
  confirmSatValidation: defineAction({
    description: "Confirms a SAT metadata validation run: the cancelled invoices of the run become excluded from the creditable VAT. Whole-run confirmation, as shown. Idempotent.",
    request: z.object({ householdId: z.number().int().positive(), validationId: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true), validation: satValidationSchema }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      requireSatAdmin(ctx);
      // Mismo orden que en validateSatMetadata: la disponibilidad de la
      // función antes que el candado premium (mensaje de migración).
      if (!(await invoicesTableExists(db, hid))) throw invoicesMissingError();
      if (!(await satColumnsExist(db, hid)) || !(await satValidationsExist(db, hid))) throw satValidationsMissingError();
      await requirePremiumHousehold(db, hid);
      const row = await readSatValidationById(db, hid, args.validationId);
      if (!row) throw new Error("Validación no encontrada.");
      if (row.status === "confirmado") {
        const view = satValidationFromRow(row);
        if (!view) throw new Error("Validación no encontrada.");
        return { ok: true as const, validation: view };
      }
      const metaRows = await readSatMetadataRows(db, args.validationId);
      const confirmerId = await myProfileIdOf(db, hid, ctx.user.id);
      const nowIso = new Date().toISOString();
      // La cancelación es un hecho de la factura, no del mes: se excluyen
      // todas las canceladas cruzadas de la corrida, sean del mes o no.
      for (const mr of metaRows) {
        if (mr.status !== "Cancelado" || mr.matched_invoice_id == null) continue;
        const invoiceId = Number(mr.matched_invoice_id);
        const cancelledAt = mr.cancelled_at == null ? null : (mr.cancelled_at instanceof Date ? mr.cancelled_at.toISOString().slice(0, 10) : String(mr.cancelled_at).slice(0, 10));
        await db.execute(sql`UPDATE invoices SET sat_status = 'cancelada_confirmada', sat_cancelled_at = ${cancelledAt} WHERE id = ${invoiceId}`);
      }
      await db.execute(sql`UPDATE sat_validations SET status = 'confirmado', confirmed_at = ${nowIso}, confirmed_by_profile_id = ${confirmerId} WHERE id = ${args.validationId}`);
      const updated = await readSatValidationById(db, hid, args.validationId);
      const view = updated ? satValidationFromRow(updated) : null;
      if (!view) throw new Error("Validación no encontrada.");
      ctx.invalidateQueries();
      return { ok: true as const, validation: view };
    },
  }),

  // Claves de deduplicación de la importación CSV: fecha|concepto
  // normalizado|importe|tipo de todos los movimientos visibles no
  // reversados. Antes el cliente las calculaba de data.movements (todo
  // el historial); ahora se piden bajo demanda al abrir la importación.
  listMovementKeys: defineAction({
    description: "Dedup keys (date|normalized concept|amount|type) of all visible non-reversed movements, for the CSV import duplicate check. Called on demand when the import opens.",
    request: z.object({ householdId: z.number().int().positive() }),
    response: z.object({ keys: z.array(z.string()) }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      const movsR = await db.select().from(schema.movements).where(eq(schema.movements.householdId, hid)).orderBy(desc(schema.movements.date), desc(schema.movements.id));
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
      const myProfileIds = new Set(profilesR.filter(p => p.userId === ctx.user.id).map(p => p.id));
      const canSeeMovement = (m: { visibility: string; profileId: number | null }): boolean =>
        ctx.userRole === "admin" || m.visibility === "shared" || (m.profileId != null && myProfileIds.has(m.profileId));
      const reversedIds = new Set(movsR.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
      const keys = new Set<string>();
      for (const m of movsR) {
        if (!canSeeMovement(m)) continue;
        if (m.reversalOfId != null || reversedIds.has(m.id)) continue;
        keys.add(`${m.date}|${normConcept(m.concept)}|${m.amount}|${m.type}`);
      }
      return { keys: [...keys] };
    },
  }),

  listMyTandas: defineAction({
    description: "Lists the full tanda views where the user participates by email in a household they are NOT a real member of (guest tandas from accepted tanda invitations). The tanda is shown in their own Personal space; nothing else of the inviter's household is returned. Tandas of households they belong to are already in getOverview and are excluded here.",
    request: z.object({}),
    response: z.object({ tandas: z.array(tandaViewSchema) }),
    async handler(ctx): Promise<{ tandas: z.infer<typeof tandaViewSchema>[] }> {
      const db = ctx.db;
      const email = (ctx.user.email || "").trim().toLowerCase();
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const myParts = await db.select().from(schema.tandaParticipants).where(sql`lower(${schema.tandaParticipants.email}) = ${email}`);
      const activeParts = myParts.filter(p => (p as unknown as { excluded?: number }).excluded !== 1);
      if (activeParts.length === 0) return { tandas: [] };
      const tandaIds = [...new Set(activeParts.map(p => p.tandaId))];
      const tds = await db.select().from(schema.tandas).where(inArray(schema.tandas.id, tandaIds));
      const out: z.infer<typeof tandaViewSchema>[] = [];
      const byHousehold = new Map<number, typeof tds>();
      for (const td of tds) {
        const arr = byHousehold.get(td.householdId) ?? [];
        arr.push(td);
        byHousehold.set(td.householdId, arr);
      }
      for (const [hid, htds] of byHousehold) {
        // Miembro de verdad del hogar (dueño o invitación al hogar
        // aceptada): esas tandas ya vienen en getOverview, no aquí.
        const mems = await db.select().from(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, hid), eq(schema.householdMembers.userId, ctx.user.id)));
        if (mems.length > 0 && !(await isTandaOnlyMember(db, ctx.user.id, ctx.user.email, hid))) continue;
        const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid));
        const tandasR = await db.select().from(schema.tandas).where(eq(schema.tandas.householdId, hid));
        const tandaPartsR = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.householdId, hid));
        const tandaPaysR = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.householdId, hid));
        const proofAmounts = new Map<number, number>();
        const paymentMovementAccounts = new Map<number, number>();
        try {
          const res = (await db.execute(sql`SELECT id, proof_amount FROM tanda_payments WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; proof_amount: number | null }[] } | { id: number; proof_amount: number | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) if (row.proof_amount != null) proofAmounts.set(row.id, row.proof_amount);
        } catch { /* columna aún no creada */ }
        // Cuenta de donde sale cada pago de tanda (columna movement_id,
        // supabase/add-tanda-payment-movement.sql): se lee igual de
        // tolerante; sin la columna, ningún pago tiene descuento.
        try {
          const res = (await db.execute(sql`SELECT tp.id, m.account_id FROM tanda_payments tp JOIN movements m ON m.id = tp.movement_id WHERE tp.household_id = ${hid}`)) as unknown as { rows?: { id: number; account_id: number | null }[] } | { id: number; account_id: number | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) if (row.account_id != null) paymentMovementAccounts.set(row.id, row.account_id);
        } catch { /* columna aún no creada */ }
        const mpOrderIds = new Map<number, string>();
        try {
          const res = (await db.execute(sql`SELECT id, mp_order_id FROM tanda_payments WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; mp_order_id: string | null }[] } | { id: number; mp_order_id: string | null }[];
          const rows = Array.isArray(res) ? res : (res.rows ?? []);
          for (const row of rows) if (row.mp_order_id != null) mpOrderIds.set(row.id, row.mp_order_id);
        } catch { /* columna aún no creada */ }
        // Número fijo elegido para el sorteo (columna fixed_draw_order):
        // se lee igual de tolerante; sin la columna, nadie tiene número fijo.
        const fixedDrawOrders = await readFixedDrawOrders(db, hid);
        const tandaImportances = await readTandaImportances(db, hid);
        // Arreglos 2026-11-26: tipo de tanda, destino del turno del excluido
        // y comprobante/verificación de multas — se leen igual de tolerantes.
        const tandaKinds = await readTandaKinds(db, hid);
        const participantExtras = await readParticipantExtras(db, hid);
        const fineProofs = await readFineProofs(db, hid);
        const paymentVerifiedBy = await readPaymentVerifiedBy(db, hid);
        const proofSets = await readTandaProofSets(db, hid);
        const tandaInvsR = await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.householdId, hid)).orderBy(desc(schema.tandaInvitations.id));
        const orgRatingsR = await db.select().from(schema.organizerRatings).where(eq(schema.organizerRatings.householdId, hid)).orderBy(desc(schema.organizerRatings.id));
        const safeRows = async <T>(fn: () => Promise<T[]>): Promise<T[]> => { try { return await fn(); } catch { return []; } };
        const tandaFinesR = await safeRows(() => db.select().from(schema.tandaFines).where(eq(schema.tandaFines.householdId, hid)));
        const tandaVotesR = await safeRows(() => db.select().from(schema.tandaVotes).where(eq(schema.tandaVotes.householdId, hid)));
        const tandaDeliveriesR = await safeRows(() => db.select().from(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.householdId, hid)));
        const tandaFundEntriesR = await safeRows(() => db.select().from(schema.tandaFundEntries).where(eq(schema.tandaFundEntries.householdId, hid)));
        const myProfileId = profilesR.find(p => p.userId === ctx.user.id)?.id ?? null;
        for (const td of htds) {
          out.push(await assembleTandaView(ctx, td, { profilesR, tandasR, tandaPartsR, tandaPaysR, proofAmounts, proofSets, paymentMovementAccounts, mpOrderIds, fixedDrawOrders, tandaImportances, tandaKinds, participantExtras, fineProofs, paymentVerifiedBy, tandaFinesR, tandaVotesR, tandaDeliveriesR, tandaFundEntriesR, orgRatingsR, tandaInvsR, todayStr }, { isAdmin: false, myProfileId }));
        }
      }
      return { tandas: out };
    },
  }),
  createHousehold: defineAction({
    description: "Creates the household and seeds default categories.",
    request: z.object({ mode: z.enum(["personal","familiar"]).default("familiar"), name: z.string().min(1).max(120), currency: z.enum(["MXN","USD","EUR"]).default("MXN"), cutoffDay: z.number().int().min(1).max(28).default(1), contributionRule: z.enum(["equal","proportional"]).default("equal"), approvalRule: z.enum(["unanimous","majority"]).default("unanimous"), approvalThreshold: z.number().min(0).max(100_000_000).default(1500), ownerName: z.string().min(1).max(80), ownerLastName: z.string().max(80).default(""), ownerIncome: z.number().min(0).max(100_000_000).default(0) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      if (ctx.householdId != null) throw new Error("Ya pertenece a un hogar. Para crear otro hogar, primero debe salir del actual.");
      const [hh] = await db.insert(schema.households).values({ ownerUserId: ctx.user.id, name: args.name, currency: args.currency, cutoffDay: args.cutoffDay, contributionRule: args.contributionRule, approvalRule: args.approvalRule, approvalThreshold: args.approvalThreshold, mode: args.mode }).returning({ id: schema.households.id });
      if (!hh) throw new Error("No se pudo crear el hogar");
      const [owner] = await db.insert(schema.profiles).values({ householdId: hh.id, userId: ctx.user.id, name: args.ownerName, lastName: args.ownerLastName || null, role: "admin", kind: "adult", monthlyIncome: args.ownerIncome, fixedCommitments: 0 }).returning({ id: schema.profiles.id });
      await db.insert(schema.householdMembers).values({ householdId: hh.id, userId: ctx.user.id, profileId: owner?.id ?? null, role: "admin" });
      await logActivity(ctx, hh.id, "Hogar creado", `${args.name} · modo ${args.mode}`);
      const cats: { householdId:number; name:string; kind:"income"|"expense"; isSystem:number; isActive:number; subcategories:string }[] = [];
      for (const [name, subs] of INCOME_CATS) cats.push({ householdId: hh.id, name, kind: "income", isSystem: 1, isActive: 1, subcategories: JSON.stringify(subs) });
      for (const [name, subs] of EXPENSE_CATS) cats.push({ householdId: hh.id, name, kind: "expense", isSystem: 1, isActive: 1, subcategories: JSON.stringify(subs) });
      for (const c of cats) await db.insert(schema.categories).values(c);
      ctx.invalidateQueries();
      return { ok: true, id: hh.id };
    },
  }),

  updateHousehold: defineAction({
    description: "Updates household rules and settings.",
    request: z.object({ id: z.number(), name: z.string().min(1), currency: z.enum(["MXN","USD","EUR"]), cutoffDay: z.number().int().min(1).max(28), contributionRule: z.enum(["equal","proportional"]), approvalRule: z.enum(["unanimous","majority"]), approvalThreshold: z.number().min(0), mode: z.enum(["personal","familiar"]).default("familiar") }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      await db.update(schema.households).set({ name: args.name, currency: args.currency, cutoffDay: args.cutoffDay, contributionRule: args.contributionRule, approvalRule: args.approvalRule, approvalThreshold: args.approvalThreshold, mode: args.mode }).where(eq(schema.households.id, args.id));
      ctx.invalidateQueries(); return { ok: true, id: args.id };
    },
  }),

  // Régimen fiscal del hogar (pista ISR del paquete contable,
  // 2026-12-06): se elige una vez y se puede cambiar después, solo el
  // administrador, con confirmación en el cliente. Las estimaciones son
  // derivadas (nada se guarda por mes): cambiar el régimen recalcula
  // todo y no se guarda historial en v1. El despachador ya verificó la
  // membresía («No pertenece a este hogar.»); aquí, en este orden:
  // (1) solo el administrador, (2) columnas de la migración (sin
  // ellas no se puede saber si hay premium), (3) premium, (4) régimen
  // permitido. El régimen llega como string a propósito: con un
  // z.enum, «arrendamiento» fallaría en el zod del despachador con su
  // mensaje genérico y la especificación pide el 400 exacto «Ese
  // régimen no se estima en esta versión.». Sin analítica nueva: el
  // cambio de régimen no es una acción de uso que se registre.
  setTaxRegime: defineAction({
    description: "Sets the household tax regime for the ISR estimate (RESICO or business activity). Admin only, premium only.",
    request: z.object({ householdId: z.number().int().positive(), regime: z.string() }),
    response: z.object({ ok: z.literal(true), taxRegime: z.enum(["resico", "actividad_empresarial"]), taxRegimeSetAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede elegir el régimen.");
      const settings = await readHouseholdTaxSettings(db, hid);
      if (!settings.columnsExist) throw new Error("ISR no disponible: falta aplicar la migración en la base de datos (add-households-tax-regime.sql).");
      if (!isPremiumHousehold(settings)) throw new Error("La estimación de ISR es parte del plan Familiar.");
      if (args.regime !== "resico" && args.regime !== "actividad_empresarial") throw new Error("Ese régimen no se estima en esta versión.");
      const nowIso = new Date().toISOString();
      try {
        await db.execute(sql`UPDATE households SET tax_regime = ${args.regime}, tax_regime_set_at = ${nowIso} WHERE id = ${hid}`);
      } catch {
        throw new Error("ISR no disponible: falta aplicar la migración en la base de datos (add-households-tax-regime.sql).");
      }
      ctx.invalidateQueries();
      return { ok: true as const, taxRegime: args.regime, taxRegimeSetAt: nowIso };
    },
  }),

  saveProfile: defineAction({
    description: "Creates or updates a profile (adult or dependent).",
    request: z.object({ id: z.number().optional(), householdId: z.number(), name: z.string().min(1), lastName: z.string().optional(), role: z.enum(["admin","member"]).optional(), email: z.string().optional(), kind: z.enum(["adult","dependent"]), dependentType: z.string().optional(), monthlyIncome: z.number().min(0).default(0), fixedCommitments: z.number().min(0).default(0) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db; if (args.role === "admin" && ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede asignar el rol de administrador.");
      if (args.id) { await requireRowHousehold(db, schema.profiles, args.id, args.householdId, "El perfil indicado");
        // Solo el admin puede CAMBIAR el rol de un perfil: la comprobación
        // de arriba solo bloquea asignar «admin». Si el rol enviado es
        // distinto al rol actual de la fila y quien llama no es admin, se
        // rechaza (un miembro no puede degradar al admin). Si el rol no
        // cambia, un miembro sigue editando su propio perfil.
        if (args.role) { const cur = await db.select({ role: schema.profiles.role }).from(schema.profiles).where(eq(schema.profiles.id, args.id)).limit(1); if (cur[0] && cur[0].role !== args.role && ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede cambiar el rol de un perfil."); }
        await db.update(schema.profiles).set({ name: args.name, lastName: args.lastName||null, ...(args.role?{role:args.role}:{}) , email: args.email||null, kind: args.kind, dependentType: args.dependentType||null, monthlyIncome: args.monthlyIncome, fixedCommitments: args.fixedCommitments }).where(eq(schema.profiles.id, args.id)); ctx.invalidateQueries(); return { ok: true, id: args.id }; }
      const [r] = await db.insert(schema.profiles).values({ householdId: args.householdId, name: args.name, lastName: args.lastName||null, role: args.role||"member", email: args.email||null, kind: args.kind, dependentType: args.dependentType||null, monthlyIncome: args.monthlyIncome, fixedCommitments: args.fixedCommitments }).returning({ id: schema.profiles.id });
      ctx.invalidateQueries(); return { ok: true, id: r?.id };
    },
  }),
  deleteProfile: defineAction({ description: "Deletes a profile.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; await db.delete(schema.profiles).where(eq(schema.profiles.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),

  saveAccount: defineAction({
    description: "Creates or updates an account.",
    request: z.object({ id: z.number().optional(), householdId: z.number(), name: z.string().min(1), type: z.enum(["bank","cash","credit","investment","loan"]), visibility: vis, initialBalance: z.number(), ownerProfileId: z.number().nullable().optional(), currency: z.enum(["MXN","USD","EUR"]).optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), savedCurrency: z.boolean() }),
    async handler(ctx,args): Promise<{ ok: true; id?: number; savedCurrency: boolean }> {
      const db = ctx.db;
      // Moneda de la cuenta (alcance B): libre entre MXN/USD/EUR, sin
      // importar la moneda del hogar; por defecto, la del hogar. El
      // saldo inicial se escribe en la moneda de la cuenta y se guarda
      // su equivalente en moneda del hogar (initialBalance), convertido
      // UNA vez al crear. Al editar, solo se reconvierte si cambió el
      // saldo inicial escrito o la moneda; cambiar solo el nombre no
      // mueve nada. El original escrito queda en initial_balance_original.
      const hhCurrency = await householdCurrencyOf(db, args.householdId);
      const accCurrency = args.currency ?? hhCurrency;
      const convertInitial = async (typed: number): Promise<number> => {
        if (accCurrency === hhCurrency) return typed;
        const r = await getRate(db, accCurrency, hhCurrency);
        return toHousehold(typed, r.rate);
      };
      if (args.id) {
        await requireRowHousehold(db, schema.accounts, args.id, args.householdId, "La cuenta indicada");
        const curFx = (await readAccountFx(db, args.householdId)).get(args.id);
        const curRow = (await db.select().from(schema.accounts).where(eq(schema.accounts.id, args.id)).limit(1))[0];
        const curCurrency = curFx?.currency ?? hhCurrency;
        const curOriginal = curFx?.initialBalanceOriginal ?? curRow?.initialBalance ?? 0;
        let initialBalance = curRow?.initialBalance ?? args.initialBalance;
        let initialOriginal: number | null = curFx?.initialBalanceOriginal ?? null;
        if (accCurrency !== curCurrency || Math.round(args.initialBalance * 100) !== Math.round(curOriginal * 100)) {
          initialBalance = await convertInitial(args.initialBalance);
          initialOriginal = args.initialBalance;
        }
        await db.update(schema.accounts).set({name:args.name,type:args.type,visibility:args.visibility,initialBalance,ownerProfileId:args.ownerProfileId??null}).where(eq(schema.accounts.id,args.id));
        const needsWrite = accCurrency !== hhCurrency || curCurrency !== hhCurrency;
        const savedCurrency = needsWrite ? await writeAccountFx(db, args.id, accCurrency, initialOriginal) : true;
        ctx.invalidateQueries();
        return { ok: true as const, id: args.id, savedCurrency };
      }
      const initialBalance = await convertInitial(args.initialBalance);
      const [r] = await db.insert(schema.accounts).values({householdId:args.householdId,name:args.name,type:args.type,visibility:args.visibility,initialBalance,ownerProfileId:args.ownerProfileId??null}).returning({id:schema.accounts.id});
      const savedCurrency = r?.id != null && accCurrency !== hhCurrency ? await writeAccountFx(db, r.id, accCurrency, args.initialBalance) : true;
      ctx.invalidateQueries();
      return { ok: true as const, id: r?.id, savedCurrency };
    },
  }),
  deleteAccount: defineAction({ description: "Deletes an account.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; await db.delete(schema.accounts).where(eq(schema.accounts.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),

  saveCategory: defineAction({
    description: "Creates a category with subcategories, or updates/archives/restores one (admin only). With id it renames, archives (isActive 0) or restores (isActive 1): only the household admin can do that, the kind never changes, and renaming checks for duplicates. Creating a category whose name already exists in the household (same kind, ignoring case and extra spaces) reuses it and returns its id instead of duplicating it. Apartados 50/30/20: apartado/apartadoSubs set the category label and per-subcategory exceptions; changing them on an existing category is admin-only like renaming, the creator may set the initial label, and savedApartado=false means the optional SQL columns are not there yet (the label was not stored, nothing breaks).",
    request: z.object({ id: z.number().optional(), householdId: z.number(), name: z.string().min(1).max(40), kind: z.enum(["income","expense"]), subcategories: z.array(z.string()).default([]), isActive: z.number().default(1), apartado: z.enum(["necesidades","entretenimiento","ahorro","negocio","sin_clasificar"]).nullable().optional(), apartadoSubs: z.record(z.string(), z.enum(["necesidades","entretenimiento","ahorro","negocio","sin_clasificar","excluido"])).nullable().optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), savedApartado: z.boolean().optional() }),
    async handler(ctx,args): Promise<{ ok: true; id?: number; savedApartado?: boolean }>{ const db=ctx.db; const subs=JSON.stringify(args.subcategories); const name=args.name.trim().replace(/\s+/g," "); if(!name) throw new Error("Escriba el nombre de la categoría.");
      const wantsApartado = args.apartado !== undefined || args.apartadoSubs !== undefined;
      if(args.id){
        await requireRowHousehold(db, schema.categories, args.id, args.householdId, "La categoría indicada");
        // M28 (2026-12-09): editar, archivar y restaurar es solo del admin
        // del hogar. Crear (sin id) sigue abierto a todos, como hoy; por
        // eso el candado vive aquí y no en ADMIN_ONLY.
        const cur=(await db.select().from(schema.categories).where(eq(schema.categories.id,args.id)).limit(1))[0];
        if(!cur) throw new Error("La categoría indicada no pertenece a este hogar.");
        // Apartados (ajuste Rebeca 2026-12-15): cambiar etiqueta o
        // excepciones puede el administrador y también el dueño en su
        // espacio personal (solo la etiqueta: nombre, subcategorías y
        // archivo siguen siendo del administrador). En hogar Familiar
        // compartido, miembro no admin no puede (decisión abierta).
        const hhRow=(await db.select().from(schema.households).where(eq(schema.households.id,args.householdId)).limit(1))[0];
        const isOwnerPersonal = hhRow?.mode==="personal" && hhRow?.ownerUserId===ctx.user.id;
        const onlyApartado = wantsApartado && name===cur.name && subs===cur.subcategories && args.isActive===cur.isActive;
        if(ctx.userRole!=="admin" && !(isOwnerPersonal && onlyApartado)) throw new Error("Solo el administrador del hogar puede editar o archivar categorías.");
        const archiving=cur.isActive!==0 && args.isActive===0;
        const restoring=cur.isActive===0 && args.isActive!==0;
        // «Tanda» se recrea sola (ensureTandaCategory): no se archiva.
        if(archiving && cur.kind==="expense" && cur.name.trim().toLowerCase()==="tanda") throw new Error("La categoría «Tanda» la crea la app para los pagos de tanda y no se puede archivar.");
        // M28, pregunta 10: la lista semilla de subcategorías se deriva
        // del NOMBRE (seedSubcategoriesFor), no de un dato guardado: al
        // renombrar «Alimentación» sus subcategorías de cajón pasan a ser
        // borrables. Se acepta y se documenta; congelar la lista exigiría
        // una columna nueva + SQL para un caso borde.
        // El tipo no se cambia al editar: se conserva el que ya tiene.
        // Duplicado al renombrar, con la misma normalización que el create.
        const sameKind=await db.select().from(schema.categories).where(and(eq(schema.categories.householdId,args.householdId),eq(schema.categories.kind,cur.kind)));
        if(sameKind.some(c=>c.id!==args.id && c.name.trim().replace(/\s+/g," ").toLowerCase()===name.toLowerCase())) throw new Error("Ya existe una categoría con ese nombre.");
        await db.update(schema.categories).set({name,subcategories:subs,isActive:args.isActive}).where(eq(schema.categories.id,args.id));
        // Apartados 50/30/20: la etiqueta solo se toca si el cliente la
        // manda (archivar/restaurar/renombrar sin ella no la borran). El
        // candado de administrador de arriba ya cubre el cambio.
        let savedApartado: boolean | undefined;
        if(wantsApartado){
          const curStored = (await readCategoryApartados(db, args.householdId)).byId.get(args.id);
          savedApartado = await writeCategoryApartado(db, args.id,
            args.apartado !== undefined ? args.apartado : (curStored?.apartado as ApartadoStored | null ?? null),
            args.apartadoSubs !== undefined ? args.apartadoSubs : parseApartadoSubs(curStored?.apartadoSubs));
        }
        // Al archivar se desactivan sus reglas de auto-categorización y al
        // restaurar se reactivan (M28 §5.1): una regla no debe seguir
        // llenando el formulario con una categoría archivada.
        if(archiving || restoring){ try{ await db.update(schema.categoryRules).set({isActive:archiving?0:1}).where(and(eq(schema.categoryRules.householdId,args.householdId),eq(schema.categoryRules.categoryId,args.id))); }catch{ /* tabla aún no creada */ } }
        ctx.invalidateQueries(); return {ok:true,id:args.id,...(savedApartado!==undefined?{savedApartado}:{})};
      }
      const existing=await db.select().from(schema.categories).where(and(eq(schema.categories.householdId,args.householdId),eq(schema.categories.kind,args.kind))); const dup=existing.find(c=>c.name.trim().replace(/\s+/g," ").toLowerCase()===name.toLowerCase());
      if(dup){
        // Reusar una categoría existente no es crearla: cambiar su
        // etiqueta es editarla, solo administrador. Un miembro que
        // manda etiqueta al reusar no la cambia (savedApartado=false).
        let savedApartado: boolean | undefined;
        if(wantsApartado){
          const hhDup=(await db.select().from(schema.households).where(eq(schema.households.id,args.householdId)).limit(1))[0];
          const canLabel = ctx.userRole==="admin" || (hhDup?.mode==="personal" && hhDup?.ownerUserId===ctx.user.id);
          savedApartado = canLabel
            ? await writeCategoryApartado(db, dup.id, args.apartado ?? null, args.apartadoSubs ?? null)
            : false;
        }
        ctx.invalidateQueries(); return {ok:true,id:dup.id,...(savedApartado!==undefined?{savedApartado}:{})};
      }
      const [r]=await db.insert(schema.categories).values({householdId:args.householdId,name,kind:args.kind,subcategories:subs,isSystem:0,isActive:1}).returning({id:schema.categories.id});
      let savedApartado: boolean | undefined;
      if(wantsApartado && r?.id) savedApartado = await writeCategoryApartado(db, r.id, args.apartado ?? null, args.apartadoSubs ?? null);
      ctx.invalidateQueries(); return {ok:true,id:r?.id,...(savedApartado!==undefined?{savedApartado}:{})}; },
  }),

  countCategoryUsage: defineAction({
    description: "Counts how many movements, budgets, auto-categorisation rules and recurring rules use a category, for the archive dialog (M28).",
    request: z.object({ householdId: z.number(), categoryId: z.number() }),
    response: z.object({ ok: z.literal(true), movements: z.number(), budgets: z.number(), rules: z.number(), recurring: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db;
      const cat = (await db.select().from(schema.categories).where(eq(schema.categories.id, args.categoryId)).limit(1))[0];
      if (!cat || cat.householdId !== args.householdId) throw new Error("La categoría indicada no pertenece a este hogar.");
      const movs = await db.select({ id: schema.movements.id }).from(schema.movements).where(and(eq(schema.movements.householdId, args.householdId), eq(schema.movements.categoryId, args.categoryId)));
      const buds = await db.select({ id: schema.budgets.id }).from(schema.budgets).where(and(eq(schema.budgets.householdId, args.householdId), eq(schema.budgets.categoryId, args.categoryId)));
      let rules = 0; try { rules = (await db.select({ id: schema.categoryRules.id }).from(schema.categoryRules).where(and(eq(schema.categoryRules.householdId, args.householdId), eq(schema.categoryRules.categoryId, args.categoryId)))).length; } catch { rules = 0; }
      let recurring = 0; try { recurring = (await db.select({ id: schema.recurringRules.id }).from(schema.recurringRules).where(and(eq(schema.recurringRules.householdId, args.householdId), eq(schema.recurringRules.categoryId, args.categoryId)))).length; } catch { recurring = 0; }
      return { ok: true, movements: movs.length, budgets: buds.length, rules, recurring };
    },
  }),

  addSubcategory: defineAction({
    description: "Adds a new subcategory to an existing category (from the movement form or the Categories tab). If it already exists, it is reused without duplicating.",
    request: z.object({ categoryId: z.number(), name: z.string().min(1).max(60) }),
    response: z.object({ ok: z.literal(true), subcategories: z.array(z.string()), added: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; subcategories: string[]; added: boolean }> {
      const db = ctx.db;
      const rows = await db.select().from(schema.categories).where(eq(schema.categories.id, args.categoryId));
      const cat = rows[0]; if (!cat) throw new Error("Categoría no encontrada.");
      let subs: string[] = []; try { subs = JSON.parse(cat.subcategories) as string[]; } catch { subs = []; }
      const name = args.name.trim();
      const exists = subs.some(s=>s.toLowerCase()===name.toLowerCase());
      if (!exists) { subs.push(name); await db.update(schema.categories).set({ subcategories: JSON.stringify(subs) }).where(eq(schema.categories.id, args.categoryId)); }
      ctx.invalidateQueries(); return { ok: true, subcategories: subs, added: !exists };
    },
  }),
  removeSubcategory: defineAction({
    description: "Removes a subcategory added later from a category. Seed subcategories (the ones the household is created with) cannot be removed. Movements already recorded keep their subcategory text.",
    request: z.object({ categoryId: z.number(), name: z.string().min(1) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const rows = await db.select().from(schema.categories).where(eq(schema.categories.id, args.categoryId));
      const cat = rows[0]; if (!cat) throw new Error("Categoría no encontrada.");
      let subs: string[] = []; try { subs = JSON.parse(cat.subcategories) as string[]; } catch { subs = []; }
      // Las subcategorías iniciales («de cajón») no se borran: solo las
      // agregadas después. La semilla manda por nombre de categoría.
      const seed = seedSubcategoriesFor(cat.kind, cat.name);
      if (seed.some(s=>s.toLowerCase()===args.name.trim().toLowerCase())) throw new Error("Las subcategorías iniciales no se pueden borrar.");
      subs = subs.filter(s=>s.toLowerCase()!==args.name.trim().toLowerCase());
      await db.update(schema.categories).set({ subcategories: JSON.stringify(subs) }).where(eq(schema.categories.id, args.categoryId));
      ctx.invalidateQueries(); return { ok: true };
    },
  }),

  scanReceipt: defineAction({
    description: "Reads a purchase receipt photo with AI (store, date, itemized products with amounts, and total) and creates one expense movement per product automatically, attaching the photo as proof to each. Nothing is typed manually by the user.",
    request: z.object({ householdId: z.number(), image: z.object({ dataBase64: z.string(), mimeType: z.string() }), categoryId: z.number().nullable().optional(), visibility: vis.default("shared"), profileId: z.number().nullable().optional(), accountId: z.number().nullable().optional() }),
    response: z.object({ ok: z.literal(true), created: z.number(), store: z.string().nullable(), totalDetected: z.number(), items: z.array(z.object({ name: z.string(), amount: z.number() })) }),
    async handler(ctx, args): Promise<{ ok: true; created: number; store: string | null; totalDetected: number; items: { name: string; amount: number }[] }> {
      await rateLimit("scanReceipt", 10, 60_000);
      if (args.image.dataBase64.length > 12_000_000) throw new Error("La fotografía es demasiado grande para la lectura automática (máximo aproximado de 9 MB).");
      if (args.image.mimeType !== "image/jpeg" && args.image.mimeType !== "image/png") throw new Error("Para la lectura automática, la fotografía debe enviarse en formato JPG o PNG.");
      const receiptSchema = z.object({
        store: z.string().nullable(),
        date: z.string().nullable(),
        items: z.array(z.object({ name: z.string(), amount: z.number() })),
        total: z.number(),
        suggestedCategory: z.string().nullable(),
      });
      const read = await ctx.inference.complete("Lea el comprobante de compra de la imagen y extraiga con precisión: el nombre de la tienda o comercio, la fecha de la compra tal como aparece impresa (si no es legible, deje el campo vacío), cada producto comprado con su importe individual, el importe total del comprobante y la categoría de gasto que mejor describe la compra (por ejemplo: Alimentación, Transporte, Salud, Servicios, Entretenimiento). No invente productos ni importes que no aparezcan en la imagen.", {
        schema: receiptSchema,
        images: [{ dataBase64: args.image.dataBase64, mimeType: args.image.mimeType, caption: "Fotografía del comprobante de compra" }],
      });
      const db = ctx.db;
      const key = `receipts/${args.householdId}/${Date.now()}-${Math.floor(Math.random()*1e9)}`;
      await ctx.blobs.put(key, Buffer.from(args.image.dataBase64, "base64"), { contentType: args.image.mimeType });
      const nowD = new Date(); const todayStr = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
      const dateOk = read.date && /^\d{4}-\d{2}-\d{2}$/.test(read.date) ? read.date : todayStr;
      let categoryId = args.categoryId ?? null;
      if (!categoryId && read.suggestedCategory) {
        const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, args.householdId));
        const sug = read.suggestedCategory.toLowerCase();
        const match = cats.find(c=>c.kind==="expense" && (c.name.toLowerCase()===sug || sug.includes(c.name.toLowerCase()) || c.name.toLowerCase().includes(sug)));
        categoryId = match?.id ?? null;
      }
      const items = read.items.filter(i=>i.name.trim() && i.amount>0);
      const finalItems = items.length>0 ? items : (read.total>0 ? [{ name: read.store || "Compra registrada desde el comprobante", amount: read.total }] : []);
      if (finalItems.length===0) throw new Error("No se pudo leer ningún producto ni el total del comprobante. Verifique que la fotografía sea nítida e inténtelo de nuevo.");
      const store = (read.store || "").trim();
      let totalCreated = 0;
      for (const it of finalItems) {
        const concept = store ? `${store} — ${it.name.trim()}` : it.name.trim();
        const [created] = await db.insert(schema.movements).values({ householdId: args.householdId, type: "expense", amount: Math.round(it.amount*100)/100, concept, accountId: args.accountId ?? null, toAccountId: null, categoryId, subcategory: null, date: dateOk, visibility: args.visibility, profileId: args.profileId ?? null, receiptBlobKey: key }).returning({ id: schema.movements.id });
        if (created?.id) await checkMovementAlerts(ctx, { householdId: args.householdId, movementId: created.id, type: "expense", amount: Math.round(it.amount*100)/100, categoryId, visibility: args.visibility, date: dateOk });
        totalCreated += it.amount;
      }
      await logActivity(ctx, args.householdId, "Comprobante leído automáticamente", `Se crearon ${finalItems.length} gasto(s)${store?` de ${store}`:""} por un total de $${Math.round(totalCreated*100)/100}.`);
      ctx.invalidateQueries();
      return { ok: true, created: finalItems.length, store: store || null, totalDetected: Math.round(totalCreated*100)/100, items: finalItems.map(i=>({ name: i.name.trim(), amount: Math.round(i.amount*100)/100 })) };
    },
  }),

  saveMovement: defineAction({
    description: "Creates or updates a movement (income, expense, transfer, debt payment).",
    request: z.object({ id: z.number().optional(), householdId: z.number(), type: z.enum(["income","expense","transfer","debt_payment"]), amount: z.number().positive().max(100_000_000), currency: z.enum(["MXN","USD","EUR"]).optional(), toAmount: z.number().positive().max(100_000_000).optional(), concept: z.string().min(1).max(200), accountId: z.number().nullable().optional(), toAccountId: z.number().nullable().optional(), categoryId: z.number().nullable().optional(), subcategory: z.string().max(60).optional(), budgetId: z.number().nullable().optional(), taxRate: z.number().nullable().optional(), taxAmount: z.number().nullable().optional(), isDeductible: z.boolean().nullable().optional(), splits: z.array(z.object({ categoryId: z.number(), amount: z.number().positive().max(100_000_000), budgetId: z.number().nullable().optional() })).min(2).max(20).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), visibility: vis, profileId: z.number().nullable().optional(), receipt: z.object({ dataBase64: z.string().max(16_000_000), mimeType: z.string() }).optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), savedBudgetAssignment: z.boolean(), savedConversion: z.boolean(), savedTax: z.boolean(), savedDeductible: z.boolean(), splitGroupId: z.string().nullable().optional(), ids: z.array(z.number()).optional() }),
    async handler(ctx,args): Promise<{ ok: true; id?: number; savedBudgetAssignment: boolean; savedConversion: boolean; savedTax: boolean; savedDeductible: boolean; splitGroupId?: string | null; ids?: number[] }>{ const db=ctx.db; let receiptBlobKey: string|null|undefined = undefined;
      if (args.receipt) { const okTypes=["image/jpeg","image/png","image/webp"]; if (!okTypes.includes(args.receipt.mimeType)) throw new Error("La foto del comprobante debe estar en formato JPG, PNG o WebP."); const key=`receipts/${args.householdId}/${Date.now()}-${Math.floor(Math.random()*1e9)}`; const bytes=Buffer.from(args.receipt.dataBase64,"base64"); await ctx.blobs.put(key, bytes, { contentType: args.receipt.mimeType }); receiptBlobKey=key; }
      // Permisos por hogar: toda referencia (cuenta, categoría, perfil) debe pertenecer al mismo
      // hogar del movimiento; una referencia de otro hogar se rechaza en el servidor.
      if (args.accountId) { const r = await db.select().from(schema.accounts).where(eq(schema.accounts.id, args.accountId)); if (!r[0] || r[0].householdId !== args.householdId) throw new Error("La cuenta indicada no pertenece a este hogar."); }
      if (args.toAccountId) { const r = await db.select().from(schema.accounts).where(eq(schema.accounts.id, args.toAccountId)); if (!r[0] || r[0].householdId !== args.householdId) throw new Error("La cuenta destino no pertenece a este hogar."); }
      if (args.categoryId) { const r = await db.select().from(schema.categories).where(eq(schema.categories.id, args.categoryId)); if (!r[0] || r[0].householdId !== args.householdId) throw new Error("La categoría indicada no pertenece a este hogar."); if (r[0].isActive === 0) throw new Error(args.type === "income" ? "La categoría de este ingreso se archivó. Elija otra categoría." : "La categoría de este gasto se archivó. Elija otra categoría."); }
      if (args.profileId) { const r = await db.select().from(schema.profiles).where(eq(schema.profiles.id, args.profileId)); if (!r[0] || r[0].householdId !== args.householdId) throw new Error("El perfil indicado no pertenece a este hogar."); }
      // Gasto dividido: se guarda como una fila por parte, todas con el
      // mismo identificador de grupo (saveSplitMovement). La categoría
      // única, la subcategoría y el budgetId del nivel superior no
      // aplican: cada parte lleva los suyos.
      // Conversión de moneda (alcance B): la moneda del movimiento es la
      // elegida (por defecto, la de la cuenta); solo hay conversión cuando
      // difiere de la del hogar. La moneda es del movimiento entero, no
      // por parte (los splits no llevan moneda propia).
      const hhCurrency = await householdCurrencyOf(db, args.householdId);
      const accFxMap = await readAccountFx(db, args.householdId);
      const accCurrency = args.accountId ? (accFxMap.get(args.accountId)?.currency ?? hhCurrency) : hhCurrency;
      const mvCurrency = args.currency ?? accCurrency;
      const destCurrency = args.type === "transfer" && args.toAccountId ? (accFxMap.get(args.toAccountId)?.currency ?? hhCurrency) : null;
      if (args.splits) {
        let splitFx: MovementFx | null = null;
        if (mvCurrency !== hhCurrency) {
          const frozen = await resolveSplitGroupConversion(db, args.householdId, hhCurrency, mvCurrency, args.amount, args.id);
          const rate = frozen ?? await getRate(db, mvCurrency, hhCurrency);
          splitFx = { originalAmount: args.amount, originalCurrency: mvCurrency, exchangeRate: rate.rate, exchangeRateDate: rate.rateDate, transferToAmount: null };
        }
        const splitRes = await saveSplitMovement(ctx, { ...args, splits: args.splits }, receiptBlobKey ?? null, { movementCurrency: mvCurrency, householdCurrency: hhCurrency, fx: splitFx });
        return { ...splitRes, savedTax: true, savedDeductible: true };
      }
      if (args.id) { const r = await requireMovementVisible(ctx, db, args.id, args.householdId); if (r.reversalOfId != null) throw new Error("Una reversión no puede editarse; forma parte del registro de auditoría."); }
      // Asignación a un presupuesto (pregunta al meter el gasto): si el
      // cliente eligió uno, debe existir, pertenecer al hogar y
      // corresponder al gasto (misma categoría y mes; si lleva
      // subcategoría, la misma). Se valida ANTES de guardar, para no
      // dejar el movimiento creado con una asignación imposible. El
      // cliente solo manda un presupuesto que coincide (la pregunta solo
      // aparece cuando coinciden los dos); «Pagar del presupuesto» no
      // manda budgetId si hoy ya no es el mes del presupuesto.
      // budgetId -1 es la exclusión explícita («gastos generales») y no
      // se valida contra la tabla de presupuestos.
      const isExpenseType = args.type === "expense" || args.type === "debt_payment";
      if (isExpenseType && args.budgetId != null && args.budgetId !== -1) {
        const brow = (await db.select().from(schema.budgets).where(eq(schema.budgets.id, args.budgetId)).limit(1))[0];
        if (!brow || brow.householdId !== args.householdId) throw new Error("El presupuesto indicado no pertenece a este hogar.");
        const subB = (await readBudgetExtras(db, args.householdId)).get(args.budgetId)?.subcategory ?? null;
        if (brow.categoryId !== args.categoryId || brow.month !== args.date.slice(0, 7) || (subB != null && subB !== (args.subcategory || null))) throw new Error("El presupuesto indicado no corresponde a este gasto.");
      }
      // Guarda la asignación (o la limpia, o la reevalúa) y dice si
      // quedó guardada: sin la columna (falta correr
      // supabase/add-movement-budget-assignment.sql) devuelve false y el
      // cliente avisa, en vez de romper. Al editar sin elegir (el cliente
      // no manda budgetId), la asignación guardada se conserva si sigue
      // valiendo con los datos nuevos; si no, se limpia y el gasto cae en
      // las reglas de reclamo. Al cambiar a un tipo que no es gasto, la
      // asignación se limpia (un ingreso no pertenece a ningún
      // presupuesto). La asignación se escribe ANTES de los avisos, para
      // que el aviso de 80% o de excedido ya la tenga en cuenta.
      const storeAssignment = async (movementId: number): Promise<boolean> => {
        if (!isExpenseType) { if (args.id) await writeMovementBudgetId(db, movementId, null); return true; }
        if (args.budgetId != null) return await writeMovementBudgetId(db, movementId, args.budgetId);
        if (args.budgetId === null) { if (args.id) await writeMovementBudgetId(db, movementId, null); return true; }
        if (!args.id) return true;
        const stored = await readMovementBudgetId(db, movementId);
        if (stored == null || stored === -1) return true; // la exclusión explícita siempre vale
        const brow = (await db.select().from(schema.budgets).where(eq(schema.budgets.id, stored)).limit(1))[0];
        const subB = brow ? (await readBudgetExtras(db, args.householdId)).get(stored)?.subcategory ?? null : null;
        const stillValid = !!brow && brow.householdId === args.householdId && brow.categoryId === args.categoryId && brow.month === args.date.slice(0, 7) && (subB == null || subB === (args.subcategory || null));
        if (!stillValid) await writeMovementBudgetId(db, movementId, null);
        return true;
      };
      const { equivalent, fx } = await resolveMovementConversion(db, { householdId: args.householdId, householdCurrency: hhCurrency, movementCurrency: mvCurrency, amount: args.amount, type: args.type, toAccountId: args.toAccountId ?? null, toAmount: args.toAmount ?? null, destCurrency, currencyProvided: args.currency != null, existingId: args.id });
      // IVA (add-movements-iva.sql): solo gastos e ingresos simples,
      // nunca traspasos ni pagos de deuda; los divididos no llevan IVA
      // en v1 (las partes nacen sin IVA) y las reversiones tampoco (se
      // crean sin campos de IVA). La validación va ANTES de guardar,
      // para no dejar el movimiento creado con un IVA imposible.
      // - Solo viene la tasa: tax_amount se calcula del importe ya
      //   convertido a moneda del hogar.
      // - Viene el importe leído del comprobante: manda el ticket; con
      //   conversión se trae a moneda del hogar con la misma proporción
      //   del importe (el ticket es la fuente de verdad, también en otra
      //   moneda). La tasa se guarda solo si el comprobante la decía.
      // - Ambos nulos explícitos al editar: se limpia el IVA. Sin mandar
      //   nada (otros formularios): se conserva lo guardado.
      let taxToStore: MovementTax | null = null;
      if (args.taxRate !== undefined || args.taxAmount !== undefined) {
        if (args.type !== "expense" && args.type !== "income") throw new Error("El IVA solo aplica a gastos e ingresos.");
        if (args.taxRate != null && args.taxRate !== 16 && args.taxRate !== 8 && args.taxRate !== 0) throw new Error("La tasa de IVA debe ser 16%, 8% o 0% (exento).");
        if (args.taxRate == null && args.taxAmount == null) {
          taxToStore = { taxRate: null, taxAmount: null };
        } else if (args.taxAmount != null) {
          const stored = equivalent === args.amount ? round2(args.taxAmount) : round2(args.taxAmount * equivalent / args.amount);
          if (!(stored >= 0 && stored < equivalent)) throw new Error("El IVA debe ser menor que el importe.");
          taxToStore = { taxRate: args.taxRate ?? null, taxAmount: stored };
        } else if (args.taxRate != null) {
          taxToStore = { taxRate: args.taxRate, taxAmount: taxFromRate(equivalent, args.taxRate) };
        }
      }
      const storeTax = async (movementId: number): Promise<boolean> => {
        if (taxToStore == null) return true;
        return await writeMovementTax(db, movementId, taxToStore);
      };
      // Marca deducible (add-movements-deductible.sql, mejora #6): solo
      // gastos simples; los divididos no llevan marca en v1 (las partes
      // nacen sin marca) y las reversiones tampoco. La validación va
      // ANTES de guardar, para no dejar el movimiento creado con una
      // marca imposible.
      // - Sin mandar nada (otros formularios): se conserva lo guardado.
      // - Mandar null explícito al editar: se limpia la marca.
      // - Mandar true/false: se guarda la marca.
      let deductibleToStore: boolean | null | undefined = undefined;
      if (args.isDeductible !== undefined) {
        if (args.type !== "expense") throw new Error("La marca deducible solo aplica a gastos.");
        deductibleToStore = args.isDeductible;
      }
      const storeDeductible = async (movementId: number): Promise<boolean> => {
        if (deductibleToStore === undefined) return true;
        return await writeMovementDeductible(db, movementId, deductibleToStore);
      };
      const vals={householdId:args.householdId,type:args.type,amount:equivalent,concept:args.concept,accountId:args.accountId??null,toAccountId:args.toAccountId??null,categoryId:args.categoryId??null,subcategory:args.subcategory||null,date:args.date,visibility:args.visibility,profileId:args.profileId??null, ...(receiptBlobKey!==undefined?{receiptBlobKey}:{})}; if(args.id){ await db.update(schema.movements).set(vals).where(eq(schema.movements.id,args.id)); const savedAssignment = await storeAssignment(args.id); const savedConversion = fx ? await writeMovementFx(db, args.id, fx) : true; const savedTax = await storeTax(args.id); const savedDeductible = await storeDeductible(args.id); await logActivity(ctx, args.householdId, "Movimiento editado", `${args.concept} · $${args.amount}`); ctx.invalidateQueries(); return {ok:true as const,id:args.id,savedBudgetAssignment:savedAssignment,savedConversion,savedTax,savedDeductible}; } const [r]=await db.insert(schema.movements).values(vals).returning({id:schema.movements.id}); const savedAssignment = r?.id ? await storeAssignment(r.id) : true; const savedConversion = r?.id && fx ? await writeMovementFx(db, r.id, fx) : true; const savedTax = r?.id ? await storeTax(r.id) : true; const savedDeductible = r?.id ? await storeDeductible(r.id) : true; await logActivity(ctx, args.householdId, "Movimiento registrado", `${args.concept} · $${args.amount}`); if(r?.id) await checkMovementAlerts(ctx, { householdId: args.householdId, movementId: r.id, type: args.type, amount: equivalent, categoryId: args.categoryId ?? null, visibility: args.visibility, date: args.date }); ctx.invalidateQueries(); return {ok:true as const,id:r?.id,savedBudgetAssignment:savedAssignment,savedConversion,savedTax,savedDeductible}; },
  }),
  deleteMovement: defineAction({ description: "Deletes a movement.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const rows=await db.select().from(schema.movements).where(eq(schema.movements.id,args.id)); const row=rows[0]; if(row) await requireMovementVisibleRow(ctx, db, row, ctx.householdId); if(row && row.reversalOfId!=null) throw new Error("Una reversión no puede eliminarse por separado; forma parte del registro de auditoría. Si elimina el movimiento original, su reversión se elimina junto con él."); if (row) { const gid = await readMovementSplitGroupId(db, row.id); if (gid) { const partIds = await readSplitGroupPartIds(db, gid, row.householdId); if (partIds.length > 0) { await db.delete(schema.movements).where(inArray(schema.movements.reversalOfId, partIds)); await db.delete(schema.movements).where(inArray(schema.movements.id, partIds)); await logActivity(ctx, row.householdId, "Gasto dividido eliminado", `${row.concept} · ${partIds.length} partes`); ctx.invalidateQueries(); return {ok:true}; } } } await db.delete(schema.movements).where(eq(schema.movements.reversalOfId,args.id)); await db.delete(schema.movements).where(eq(schema.movements.id,args.id)); if(row) await logActivity(ctx, row.householdId, "Movimiento eliminado", `${row.concept} · $${row.amount}`); ctx.invalidateQueries(); return {ok:true}; } }),

  reverseMovement: defineAction({
    description: "Reverses a movement (income, expense, transfer or debt payment) by creating a linked counter-movement of the opposite effect on today's date. The original and its reversal both remain visible, marked, and neither counts toward balances, totals, budgets or charts. A movement can be reversed only once, and a reversal cannot itself be reversed.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), reversalId: z.number().optional(), reversalIds: z.array(z.number()).optional() }),
    async handler(ctx, args): Promise<{ ok: true; id?: number; reversalId?: number; reversalIds?: number[] }> {
      await rateLimit("reverseMovement", 60, 60_000);
      const db = ctx.db;
      const rows = await db.select().from(schema.movements).where(eq(schema.movements.id, args.id));
      const orig = rows[0];
      if (!orig) throw new Error("Movimiento no encontrado.");
      await requireMovementVisibleRow(ctx, db, orig, ctx.householdId);
      if (orig.reversalOfId != null) throw new Error("Este movimiento es la reversión de otro registro y no puede reversarse a su vez.");
      const existing = await db.select().from(schema.movements).where(eq(schema.movements.reversalOfId, args.id));
      if (existing[0]) throw new Error("Este movimiento ya fue reversado; la reversión quedó registrada y no es posible reversarlo dos veces.");
      // Gasto dividido: se reversan TODAS sus partes juntas (cada una
      // con su propia reversión); si una parte ya fue reversada, el grupo
      // no se puede reversar. reversalIds viene en orden de id
      // descendente, el mismo orden en que el cliente lista las partes.
      const splitGid = await readMovementSplitGroupId(db, orig.id);
      if (splitGid) {
        const partIds = await readSplitGroupPartIds(db, splitGid, orig.householdId);
        if (partIds.length === 0) throw new Error("Movimiento no encontrado.");
        const parts = (await db.select().from(schema.movements).where(inArray(schema.movements.id, partIds))).sort((a, b) => b.id - a.id);
        for (const part of parts) if (part.reversalOfId != null) throw new Error("Este movimiento es la reversión de otro registro y no puede reversarse a su vez.");
        const alreadyReversed = await db.select().from(schema.movements).where(inArray(schema.movements.reversalOfId, partIds)).limit(1);
        if (alreadyReversed[0]) throw new Error("Este gasto ya fue reversado; la reversión quedó registrada y no es posible reversarlo dos veces.");
        const nowRev = new Date(); const todayRev = `${nowRev.getFullYear()}-${String(nowRev.getMonth()+1).padStart(2,"0")}-${String(nowRev.getDate()).padStart(2,"0")}`;
        const reversalIds: number[] = [];
        const partFx = await readMovementFx(db, orig.householdId);
        for (const part of parts) {
          const [rr] = await db.insert(schema.movements).values({ householdId: part.householdId, type: "income", amount: part.amount, concept: `Reversión de: ${part.concept}`, accountId: part.accountId ?? null, toAccountId: null, categoryId: part.categoryId ?? null, subcategory: part.subcategory ?? null, date: todayRev, visibility: part.visibility, profileId: part.profileId ?? null, receiptBlobKey: null, reversalOfId: part.id }).returning({ id: schema.movements.id });
          if (rr?.id) { reversalIds.push(rr.id); const pf = partFx.get(part.id); if (pf && pf.originalCurrency != null) await writeMovementFx(db, rr.id, { ...pf, transferToAmount: null }); }
        }
        await logActivity(ctx, orig.householdId, "Gasto dividido reversado", `${orig.concept} · $${orig.amount}`);
        ctx.invalidateQueries();
        return { ok: true as const, id: orig.id, reversalId: reversalIds[0], reversalIds };
      }
      const nowD = new Date(); const todayStr = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
      // Efecto contrario según el tipo: ingreso↔gasto; un pago de deuda se compensa con un ingreso
      // a la misma cuenta; una transferencia se compensa con otra en sentido inverso.
      let revType: "income"|"expense"|"transfer" = "expense";
      let revAccountId = orig.accountId ?? null; let revToAccountId: number|null = null;
      if (orig.type === "income") revType = "expense";
      else if (orig.type === "expense") revType = "income";
      else if (orig.type === "debt_payment") revType = "income";
      else if (orig.type === "transfer") { revType = "transfer"; revAccountId = orig.toAccountId ?? null; revToAccountId = orig.accountId ?? null; }
      const [r] = await db.insert(schema.movements).values({ householdId: orig.householdId, type: revType, amount: orig.amount, concept: `Reversión de: ${orig.concept}`, accountId: revAccountId, toAccountId: revToAccountId, categoryId: orig.categoryId ?? null, subcategory: orig.subcategory ?? null, date: todayStr, visibility: orig.visibility, profileId: orig.profileId ?? null, receiptBlobKey: null, reversalOfId: orig.id }).returning({ id: schema.movements.id });
      // La reversión espeja la conversión del original: el mismo importe
      // original y la misma tasa (la reversión anula el movimiento en su
      // moneda de origen). Un traspaso invierte los lados: la reversión
      // sale de la cuenta destino original con lo que esa cuenta recibió
      // (transfer_to_amount) en su moneda, y lo que vuelve a la cuenta
      // origen es el importe original. Su equivalente es el importe
      // original exacto (para anularlo), así que la tasa es la implícita
      // (equivalente / importe recibido), con la fecha de la tasa original.
      if (r?.id) {
        const ofx = (await readMovementFx(db, orig.householdId)).get(orig.id);
        if (ofx && ofx.originalCurrency != null) {
          if (orig.type === "transfer") {
            const hhCur = await householdCurrencyOf(db, orig.householdId);
            const accFxR = await readAccountFx(db, orig.householdId);
            const destCur = orig.toAccountId != null ? (accFxR.get(orig.toAccountId)?.currency ?? hhCur) : hhCur;
            const revOriginal = ofx.transferToAmount ?? ofx.originalAmount;
            const impliedRate = revOriginal != null && revOriginal > 0 ? Math.round((orig.amount / revOriginal) * 1e6) / 1e6 : 1;
            await writeMovementFx(db, r.id, { originalAmount: revOriginal, originalCurrency: destCur, exchangeRate: destCur === hhCur ? 1 : impliedRate, exchangeRateDate: ofx.exchangeRateDate, transferToAmount: ofx.originalAmount });
          } else {
            await writeMovementFx(db, r.id, { ...ofx, transferToAmount: null });
          }
        }
      }
      await logActivity(ctx, orig.householdId, "Movimiento reversado", `${orig.concept} · $${orig.amount}`);
      ctx.invalidateQueries();
      return { ok: true, id: orig.id, reversalId: r?.id };
    },
  }),

  saveBudget: defineAction({
    description: "Creates or updates a monthly budget. Optional subcategory (null = whole category) and includePriorExpenses (false = starts fresh: only expenses captured from its creation count, or from the chosen startDate). Returns saved:false when those new fields were requested but the SQL file hasn't been run yet, and savedStartDate:false when a chosen start date couldn't be stored yet.",
    request: z.object({ id: z.number().optional(), householdId: z.number(), categoryId: z.number(), month: z.string().regex(/^\d{4}-\d{2}$/), amount: z.number().min(0), visibility: vis, subcategory: z.string().max(60).optional(), includePriorExpenses: z.boolean().optional(), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), saved: z.boolean(), savedStartDate: z.boolean() }),
    async handler(ctx,args): Promise<{ ok: true; id?: number; saved: boolean; savedStartDate: boolean }>{ const db=ctx.db; const sub = args.subcategory?.trim() ? args.subcategory.trim() : null; const includePrior = args.includePriorExpenses ?? true; const wantsNew = sub != null || !includePrior;
      // M28: la categoría debe existir, pertenecer al hogar y estar activa.
      // Los presupuestos de una archivada se conservan como historia, pero
      // no se crean (ni se mueven) presupuestos nuevos sobre ella.
      const bcat = (await db.select().from(schema.categories).where(eq(schema.categories.id, args.categoryId)).limit(1))[0];
      if (!bcat || bcat.householdId !== args.householdId) throw new Error("La categoría indicada no pertenece a este hogar.");
      if (bcat.isActive === 0) throw new Error("La categoría de este presupuesto se archivó. Elija otra categoría.");
      // Fecha de inicio elegida (supabase/add-budget-start-date.sql): solo
      // vale cuando «como nuevo» y es distinta de hoy (UTC): hoy es el
      // defecto y equivale a la fecha de creación (corte = created_at).
      // Con «sí, incluirlos» la fecha no aplica y se ignora.
      const todayUtc = new Date().toISOString().slice(0, 10);
      const customStart = !includePrior && args.startDate && args.startDate !== todayUtc ? args.startDate : null;
      // Guarda los campos nuevos (SQL directo, tolerante): solo se intenta
      // cuando el usuario pidió algo nuevo; si las columnas no existen,
      // devuelve false y el cliente avisa (nunca en silencio). La fecha
      // de inicio tiene su propio aviso (savedStartDate), separado del
      // de subcategoría y previos: los dos SQL pueden correrse en días
      // distintos. Al volver a «sí, incluirlos», la fecha previa se
      // limpia (si la columna existe) para no dejar un dato viejo.
      const storeExtra = async (id:number, isNew:boolean)=>{ let saved = true; let savedStart = true; if(wantsNew) saved = await writeBudgetExtra(db,id,sub,includePrior); if(customStart != null) savedStart = await writeBudgetStartDate(db,id,customStart); else if(includePrior && !isNew){ await writeBudgetStartDate(db,id,null); } return { saved, savedStart }; };
      if(args.id){ await requireRowHousehold(db, schema.budgets, args.id, args.householdId, "El presupuesto indicado"); await db.update(schema.budgets).set({categoryId:args.categoryId,month:args.month,amount:args.amount,visibility:args.visibility}).where(eq(schema.budgets.id,args.id)); const r = await storeExtra(args.id,false); await resolveBudgetSuggestion(ctx,args.householdId,args.categoryId,args.month); ctx.invalidateQueries(); return {ok:true as const,id:args.id,saved:r.saved,savedStartDate:r.savedStart}; }
      // Un solo presupuesto por categoría y mes — o por subcategoría y mes
      // cuando lleva subcategoría: si ya existe, se actualiza su monto en
      // lugar de crear una segunda tarjeta con el mismo gasto. La búsqueda
      // usa SQL directo (la columna subcategory aún no está en el esquema
      // de Drizzle); si el SQL no se corrió, se vuelve a la búsqueda vieja
      // (categoría+mes) y lo nuevo se avisa con saved:false.
      let existingId: number | null = null; let extrasReadable = false;
      try { const res = (await db.execute(sql`SELECT id, subcategory FROM budgets WHERE household_id = ${args.householdId} AND category_id = ${args.categoryId} AND month = ${args.month}`)) as unknown as { rows?: { id: number; subcategory: string | null }[] } | { id: number; subcategory: string | null }[]; const rows = Array.isArray(res) ? res : (res.rows ?? []); extrasReadable = true; existingId = rows.find((r) => (r.subcategory ?? null) === sub)?.id ?? null; } catch { /* columnas aún no creadas */ }
      if(extrasReadable){ if(existingId){ await db.update(schema.budgets).set({amount:args.amount,visibility:args.visibility}).where(eq(schema.budgets.id,existingId)); const r = await storeExtra(existingId,false); await resolveBudgetSuggestion(ctx,args.householdId,args.categoryId,args.month); ctx.invalidateQueries(); return {ok:true as const,id:existingId,saved:r.saved,savedStartDate:r.savedStart}; } const [r]=await db.insert(schema.budgets).values({householdId:args.householdId,categoryId:args.categoryId,month:args.month,amount:args.amount,visibility:args.visibility}).returning({id:schema.budgets.id}); const r2 = r?.id ? await storeExtra(r.id,true) : { saved: false, savedStart: false }; await resolveBudgetSuggestion(ctx,args.householdId,args.categoryId,args.month); ctx.invalidateQueries(); return {ok:true as const,id:r?.id,saved:r2.saved,savedStartDate:r2.savedStart}; }
      const existing = await db.select().from(schema.budgets).where(and(eq(schema.budgets.householdId,args.householdId),eq(schema.budgets.categoryId,args.categoryId),eq(schema.budgets.month,args.month))).limit(1); if(existing[0]){ await db.update(schema.budgets).set({amount:args.amount,visibility:args.visibility}).where(eq(schema.budgets.id,existing[0].id)); await resolveBudgetSuggestion(ctx,args.householdId,args.categoryId,args.month); ctx.invalidateQueries(); return {ok:true as const,id:existing[0].id,saved:!wantsNew,savedStartDate:customStart==null}; } const [r]=await db.insert(schema.budgets).values({householdId:args.householdId,categoryId:args.categoryId,month:args.month,amount:args.amount,visibility:args.visibility}).returning({id:schema.budgets.id}); await resolveBudgetSuggestion(ctx,args.householdId,args.categoryId,args.month); ctx.invalidateQueries(); return {ok:true as const,id:r?.id,saved:!wantsNew,savedStartDate:customStart==null}; },
  }),
  deleteBudget: defineAction({ description: "Deletes a budget.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; await db.delete(schema.budgets).where(eq(schema.budgets.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),
  // Posponer el aviso de sugerencia de presupuesto («No por ahora»):
  // guarda «Avísame de nuevo cuando el total del mes llegue a $X» para
  // esa categoría+mes y resuelve el aviso. La escritura es tolerante si
  // la tabla aún no existe (falta correr
  // supabase/add-budget-suggestion-snooze.sql): devuelve saved:false y
  // el cliente lo dice, en vez de romper — igual que setFundImportance.
  // El despachador resuelve el hogar desde householdId (rama genérica).
  snoozeBudgetSuggestion: defineAction({
    description: "Snoozes a budget-suggestion notice for a category and month: ask again only when the month total reaches nextThreshold. Resolves the notice. Returns saved:false if the SQL file hasn't been run yet.",
    request: z.object({ householdId: z.number(), categoryId: z.number(), month: z.string().regex(/^\d{4}-\d{2}$/), nextThreshold: z.number().positive() }),
    response: z.object({ ok: z.literal(true), saved: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; saved: boolean }> {
      const cat = (await ctx.db.select().from(schema.categories).where(and(eq(schema.categories.id, args.categoryId), eq(schema.categories.householdId, args.householdId))).limit(1))[0];
      if (!cat) throw new Error("Categoría no encontrada.");
      const saved = await saveBudgetSnooze(ctx.db, args.householdId, args.categoryId, args.month, args.nextThreshold);
      if (!saved) return { ok: true as const, saved: false };
      await resolveBudgetSuggestion(ctx, args.householdId, args.categoryId, args.month);
      ctx.invalidateQueries();
      return { ok: true as const, saved: true };
    },
  }),
  // Posposiciones vigentes del mes, para la lista de ejercicio de
  // Presupuestos («Categorías sin presupuesto este mes»): sin la tabla, la
  // lista sale vacía y nada se rompe.
  listBudgetSnoozes: defineAction({
    description: "Lists the household's budget-suggestion snoozes for a month (categoryId to next threshold). Empty if the SQL file hasn't been run yet.",
    request: z.object({ householdId: z.number(), month: z.string().regex(/^\d{4}-\d{2}$/) }),
    response: z.object({ snoozes: z.array(z.object({ categoryId: z.number(), nextThreshold: z.number() })) }),
    async handler(ctx, args) {
      const map = await listBudgetSnoozeMap(ctx.db, args.householdId, args.month);
      return { snoozes: [...map.entries()].map(([categoryId, nextThreshold]) => ({ categoryId, nextThreshold })) };
    },
  }),

  // Aceptación de los documentos legales (puerta al iniciar, 2026-11-23):
  // ¿el usuario aceptó las versiones VIGENTES del aviso de privacidad, los
  // términos y condiciones, la política de reembolsos y el apartado
  // «Versión de prueba»? Sin aceptación vigente no se entra al tablero.
  // Sin la tabla (falta correr supabase/add-legal-acceptances.sql), la
  // lectura dice no aceptado y la escritura devuelve saved:false (el
  // cliente lo avisa), en vez de romper. No exigen hogar: el despachador
  // las deja pasar solo con estar autenticado.
  getLegalAcceptance: defineAction({
    description: "Whether the signed-in user accepted the current versions of the legal documents (privacy notice, terms, refunds policy) and the trial notice. False if the SQL file hasn't been run yet.",
    request: z.object({}),
    response: z.object({ accepted: z.boolean(), acceptedAt: z.string().nullable(), versions: z.object({ privacy: z.string(), terms: z.string(), refunds: z.string(), notice: z.string() }), tableMissing: z.boolean() }),
    async handler(ctx) {
      const { row, tableMissing } = await getLegalAcceptanceRow(ctx.db, ctx.user.id);
      const accepted = !!row && row.privacyVersion === LEGAL_DOC_VERSIONS.privacy && row.termsVersion === LEGAL_DOC_VERSIONS.terms && row.refundsVersion === LEGAL_DOC_VERSIONS.refunds && row.noticeVersion === LEGAL_DOC_VERSIONS.notice;
      return { accepted, acceptedAt: row?.acceptedAt ?? null, versions: { ...LEGAL_DOC_VERSIONS }, tableMissing };
    },
  }),
  acceptLegalDocuments: defineAction({
    description: "Records the signed-in user's acceptance of the current legal document versions. Returns saved:false if the SQL file hasn't been run yet.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true), saved: z.boolean() }),
    async handler(ctx) {
      const saved = await saveLegalAcceptance(ctx.db, ctx.user.id);
      return { ok: true as const, saved };
    },
  }),

  // Acceso con llave de acceso (passkey / WebAuthn, 2026-12-03): Face ID
  // o huella en vez de contraseña. La llave privada vive en el teléfono;
  // el servidor guarda solo la llave pública, el id de la credencial y el
  // contador. Sin hogar: el despachador las deja pasar solo con estar
  // autenticado, como las legales. Sin el SQL
  // (supabase/add-passkey-credentials.sql), las lecturas devuelven
  // tableMissing y los registros saved:false, en vez de romper.
  passkeyRegistrationOptions: defineAction({
    description: "Registration options for a new passkey (Face ID / fingerprint). Returns tableMissing:true if supabase/add-passkey-credentials.sql hasn't been run yet.",
    request: z.object({}),
    response: z.object({ options: z.unknown(), tableMissing: z.boolean() }),
    async handler(ctx) {
      const { options, tableMissing } = await buildRegistrationOptions(ctx.db, ctx.user);
      return { options, tableMissing };
    },
  }),
  passkeyRegistrationVerify: defineAction({
    description: "Verifies a passkey registration response and stores the public key. Requires the current password once. Returns saved:false if the SQL file hasn't been run yet.",
    request: z.object({ response: registrationResponseSchema, deviceName: z.string().min(1).max(60), password: z.string().min(1) }),
    response: z.object({ ok: z.literal(true), saved: z.boolean(), deviceName: z.string() }),
    async handler(ctx, args) {
      await rateLimitDb(`passkey-register:${ctx.user.id}`, 10, 60_000);
      await checkCurrentPassword(ctx.db, ctx.user.email, args.password);
      let result;
      try {
        result = await verifyRegistration(ctx.db, ctx.user, args.response as unknown as RegistrationResponseJSON, args.deviceName);
      } catch (err) {
        if (isMissingTableError(err)) return { ok: true as const, saved: false, deviceName: args.deviceName.trim() };
        throw err;
      }
      return { ok: true as const, saved: true, deviceName: result.deviceName };
    },
  }),
  listPasskeys: defineAction({
    description: "Lists the signed-in user's registered passkeys (device name + registration date). Empty with tableMissing:true if the SQL file hasn't been run yet.",
    request: z.object({}),
    response: z.object({ passkeys: z.array(z.object({ id: z.number(), deviceName: z.string(), createdAt: z.string() })), tableMissing: z.boolean() }),
    async handler(ctx) {
      let rows;
      try {
        rows = await listUserCredentials(ctx.db, ctx.user.id);
      } catch (err) {
        if (isMissingTableError(err)) return { passkeys: [], tableMissing: true };
        throw err;
      }
      return { passkeys: rows.map((r) => ({ id: r.id, deviceName: r.deviceName, createdAt: new Date(r.createdAt).toISOString() })), tableMissing: false };
    },
  }),
  revokePasskey: defineAction({
    description: "Deletes one of the signed-in user's registered passkeys.",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      let deleted;
      try {
        deleted = await deleteCredential(ctx.db, ctx.user.id, args.id);
      } catch (err) {
        if (isMissingTableError(err)) throw new Error("Falta correr supabase/add-passkey-credentials.sql en casa. La app sigue funcionando igual.");
        throw err;
      }
      if (!deleted) throw new Error("No se encontró esa llave de acceso.");
      return { ok: true as const };
    },
  }),

  // Crea o actualiza un fondo. La fecha límite y la importancia se
  // escriben TOLERANTES (patrón setGoalImportance): si las columnas aún
  // no existen (falta correr supabase/add-funds-target-date.sql o
  // add-funds-importance.sql), el fondo se crea/actualiza igual y la
  // respuesta dice qué quedó guardado (savedDate/savedImportance), en
  // vez de romper. La fecha vacía ("") la borra; sin fecha no se toca.
  // Arreglo #99 H1 (decisión documentada): la importancia se escribe
  // SIEMPRE que viene (incluido 3, el defecto) y savedImportance:true
  // solo si la escritura tuvo éxito; si no viene, no hay nada que
  // escribir y es true. Antes el 3 se daba por guardado sin escribirlo
  // y un fondo con importancia 5 se quedaba en 5 mintiendo la
  // respuesta. Si la columna no existe, la escritura falla, la
  // respuesta dice false y el cliente avisa del SQL pendiente.
  saveFund: defineAction({
    description: "Creates or updates a fund (virtual envelope).",
    request: z.object({ id: z.number().optional(), householdId: z.number(), name: z.string(), targetAmount: z.number().nullable().optional(), targetDate: z.string().optional(), visibility: vis, importance: z.number().int().min(1).max(5).optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), savedDate: z.boolean(), savedImportance: z.boolean() }),
    async handler(ctx,args): Promise<{ ok: true; id?: number; savedDate: boolean; savedImportance: boolean }>{
      const db=ctx.db;
      // Arreglo #94: la meta debe ser mayor a 0 (0 y negativa se
      // rechazan con el aviso exacto, no con el mensaje genérico) y la
      // fecha límite debe ser real y no anterior a un mes atrás. Arreglo
      // #99 H5: el nombre vacío (o solo espacios) se rechaza con su
      // mensaje formal por campo. La validación vive aquí, en el
      // handler, porque un rechazo de zod llega al cliente como mensaje
      // genérico; el error formal sí viaja con su texto. Por eso el
      // esquema no lleva .positive() ni .min(1) en el nombre.
      if (!args.name.trim()) throw new Error("Escriba un nombre para el fondo.");
      if (args.targetAmount != null && !(args.targetAmount > 0)) throw new Error("Coloque un importe mayor a 0 para poder guardar.");
      validateFundTargetDate(args.targetDate);
      const storeDate = async (fundId:number): Promise<boolean> => {
        if (args.targetDate === undefined) return true;
        if (args.targetDate === "") { try { await db.execute(sql`UPDATE funds SET target_date = NULL WHERE id = ${fundId}`); } catch { /* columna aún no creada: nada que limpiar */ } return true; }
        try { await db.execute(sql`UPDATE funds SET target_date = ${args.targetDate} WHERE id = ${fundId}`); return true; }
        catch { return false; }
      };
      const storeImportance = async (fundId:number): Promise<boolean> => {
        if (args.importance == null) return true;
        try { await db.execute(sql`UPDATE funds SET importance = ${args.importance} WHERE id = ${fundId}`); return true; }
        catch { return false; }
      };
      if (args.id) {
        const rows = await db.select({ id: schema.funds.id, householdId: schema.funds.householdId }).from(schema.funds).where(eq(schema.funds.id, args.id));
        if (!rows[0]) throw new Error("Fondo no encontrado.");
        if (rows[0].householdId !== args.householdId) throw new Error("Fondo no encontrado.");
        const setVals: { name: string; targetAmount?: number | null; visibility: typeof args.visibility } = { name: args.name, visibility: args.visibility };
        if (args.targetAmount !== undefined) setVals.targetAmount = args.targetAmount;
        await db.update(schema.funds).set(setVals).where(eq(schema.funds.id, args.id));
        const savedDate = await storeDate(args.id);
        const savedImportance = await storeImportance(args.id);
        ctx.invalidateQueries();
        return { ok: true, id: args.id, savedDate, savedImportance };
      }
      const [r]=await db.insert(schema.funds).values({householdId:args.householdId,name:args.name,targetAmount:args.targetAmount??null,visibility:args.visibility}).returning({id:schema.funds.id});
      const savedDate = r?.id ? await storeDate(r.id) : true;
      const savedImportance = r?.id ? await storeImportance(r.id) : true;
      ctx.invalidateQueries();
      return { ok:true, id:r?.id, savedDate, savedImportance };
    },
  }),
  // Importancia 1–5 de un fondo: la escritura es tolerante si la
  // columna aún no existe (el SQL está pendiente de correr): devuelve
  // saved:false y el cliente lo dice, en vez de romper. Con la columna,
  // guarda y devuelve saved:true. Igual que setGoalImportance.
  setFundImportance: defineAction({
    description: "Sets a fund's importance from 1 to 5; 5 pins it at the top of Inicio.",
    request: z.object({ id: z.number(), importance: z.number().int().min(1).max(5) }),
    response: z.object({ ok: z.literal(true), saved: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; saved: boolean }> {
      const db = ctx.db;
      const rows = await db.select({ id: schema.funds.id, householdId: schema.funds.householdId }).from(schema.funds).where(eq(schema.funds.id, args.id));
      if (!rows[0]) throw new Error("Fondo no encontrado.");
      if (ctx.householdId != null && rows[0].householdId !== ctx.householdId) throw new Error("Fondo no encontrado.");
      try {
        await db.execute(sql`UPDATE funds SET importance = ${args.importance} WHERE id = ${args.id}`);
      } catch { return { ok: true, saved: false }; }
      ctx.invalidateQueries();
      return { ok: true, saved: true };
    },
  }),
  deleteFund: defineAction({ description: "Deletes a fund.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; await db.delete(schema.fundMovements).where(eq(schema.fundMovements.fundId,args.id)); await db.delete(schema.funds).where(eq(schema.funds.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),
  addFundMovement: defineAction({
    description: "Adds a contribution or withdrawal to a fund. Not an income/expense. Todo movimiento de fondo del usuario exige cuenta: la aportación descuenta de ella y el retiro vuelve a ella.",
    request: z.object({ householdId: z.number(), fundId: z.number(), type: z.enum(["contribution","withdrawal"]), amount: z.number().positive(), date: z.string(), note: z.string().optional(), accountId: z.number() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), warning: z.string().optional() }),
    async handler(ctx,args): Promise<{ ok: true; id?: number; warning?: string }>{ const db=ctx.db;
    // El esquema zod ya exige accountId, pero el handler directo (sin
    // despachador) no pasa por zod: el rechazo vive también aquí.
    if (args.accountId == null) throw new Error(args.type === "withdrawal" ? "Elija la cuenta a la que vuelve el dinero." : "Elija la cuenta de donde se descuenta.");
    const funds = await db.select({ id: schema.funds.id, householdId: schema.funds.householdId, targetAmount: schema.funds.targetAmount }).from(schema.funds).where(eq(schema.funds.id, args.fundId));
    const fund = funds[0];
    if (!fund || fund.householdId !== args.householdId) throw new Error("Fondo no encontrado.");
    const ar = await db.select().from(schema.accounts).where(eq(schema.accounts.id, args.accountId));
    if (!ar[0] || ar[0].householdId !== args.householdId) throw new Error("La cuenta indicada no pertenece a este hogar.");
    // Conversión (alcance B): un APORTE se escribe en la moneda de la
    // cuenta y el fondo guarda el equivalente en moneda del hogar. Un
    // RETIRO sale del fondo (moneda del hogar) y vuelve a la cuenta en
    // su moneda: el importe guardado es el escrito y el original es su
    // equivalente en la moneda de la cuenta (importe / tasa).
    const hhCur = await householdCurrencyOf(db, args.householdId);
    const accCur = await accountCurrencyOf(db, args.householdId, args.accountId, hhCur);
    let fundAmount = args.amount;
    let originalAmount: number | null = null;
    if (accCur !== hhCur) {
      const rr = await getRate(db, accCur, hhCur);
      if (args.type === "contribution") { fundAmount = toHousehold(args.amount, rr.rate); originalAmount = args.amount; }
      else { fundAmount = args.amount; originalAmount = round2(args.amount / rr.rate); }
    }
    // Arreglo #100: saldos antes del insert. El saldo del fondo es Σ
    // aportes − Σ retiros (moneda del hogar); el saldo de la cuenta es
    // el mismo que muestra el tablero (inicial + movimientos − aportes
    // + retiros, sin reversos). Retiro mayor que el saldo del fondo y
    // aporte mayor que el saldo de la cuenta se bloquean con 400.
    const fmRows = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.fundId, args.fundId));
    const fundBalance = round2(fmRows.reduce((s, x) => s + (x.type === "contribution" ? x.amount : -x.amount), 0));
    if (args.type === "withdrawal" && round2(fundAmount) > fundBalance) throw new Error("No puede retirar más del saldo del fondo.");
    let warning: string | undefined;
    if (args.type === "contribution") {
      // I14: el rechazo dice cuánto hay disponible y cuánto se quiso
      // apartar (antes era genérico, sin montos).
      await assertContributionFitsAccount(db, args.householdId, args.accountId, fundAmount);
      // Aviso, no candado: el aporte que supera lo que falta para la
      // meta se guarda, pero el servidor devuelve el aviso.
      if (fund.targetAmount != null) {
        const remaining = round2(fund.targetAmount - fundBalance);
        if (round2(fundAmount) > remaining) warning = `Este aporte supera la meta del fondo por $${round2(fundAmount - remaining).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. Se guardará de todas formas.`;
      }
    }
    const [r]=await db.insert(schema.fundMovements).values({householdId:args.householdId,fundId:args.fundId,type:args.type,amount:fundAmount,date:args.date,note:args.note||null,accountId:args.accountId} as never).returning({id:schema.fundMovements.id});
    if (r?.id && originalAmount != null) await writeFundMovementFx(db, r.id, originalAmount);
    // Si el fondo es de un plan de ahorro, el avance de la meta es el saldo del fondo.
    await syncGoalSavedFromFund(ctx, args.householdId, args.fundId);
    await checkGoalPlanAlerts(ctx, args.householdId);
    ctx.invalidateQueries(); return { ok: true, id: r?.id, warning }; },
  }),

  saveGoal: defineAction({
    description: "Creates or updates a savings goal.",
    request: z.object({ id: z.number().optional(), householdId: z.number(), name: z.string().min(1), targetAmount: z.number().positive(), savedAmount: z.number().min(0).default(0), targetDate: z.string().optional(), visibility: vis, importance: z.number().int().min(1).max(5).optional() }),
    response: okRes,
    async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const vals={householdId:args.householdId,name:args.name,targetAmount:args.targetAmount,savedAmount:args.savedAmount,targetDate:args.targetDate||null,visibility:args.visibility}; const storeImportance = async (goalId:number)=>{ if(args.importance==null) return; try{ await db.execute(sql`UPDATE goals SET importance = ${args.importance} WHERE id = ${goalId}`); }catch{ /* columna aún no creada */ } }; if(args.id){ await requireRowHousehold(db, schema.goals, args.id, args.householdId, "La meta indicada"); await db.update(schema.goals).set(vals).where(eq(schema.goals.id,args.id)); await storeImportance(args.id); ctx.invalidateQueries(); return {ok:true,id:args.id}; } const [r]=await db.insert(schema.goals).values(vals).returning({id:schema.goals.id}); if(r?.id) await storeImportance(r.id); ctx.invalidateQueries(); return {ok:true,id:r?.id}; },
  }),
  // Importancia 1–5 de una meta (G): la escritura es tolerante si la
  // columna aún no existe (el SQL está pendiente de correr): devuelve
  // saved:false y el cliente lo dice, en vez de romper. Con la columna,
  // guarda y devuelve saved:true.
  setGoalImportance: defineAction({
    description: "Sets a goal's importance from 1 to 5; 5 pins it at the top of Inicio.",
    request: z.object({ id: z.number(), importance: z.number().int().min(1).max(5) }),
    response: z.object({ ok: z.literal(true), saved: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; saved: boolean }> {
      const db = ctx.db;
      const rows = await db.select().from(schema.goals).where(eq(schema.goals.id, args.id));
      if (!rows[0]) throw new Error("Meta no encontrada.");
      if (ctx.householdId != null && rows[0].householdId !== ctx.householdId) throw new Error("Meta no encontrada.");
      try {
        await db.execute(sql`UPDATE goals SET importance = ${args.importance} WHERE id = ${args.id}`);
      } catch { return { ok: true, saved: false }; }
      ctx.invalidateQueries();
      return { ok: true, saved: true };
    },
  }),
  // Toda meta nace con su plan: una sola acción crea meta + fondo + plan.
  // Si el plan falla, la meta no queda creada (se borra lo que se alcanzó
  // a crear en esta llamada). El cliente nunca encadena saveGoal y luego
  // acceptGoalPlan: ese encadenamiento podía dejar una meta sin plan si se
  // cortaba la red. El saldo inicial, cuando lo hay, lleva la cuenta
  // elegida y no cuenta como apartado del mes (ver contributedThisMonth).
  saveGoalWithPlan: defineAction({
    description: "Creates a goal together with its savings plan, fund and initial balance, in a single action.",
    request: z.object({ householdId: z.number(), name: z.string().min(1), targetAmount: z.number().positive(), savedAmount: z.number().min(0).default(0), targetDate: z.string().optional(), visibility: vis, monthlyAmount: z.number().positive().optional(), months: z.number().int().min(1).max(120), dueDay: z.number().int().min(1).max(28).default(1), initialAccountId: z.number().nullable().optional(), importance: z.number().int().min(1).max(5).optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), fundId: z.number().optional() }),
    async handler(ctx, args): Promise<{ ok: true; id?: number; fundId?: number }> {
      const db = ctx.db;
      const saved = args.savedAmount ?? 0;
      if (saved > 0 && args.initialAccountId == null) throw new Error("Elija la cuenta de donde es ese dinero.");
      // I14: el saldo inicial también se descuenta de la cuenta, así
      // que tampoco puede pasar de su disponible. La revisión va en
      // cada sitio que inserta el saldo inicial (no aquí arriba) para
      // no romper el reintento idempotente H1: si la meta ya se creó,
      // el disponible ya trae el descuento y volver a revisar
      // rechazaría un reintento legítimo.
      if (args.initialAccountId != null) {
        const ar = await db.select().from(schema.accounts).where(eq(schema.accounts.id, args.initialAccountId));
        if (!ar[0] || ar[0].householdId !== args.householdId) throw new Error("La cuenta indicada no pertenece a este hogar.");
      }
      const remaining = Math.max(0, Math.round((args.targetAmount - saved) * 100) / 100);
      if (remaining <= 0) throw new Error("La meta ya está cubierta con lo ya ahorrado.");
      const monthlyAmount = args.monthlyAmount ?? Math.ceil(remaining / args.months);
      try { await db.select().from(schema.goalPlans).limit(1); }
      catch { throw new Error("Para guardar el plan, primero ejecute supabase/goal-plans.sql en el SQL Editor de Supabase."); }
      const now = new Date();
      const curYm = ymOf(now);
      const today = `${curYm}-${String(now.getDate()).padStart(2, "0")}`;

      // H1 (#113): el reintento no crea un segundo juego. Si en este
      // hogar ya existe una meta con los mismos datos (nombre, monto,
      // ya ahorrado, fecha y visibilidad) y su plan aceptado con el
      // mismo aporte, plazo y día, con su fondo «Meta: …», la respuesta
      // del primer intento se perdió tras guardar: se devuelve esa
      // meta en vez de crear otra.
      const sameGoals = (await db.select().from(schema.goals).where(eq(schema.goals.householdId, args.householdId))).filter(
        (g) => g.name === args.name && g.targetAmount === args.targetAmount && g.savedAmount === saved && (g.targetDate ?? null) === (args.targetDate || null) && g.visibility === args.visibility,
      );
      for (const g of sameGoals) {
        let gPlans: (typeof schema.goalPlans.$inferSelect)[] = [];
        try { gPlans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.goalId, g.id)); } catch { /* sin tabla: no hay plan que reusar */ }
        const accepted = gPlans.filter((pl) => pl.status === "aceptado");
        const gPlan = accepted.find((pl) => pl.monthlyAmount === monthlyAmount && pl.months === args.months && pl.dueDay === args.dueDay);
        if (gPlan) {
          // El plan con estos términos ya existe: si su fondo está, se
          // devuelve tal cual; si el fondo se borró, se restaura el
          // fondo «Meta: …» y se vuelve a ligar al plan (una sola meta,
          // un solo plan).
          let fundOk: number | undefined;
          if (gPlan.fundId) {
            const gFunds = await db.select().from(schema.funds).where(eq(schema.funds.id, gPlan.fundId));
            const gFund = gFunds[0];
            if (gFund && gFund.name === `Meta: ${args.name}` && gFund.targetAmount === args.targetAmount) fundOk = gFund.id;
          }
          if (!fundOk) {
            let createdRestoreFundId: number | undefined;
            try {
              const hhFunds = await db.select().from(schema.funds).where(eq(schema.funds.householdId, args.householdId));
              const reuseFund = hhFunds.find((f) => f.name === `Meta: ${args.name}` && f.targetAmount === args.targetAmount);
              if (reuseFund) fundOk = reuseFund.id;
              else {
                const [fund] = await db.insert(schema.funds).values({ householdId: args.householdId, name: `Meta: ${args.name}`, targetAmount: args.targetAmount, visibility: args.visibility }).returning({ id: schema.funds.id });
                if (!fund) throw new Error("No se pudo crear el fondo de la meta.");
                createdRestoreFundId = fund.id;
                fundOk = fund.id;
              }
              await db.update(schema.goalPlans).set({ fundId: fundOk }).where(eq(schema.goalPlans.id, gPlan.id));
              if (saved > 0) {
                const prior = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.fundId, fundOk));
                const hasInitial = prior.some((m) => m.type === "contribution" && m.amount === saved && m.note === "Saldo inicial de la meta");
                if (!hasInitial) {
                  let initialOriginal: number | null = null;
                  if (args.initialAccountId != null) { await assertContributionFitsAccount(db, args.householdId, args.initialAccountId, saved); initialOriginal = await convertHouseholdAmountToAccount(db, args.householdId, args.initialAccountId, saved); }
                  const [fmInit] = await db.insert(schema.fundMovements).values({ householdId: args.householdId, fundId: fundOk, type: "contribution", amount: saved, date: today, note: "Saldo inicial de la meta", accountId: args.initialAccountId ?? null } as never).returning({ id: schema.fundMovements.id });
                  if (fmInit?.id && initialOriginal != null) await writeFundMovementFx(db, fmInit.id, initialOriginal);
                }
              }
            } catch (e) {
              try { if (createdRestoreFundId) await db.delete(schema.funds).where(eq(schema.funds.id, createdRestoreFundId)); } catch { /* limpieza */ }
              throw e;
            }
          }
          ctx.invalidateQueries();
          return { ok: true, id: g.id, fundId: fundOk };
        }
        // La meta tiene un plan aceptado con OTROS términos: no es el
        // reintento de este plan, es otro plan distinto. Se sigue
        // buscando; si ninguna coincide, se crea una meta nueva abajo.
        if (accepted.length > 0) continue;
        // La meta ya existe pero sin plan aceptado (p. ej. creada con
        // «Crear meta» y luego armada desde el asistente): se completa
        // en vez de duplicarla — fondo «Meta: …» (se reusa si ya
        // existe con el mismo monto), saldo inicial solo si aún no
        // está en el fondo, y plan.
        let reuseFundId: number | undefined;
        let createdFundId: number | undefined;
        let createdPlanId: number | undefined;
        try {
          const hhFunds = await db.select().from(schema.funds).where(eq(schema.funds.householdId, args.householdId));
          const reuseFund = hhFunds.find((f) => f.name === `Meta: ${args.name}` && f.targetAmount === args.targetAmount);
          if (reuseFund) reuseFundId = reuseFund.id;
          else {
            const [fund] = await db.insert(schema.funds).values({ householdId: args.householdId, name: `Meta: ${args.name}`, targetAmount: args.targetAmount, visibility: args.visibility }).returning({ id: schema.funds.id });
            if (!fund) throw new Error("No se pudo crear el fondo de la meta.");
            createdFundId = fund.id;
            reuseFundId = fund.id;
          }
          if (saved > 0) {
            const prior = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.fundId, reuseFundId));
            const hasInitial = prior.some((m) => m.type === "contribution" && m.amount === saved && m.note === "Saldo inicial de la meta");
            if (!hasInitial) {
              let initialOriginal: number | null = null;
              if (args.initialAccountId != null) { await assertContributionFitsAccount(db, args.householdId, args.initialAccountId, saved); initialOriginal = await convertHouseholdAmountToAccount(db, args.householdId, args.initialAccountId, saved); }
              const [fmInit] = await db.insert(schema.fundMovements).values({ householdId: args.householdId, fundId: reuseFundId, type: "contribution", amount: saved, date: today, note: "Saldo inicial de la meta", accountId: args.initialAccountId ?? null } as never).returning({ id: schema.fundMovements.id });
              if (fmInit?.id && initialOriginal != null) await writeFundMovementFx(db, fmInit.id, initialOriginal);
            }
          }
          const [plan] = await db.insert(schema.goalPlans).values({ householdId: args.householdId, goalId: g.id, monthlyAmount, months: args.months, startMonth: curYm, dueDay: args.dueDay, fundId: reuseFundId, status: "aceptado" }).returning({ id: schema.goalPlans.id });
          if (!plan) throw new Error("No se pudo guardar el plan.");
          createdPlanId = plan.id;
        } catch (e) {
          try { if (createdPlanId) await db.delete(schema.goalPlans).where(eq(schema.goalPlans.id, createdPlanId)); } catch { /* limpieza */ }
          try { if (createdFundId) await db.delete(schema.fundMovements).where(eq(schema.fundMovements.fundId, createdFundId)); } catch { /* limpieza */ }
          try { if (createdFundId) await db.delete(schema.funds).where(eq(schema.funds.id, createdFundId)); } catch { /* limpieza */ }
          throw e;
        }
        await logActivity(ctx, args.householdId, "Meta creada con plan", `${args.name} · ${moneyShort(monthlyAmount)}/mes durante ${args.months} meses`);
        ctx.invalidateQueries();
        return { ok: true, id: g.id, fundId: reuseFundId };
      }
      let goalId: number | undefined;
      let fundId: number | undefined;
      try {
        const [goal] = await db.insert(schema.goals).values({ householdId: args.householdId, name: args.name, targetAmount: args.targetAmount, savedAmount: saved, targetDate: args.targetDate || null, visibility: args.visibility }).returning({ id: schema.goals.id });
        if (!goal) throw new Error("No se pudo crear la meta.");
        goalId = goal.id;
        // Importancia tolerante: si la columna aún no existe (falta correr
        // supabase/add-goals-importance.sql), la meta se crea igual en 3.
        if (args.importance != null) {
          try { await db.execute(sql`UPDATE goals SET importance = ${args.importance} WHERE id = ${goal.id}`); } catch { /* columna aún no creada */ }
        }
        const [fund] = await db.insert(schema.funds).values({ householdId: args.householdId, name: `Meta: ${args.name}`, targetAmount: args.targetAmount, visibility: args.visibility }).returning({ id: schema.funds.id });
        if (!fund) throw new Error("No se pudo crear el fondo de la meta.");
        fundId = fund.id;
        if (saved > 0) {
          // El saldo inicial de la meta va en moneda del hogar (R3); si
          // la cuenta es extranjera, el original en su moneda es
          // saved / tasa (lo que la cuenta aporta en su moneda).
          let initialOriginal: number | null = null;
          if (args.initialAccountId != null) { await assertContributionFitsAccount(db, args.householdId, args.initialAccountId, saved); initialOriginal = await convertHouseholdAmountToAccount(db, args.householdId, args.initialAccountId, saved); }
          const [fmInit] = await db.insert(schema.fundMovements).values({ householdId: args.householdId, fundId, type: "contribution", amount: saved, date: today, note: "Saldo inicial de la meta", accountId: args.initialAccountId ?? null } as never).returning({ id: schema.fundMovements.id });
          if (fmInit?.id && initialOriginal != null) await writeFundMovementFx(db, fmInit.id, initialOriginal);
        }
        const [plan] = await db.insert(schema.goalPlans).values({ householdId: args.householdId, goalId, monthlyAmount, months: args.months, startMonth: curYm, dueDay: args.dueDay, fundId, status: "aceptado" }).returning({ id: schema.goalPlans.id });
        if (!plan) throw new Error("No se pudo guardar el plan.");
      } catch (e) {
        // Sin transacción en el código (ninguna acción la usa): se borra lo
        // creado en esta llamada para no dejar una meta sin plan.
        try { if (fundId) await db.delete(schema.fundMovements).where(eq(schema.fundMovements.fundId, fundId)); } catch { /* limpieza */ }
        try { if (fundId) await db.delete(schema.funds).where(eq(schema.funds.id, fundId)); } catch { /* limpieza */ }
        try { if (goalId) await db.delete(schema.goalPlans).where(eq(schema.goalPlans.goalId, goalId)); } catch { /* limpieza */ }
        try { if (goalId) await db.delete(schema.goals).where(eq(schema.goals.id, goalId)); } catch { /* limpieza */ }
        throw e;
      }
      await logActivity(ctx, args.householdId, "Meta creada con plan", `${args.name} · ${moneyShort(monthlyAmount)}/mes durante ${args.months} meses`);
      ctx.invalidateQueries();
      return { ok: true, id: goalId, fundId };
    },
  }),
  deleteGoal: defineAction({ description: "Deletes a goal. Returns the saved money to the account(s) it came from: the goal plan fund balance is refunded with a withdrawal fund movement per source account before the goal, its plan and its adjustments are deleted; the fund itself is kept (at $0 when fully assigned) so the refund stays recorded in «Movimientos del fondo» and the empty fund can still be deleted from Fondos.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db;
    // La meta ya no existe o no tenía plan: se borra lo que haya, como
    // antes, sin devolver nada. El despachador ya verificó la membresía
    // sobre el hogar de la meta (ID_LOOKUPS goals).
    const goalRows = await db.select().from(schema.goals).where(eq(schema.goals.id,args.id)).limit(1);
    const goal = goalRows[0];
    if (goal) {
      let plans: (typeof schema.goalPlans.$inferSelect)[] = [];
      try { plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.goalId,args.id)); } catch { /* tabla aún no creada: no había plan */ }
      const fundIds = [...new Set(plans.map(p=>p.fundId).filter((x): x is number => x != null))];
      const now = new Date(); const today = `${ymOf(now)}-${String(now.getDate()).padStart(2, "0")}`;
      const refundLines: { accountName: string; amount: number }[] = [];
      for (const fundId of fundIds) {
        const fundRows = await db.select({ id: schema.funds.id, householdId: schema.funds.householdId }).from(schema.funds).where(eq(schema.funds.id, fundId)).limit(1);
        if (!fundRows[0] || fundRows[0].householdId !== goal.householdId) continue;
        const movs = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.fundId, fundId));
        // Neto por cuenta: aportes − retiros. Lo apartado sin cuenta
        // (movimientos con accountId nulo) no se puede devolver a una
        // cuenta: queda en el fondo, visible y retirable en Fondos.
        const netByAccount = new Map<number, number>();
        for (const m of movs) {
          const accId = (m as unknown as { accountId?: number | null }).accountId;
          if (accId == null) continue;
          netByAccount.set(accId, round2((netByAccount.get(accId) ?? 0) + (m.type === "contribution" ? m.amount : -m.amount)));
        }
        for (const [accountId, net] of netByAccount) {
          if (net <= 0) continue;
          const ar = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId)).limit(1);
          if (!ar[0] || ar[0].householdId !== goal.householdId) continue;
          // El retiro es en moneda del hogar (como el saldo del fondo);
          // el original en la moneda de la cuenta, igual que un retiro
          // normal (addFundMovement).
          const original = await convertHouseholdAmountToAccount(db, goal.householdId, accountId, net);
          const [fm] = await db.insert(schema.fundMovements).values({ householdId: goal.householdId, fundId, type: "withdrawal", amount: net, date: today, note: `Devolución al eliminar la meta «${goal.name}»`, accountId } as never).returning({ id: schema.fundMovements.id });
          if (fm?.id && original != null) await writeFundMovementFx(db, fm.id, original);
          refundLines.push({ accountName: ar[0].name, amount: net });
        }
      }
      if (refundLines.length > 0) {
        await logActivity(ctx, goal.householdId, "Meta eliminada", `«${goal.name}» · se regresaron ${refundLines.map(l=>`${moneyShort(l.amount)} a ${l.accountName}`).join(", ")}`);
      } else {
        await logActivity(ctx, goal.householdId, "Meta eliminada", `«${goal.name}»`);
      }
    }
    try { await db.delete(schema.goalPlans).where(eq(schema.goalPlans.goalId,args.id)); } catch { /* tabla aún no creada: no había plan */ } try { await db.delete(schema.spendingAdjustments).where(eq(schema.spendingAdjustments.goalId,args.id)); } catch { /* tabla aún no creada: no había ajustes */ } await db.delete(schema.goals).where(eq(schema.goals.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),
  addGoalSaving: defineAction({ description: "Adds savings to a goal (positive) or withdraws from it (negative). Todo aporte o retiro del usuario exige cuenta y meta con plan: sin plan no hay fondo donde dejar rastro del dinero.", request: z.object({ id: z.number(), amount: z.number(), accountId: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const rows=await db.select().from(schema.goals).where(eq(schema.goals.id,args.id)); const g=rows[0]; if(!g) throw new Error("Meta no encontrada");
    // El esquema zod ya exige accountId, pero el handler directo (sin
    // despachador) no pasa por zod: el rechazo vive también aquí.
    if (args.accountId == null) throw new Error(args.amount < 0 ? "Elija la cuenta a la que vuelve el dinero." : "Elija la cuenta de donde se descuenta.");
    if (args.amount === 0) throw new Error("El importe debe ser distinto de $0.");
    const ar=await db.select().from(schema.accounts).where(eq(schema.accounts.id,args.accountId)); if(!ar[0]||ar[0].householdId!==g.householdId) throw new Error("La cuenta indicada no pertenece a este hogar.");
    // Sin plan con fondo no se puede aportar ni retirar: el abono quedaría
    // solo en savedAmount, sin rastro en ninguna cuenta. Las metas viejas
    // sin plan no aportan hasta armar su plan (acceptGoalPlan).
    let plan: (typeof schema.goalPlans.$inferSelect) | undefined;
    try {
      const plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.goalId, args.id));
      plan = plans[0];
    } catch { throw new Error("Para aportar a la meta, primero ejecute supabase/goal-plans.sql en el SQL Editor de Supabase."); }
    if (!plan?.fundId) throw new Error("Esta meta aún no tiene plan de ahorro. Primero arme el plan en Metas.");
    // Aporte o retiro desde cuenta extranjera (alcance B): el APORTE se
    // escribe en la moneda de la cuenta y la meta/fondo guardan el
    // equivalente en moneda del hogar. El RETIRO sale de la meta (moneda
    // del hogar) y vuelve a la cuenta en su moneda.
    const hhCurG = await householdCurrencyOf(db, g.householdId);
    const accCurG = await accountCurrencyOf(db, g.householdId, args.accountId, hhCurG);
    let goalDelta = args.amount;
    let originalGoal: number | null = null;
    if (accCurG !== hhCurG) {
      const rr = await getRate(db, accCurG, hhCurG);
      if (args.amount > 0) { goalDelta = toHousehold(args.amount, rr.rate); originalGoal = args.amount; }
      else { goalDelta = args.amount; originalGoal = round2(Math.abs(args.amount) / rr.rate); }
    }
    // I14: abonar a la meta no deja la cuenta en negativo. Antes esta
    // acción no revisaba el saldo (el fondo sí, desde el arreglo #100)
    // y el abono podía pasar del disponible. El retiro no se toca:
    // devuelve dinero a la cuenta.
    if (args.amount > 0) await assertContributionFitsAccount(db, g.householdId, args.accountId, goalDelta);
    await db.update(schema.goals).set({savedAmount: Math.max(0, g.savedAmount+goalDelta)}).where(eq(schema.goals.id,args.id));
    // El abono o retiro entra al fondo del plan, para que el avance de la
    // meta y el saldo del fondo sean el mismo.
    const now = new Date(); const today = `${ymOf(now)}-${String(now.getDate()).padStart(2, "0")}`;
    const [fmGoal] = await db.insert(schema.fundMovements).values({ householdId: g.householdId, fundId: plan.fundId, type: args.amount > 0 ? "contribution" : "withdrawal", amount: Math.abs(goalDelta), date: today, note: args.amount > 0 ? `Aporte a la meta ${g.name}` : `Retiro de la meta ${g.name}`, accountId: args.accountId } as never).returning({ id: schema.fundMovements.id });
    if (fmGoal?.id && originalGoal != null) await writeFundMovementFx(db, fmGoal.id, originalGoal);
    await syncGoalSavedFromFund(ctx, g.householdId, plan.fundId);
    await checkGoalPlanAlerts(ctx, g.householdId);
    ctx.invalidateQueries(); return {ok:true,id:args.id}; } }),

  analyzeGoalPlan: defineAction({
    description: "Arma el plan de ahorro de una meta con la información financiera real del hogar: calcula el aporte mensual, revisa si alcanza con el ingreso, los compromisos fijos y el gasto promedio de los últimos 3 meses completos, y si no alcanza propone de qué categoría recortar o alargar el plazo. No guarda nada.",
    request: z.object({ householdId: z.number(), goalId: z.number().optional(), name: z.string().min(1), targetAmount: z.number().positive(), savedAmount: z.number().min(0).default(0), targetDate: z.string().optional(), months: z.number().int().min(1).max(120).optional() }),
    response: z.object({
      monthlyAmount: z.number(), months: z.number(), targetDate: z.string().nullable(), dueDay: z.number(),
      income: z.number(), fixedCommitments: z.number(), avgMonthlyExpense: z.number(), surplus: z.number(), feasible: z.boolean(),
      cutSuggestions: z.array(z.object({ categoryId: z.number().nullable(), name: z.string(), avgMonthly: z.number(), suggestedCut: z.number() })),
      extendedMonths: z.number(), extendedMonthly: z.number(), remaining: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, args.householdId)).limit(1);
      const hh = hhRows[0];
      if (!hh) throw new Error("No se encontró el hogar indicado.");
      const now = new Date();
      const curYm = ymOf(now);
      const remaining = Math.max(0, Math.round((args.targetAmount - args.savedAmount) * 100) / 100);
      let months = args.months ?? 0;
      if (!months) months = args.targetDate ? Math.max(1, monthDiff(curYm, args.targetDate.slice(0, 7))) : 6;
      const monthlyAmount = remaining <= 0 ? 0 : Math.ceil(remaining / months);
      // Ingreso y compromisos: de los perfiles adultos; si no hay ingreso
      // registrado, se usa el ingreso promedio de los movimientos.
      const profiles = await householdMemberProfiles(db, args.householdId);
      const adults = profiles.filter(p => p.kind === "adult");
      const incomeProfiles = adults.reduce((s, p) => s + p.monthlyIncome, 0);
      const fixedCommitments = adults.reduce((s, p) => s + p.fixedCommitments, 0);
      const movs = await db.select().from(schema.movements).where(eq(schema.movements.householdId, args.householdId));
      const reversedIds = new Set(movs.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
      const active = movs.filter(m => m.reversalOfId == null && !reversedIds.has(m.id));
      // Últimos 3 meses completos (sin el mes en curso).
      const fullMonths: string[] = [];
      for (let k = 3; k >= 1; k--) fullMonths.push(ymAdd(curYm, -k));
      const isExpense = (m: { type: string }) => m.type === "expense" || m.type === "debt_payment";
      const avgMonthlyExpense = Math.round(fullMonths.reduce((s, ym) => s + active.filter(m => m.date.startsWith(ym) && isExpense(m)).reduce((t, m) => t + m.amount, 0), 0) / fullMonths.length * 100) / 100;
      const avgIncomeMovs = Math.round(fullMonths.reduce((s, ym) => s + active.filter(m => m.date.startsWith(ym) && m.type === "income").reduce((t, m) => t + m.amount, 0), 0) / fullMonths.length * 100) / 100;
      const income = incomeProfiles > 0 ? Math.round(incomeProfiles * 100) / 100 : avgIncomeMovs;
      const surplus = Math.max(0, Math.round((income - fixedCommitments - avgMonthlyExpense) * 100) / 100);
      const feasible = monthlyAmount <= surplus;
      // Si no alcanza: de qué categoría recortar, con el gasto promedio mensual.
      const cutSuggestions: { categoryId: number | null; name: string; avgMonthly: number; suggestedCut: number }[] = [];
      if (!feasible) {
        const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, args.householdId));
        const totals = new Map<number, number>();
        for (const m of active) {
          if (!isExpense(m) || m.categoryId == null) continue;
          if (!fullMonths.some(ym => m.date.startsWith(ym))) continue;
          totals.set(m.categoryId, (totals.get(m.categoryId) ?? 0) + m.amount);
        }
        const ranked = Array.from(totals.entries())
          .map(([categoryId, total]) => ({ categoryId, name: cats.find(c => c.id === categoryId)?.name ?? "Sin categoría", avgMonthly: Math.round(total / fullMonths.length * 100) / 100 }))
          .filter(c => c.avgMonthly > 0)
          .sort((a, b) => b.avgMonthly - a.avgMonthly);
        let needed = Math.round((monthlyAmount - surplus) * 100) / 100;
        for (const c of ranked.slice(0, 3)) {
          if (needed <= 0) break;
          const cut = Math.min(c.avgMonthly, needed);
          cutSuggestions.push({ ...c, suggestedCut: Math.round(cut * 100) / 100 });
          needed = Math.round((needed - cut) * 100) / 100;
        }
      }
      // Alargar el plazo: con el sobrante mensual, ¿en cuántos meses se llega?
      let extendedMonths = 0; let extendedMonthly = 0;
      if (!feasible && surplus > 0 && remaining > 0) {
        extendedMonths = Math.ceil(remaining / surplus);
        extendedMonthly = Math.ceil(remaining / extendedMonths);
      }
      return {
        monthlyAmount, months, targetDate: args.targetDate ?? null, dueDay: hh.cutoffDay,
        income, fixedCommitments, avgMonthlyExpense, surplus, feasible,
        cutSuggestions, extendedMonths, extendedMonthly, remaining,
      };
    },
  }),

  acceptGoalPlan: defineAction({
    description: "Guarda el plan de ahorro aceptado para una meta: crea (o reusa) un fondo separado con el nombre de la meta, donde se aparta el dinero, y registra el aporte mensual, el plazo y el día de pago. Si la meta ya tenía ahorro, ese saldo pasa al fondo como saldo inicial, con la cuenta que lo respalda cuando se indica (initialAccountId); sin ella queda sin cuenta, como antes.",
    request: z.object({ householdId: z.number(), goalId: z.number(), monthlyAmount: z.number().positive(), months: z.number().int().min(1).max(120), dueDay: z.number().int().min(1).max(28).default(1), initialAccountId: z.number().nullable().optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const goals = await db.select().from(schema.goals).where(eq(schema.goals.id, args.goalId)).limit(1);
      const goal = goals[0];
      if (!goal || goal.householdId !== args.householdId) throw new Error("Meta no encontrada.");
      if (args.initialAccountId != null) {
        const ar = await db.select().from(schema.accounts).where(eq(schema.accounts.id, args.initialAccountId));
        if (!ar[0] || ar[0].householdId !== args.householdId) throw new Error("La cuenta indicada no pertenece a este hogar.");
      }
      let plans: (typeof schema.goalPlans.$inferSelect)[];
      try { plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, args.householdId)); }
      catch { throw new Error("Para guardar el plan, primero ejecute supabase/goal-plans.sql en el SQL Editor de Supabase."); }
      const existing = plans.find(p => p.goalId === args.goalId);
      const now = new Date();
      const curYm = ymOf(now);
      const today = `${curYm}-${String(now.getDate()).padStart(2, "0")}`;
      let fundId = existing?.fundId ?? null;
      if (!fundId) {
        const [fund] = await db.insert(schema.funds).values({ householdId: args.householdId, name: `Meta: ${goal.name}`, targetAmount: goal.targetAmount, visibility: goal.visibility }).returning({ id: schema.funds.id });
        if (!fund) throw new Error("No se pudo crear el fondo de la meta.");
        fundId = fund.id;
        // El ahorro que la meta ya tenía pasa al fondo como saldo inicial,
        // con su cuenta cuando se indicó (metas viejas sin plan que arman
        // su plan). Sin cuenta queda como antes (flujo del sistema).
        if (goal.savedAmount > 0) {
          let initialOriginal: number | null = null;
          if (args.initialAccountId != null) { await assertContributionFitsAccount(db, args.householdId, args.initialAccountId, goal.savedAmount); initialOriginal = await convertHouseholdAmountToAccount(db, args.householdId, args.initialAccountId, goal.savedAmount); }
          const [fmInit] = await db.insert(schema.fundMovements).values({ householdId: args.householdId, fundId, type: "contribution", amount: goal.savedAmount, date: today, note: "Saldo inicial de la meta", accountId: args.initialAccountId ?? null } as never).returning({ id: schema.fundMovements.id });
          if (fmInit?.id && initialOriginal != null) await writeFundMovementFx(db, fmInit.id, initialOriginal);
        }
      }
      let planId: number;
      if (existing) {
        await db.update(schema.goalPlans).set({ monthlyAmount: args.monthlyAmount, months: args.months, dueDay: args.dueDay, fundId, status: "aceptado" }).where(eq(schema.goalPlans.id, existing.id));
        planId = existing.id;
      } else {
        const [row] = await db.insert(schema.goalPlans).values({ householdId: args.householdId, goalId: args.goalId, monthlyAmount: args.monthlyAmount, months: args.months, startMonth: curYm, dueDay: args.dueDay, fundId, status: "aceptado" }).returning({ id: schema.goalPlans.id });
        if (!row) throw new Error("No se pudo guardar el plan.");
        planId = row.id;
      }
      await logActivity(ctx, args.householdId, "Plan de ahorro aceptado", `${goal.name} · ${moneyShort(args.monthlyAmount)}/mes durante ${args.months} meses`);
      ctx.invalidateQueries();
      return { ok: true, id: planId };
    },
  }),

  cancelGoalPlan: defineAction({
    description: "Quita el plan de ahorro de una meta. El fondo y el dinero apartado se conservan como un fondo normal.",
    request: z.object({ householdId: z.number(), goalId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const goals = await db.select().from(schema.goals).where(eq(schema.goals.id, args.goalId)).limit(1);
      const goal = goals[0];
      if (!goal || goal.householdId !== args.householdId) throw new Error("Meta no encontrada.");
      try { await db.delete(schema.goalPlans).where(eq(schema.goalPlans.goalId, args.goalId)); } catch { /* tabla aún no creada: no había plan */ }
      try { await db.delete(schema.spendingAdjustments).where(and(eq(schema.spendingAdjustments.goalId, args.goalId), eq(schema.spendingAdjustments.status, "propuesto"))); } catch { /* tabla aún no creada: no había ajustes */ }
      await logActivity(ctx, args.householdId, "Plan de ahorro cancelado", goal.name);
      ctx.invalidateQueries();
      return { ok: true, id: args.goalId };
    },
  }),

  analyzeSpendingAdjustment: defineAction({
    description: "Calcula el ajuste de gastos de una meta para el mes en curso: qué categoría se pasó de su presupuesto, de qué categorías con margen se puede recortar, si la aportación a la meta cambia (poco y repartida) o si hay que alargar el plazo, y si queda sobrante para la meta. No guarda nada.",
    request: z.object({ householdId: z.number(), goalId: z.number() }),
    response: z.object({
      goalId: z.number(), goalName: z.string(), month: z.string(),
      overruns: z.array(z.object({ budgetId: z.number(), categoryId: z.number(), name: z.string(), budget: z.number(), spent: z.number(), over: z.number() })),
      totalOver: z.number(),
      cuts: z.array(z.object({ budgetId: z.number(), categoryId: z.number(), name: z.string(), slack: z.number(), cut: z.number(), newBudget: z.number() })),
      totalCut: z.number(), uncovered: z.number(),
      income: z.number(), fixedCommitments: z.number(), budgetsTotal: z.number(), adjustedBudgetsTotal: z.number(),
      monthlyAmount: z.number(), monthsLeft: z.number(), newMonthlyAmount: z.number(), monthlyDelta: z.number(), extendedMonths: z.number(), affordable: z.number(), coversAll: z.boolean(),
      surplus: z.array(z.object({ budgetId: z.number(), categoryId: z.number(), name: z.string(), slack: z.number() })),
      totalSurplus: z.number(),
      noBudget: z.array(z.object({ categoryId: z.number(), name: z.string(), spent: z.number(), avg3: z.number(), suggested: z.number() })),
      noBudgetTotal: z.number(), noBudgetSavings: z.number(),
    }),
    async handler(ctx, args) {
      let comp: AdjustmentComputation | null;
      try { comp = await computeSpendingAdjustment(ctx, args.householdId, args.goalId); }
      catch { throw new Error("Para usar el ajuste de gastos, primero ejecute supabase/spending-adjustments.sql en el SQL Editor de Supabase."); }
      if (!comp) throw new Error("Esta meta aún no tiene plan de ahorro. Primero arme el plan en Metas.");
      return comp;
    },
  }),

  proposeSpendingAdjustment: defineAction({
    description: "Guarda la propuesta de ajuste de gastos de una meta y avisa con la campanita antes de mover nada. El usuario puede cambiar de dónde se recorta: los montos se validan contra el margen real de cada categoría.",
    request: z.object({ householdId: z.number(), goalId: z.number(), kind: z.enum(["recorte", "sobrante"]), cuts: z.array(z.object({ budgetId: z.number(), amount: z.number().min(0) })).optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().nullable() }),
    async handler(ctx, args) {
      let comp: AdjustmentComputation | null;
      try { comp = await computeSpendingAdjustment(ctx, args.householdId, args.goalId); }
      catch { throw new Error("Para usar el ajuste de gastos, primero ejecute supabase/spending-adjustments.sql en el SQL Editor de Supabase."); }
      if (!comp) throw new Error("Esta meta aún no tiene plan de ahorro. Primero arme el plan en Metas.");
      if (args.kind === "recorte" && comp.totalOver <= 0) throw new Error("Este mes ninguna categoría se pasó de su presupuesto. No hace falta un ajuste.");
      if (args.kind === "sobrante" && comp.totalSurplus <= 0) throw new Error("Este mes no hay sobrante en ninguna categoría.");
      if (args.cuts && args.cuts.length > 0) {
        // El usuario cambió los recortes: se validan contra el margen real y se recalcula todo.
        const base = await loadAdjustmentBase(ctx, args.householdId, args.goalId);
        if (!base) throw new Error("Esta meta aún no tiene plan de ahorro.");
        if (args.kind === "recorte") {
          const edited: AdjustmentCut[] = [];
          for (const c of args.cuts) {
            const s = base.slacks.find(x => x.budgetId === c.budgetId);
            if (!s) throw new Error("Una de las categorías del ajuste ya no tiene presupuesto este mes.");
            const amount = Math.min(round2(c.amount), s.slack);
            if (amount <= 0) continue;
            edited.push({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, slack: s.slack, cut: amount, newBudget: round2(s.budget - amount) });
          }
          comp = deriveAdjustment(base, edited);
        } else {
          const items = [];
          for (const c of args.cuts) {
            const s = base.slacks.find(x => x.budgetId === c.budgetId);
            if (!s) throw new Error("Una de las categorías del ajuste ya no tiene presupuesto este mes.");
            const amount = Math.min(round2(c.amount), s.slack);
            if (amount > 0) items.push({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, slack: amount });
          }
          comp = { ...comp, surplus: items, totalSurplus: round2(items.reduce((s, x) => s + x.slack, 0)) };
        }
      }
      const id = await saveAdjustmentProposal(ctx, args.householdId, comp, args.kind, true, true);
      if (id == null) throw new Error("Para usar el ajuste de gastos, primero ejecute supabase/spending-adjustments.sql en el SQL Editor de Supabase.");
      await logActivity(ctx, args.householdId, "Ajuste de gastos propuesto", `${comp.goalName} · ${args.kind === "recorte" ? `se pasó ${moneyShort(comp.totalOver)}` : `sobran ${moneyShort(comp.totalSurplus)}`}`);
      ctx.invalidateQueries();
      return { ok: true as const, id };
    },
  }),

  acceptSpendingAdjustment: defineAction({
    description: "Aplica una propuesta de ajuste de gastos ya aceptada por el usuario: recorta los presupuestos indicados (nunca por debajo de lo ya gastado), ajusta la aportación mensual del plan si hace falta (poco y repartida) o alarga su plazo, o mueve el sobrante al fondo de la meta.",
    request: z.object({ id: z.number(), cuts: z.array(z.object({ budgetId: z.number(), amount: z.number().min(0) })).optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      let rows: (typeof schema.spendingAdjustments.$inferSelect)[];
      try { rows = await db.select().from(schema.spendingAdjustments).where(eq(schema.spendingAdjustments.id, args.id)); }
      catch { throw new Error("Para usar el ajuste de gastos, primero ejecute supabase/spending-adjustments.sql en el SQL Editor de Supabase."); }
      const prop = rows[0];
      if (!prop) throw new Error("No se encontró la propuesta de ajuste.");
      if (prop.status !== "propuesto") throw new Error("Esta propuesta ya se resolvió.");
      const goals = await db.select().from(schema.goals).where(eq(schema.goals.id, prop.goalId)).limit(1);
      const goalName = goals[0]?.name ?? "la meta";
      // El usuario cambió los recortes al aceptar: se validan contra el
      // margen real de cada categoría y se guardan antes de aplicar.
      if (args.cuts && args.cuts.length > 0) {
        const base = await loadAdjustmentBase(ctx, prop.householdId, prop.goalId);
        if (base) {
          if (prop.kind === "recorte") {
            const edited: AdjustmentCut[] = [];
            for (const c of args.cuts) {
              const s = base.slacks.find(x => x.budgetId === c.budgetId);
              if (!s) continue;
              const amount = Math.min(round2(c.amount), s.slack);
              if (amount <= 0) continue;
              edited.push({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, slack: s.slack, cut: amount, newBudget: round2(s.budget - amount) });
            }
            const derived0 = deriveAdjustment(base, edited);
            const cutsJson = adjustmentCutsJson(derived0, "recorte");
            await db.update(schema.spendingAdjustments).set({ cuts: cutsJson, newMonthlyAmount: derived0.newMonthlyAmount, newMonths: derived0.extendedMonths > 0 ? derived0.extendedMonths : null, extendedMonths: derived0.extendedMonths, coversAll: derived0.coversAll ? 1 : 0, note: adjustmentNote(derived0, "recorte") }).where(eq(schema.spendingAdjustments.id, prop.id));
            prop.cuts = cutsJson;
          } else {
            const items = [];
            for (const c of args.cuts) {
              const s = base.slacks.find(x => x.budgetId === c.budgetId);
              if (!s) continue;
              const amount = Math.min(round2(c.amount), s.slack);
              if (amount > 0) items.push({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, amount });
            }
            const cutsJson = JSON.stringify(items);
            await db.update(schema.spendingAdjustments).set({ cuts: cutsJson }).where(eq(schema.spendingAdjustments.id, prop.id));
            prop.cuts = cutsJson;
          }
        }
      }
      const storedCuts = parseAdjustmentCuts(prop.cuts);
      if (prop.kind === "recorte") {
        // Se recalcula con los números de hoy y con los recortes de la
        // propuesta, con tope en el margen real, para que ningún presupuesto
        // quede por debajo de lo ya gastado. Si la propuesta es de un mes
        // pasado, se aplican los recortes guardados tal como quedaron.
        const curYm = ymOf(new Date());
        const base = prop.month === curYm ? await loadAdjustmentBase(ctx, prop.householdId, prop.goalId) : null;
        let derived: AdjustmentComputation | null = null;
        let toApply: { budgetId: number; name: string; newBudget: number; cut: number }[] = [];
        if (base) {
          const clamped: AdjustmentCut[] = [];
          for (const c of storedCuts) {
            const s = base.slacks.find(x => x.budgetId === c.budgetId);
            if (!s) continue;
            const amount = Math.min(round2(c.amount), s.slack);
            if (amount <= 0) continue;
            clamped.push({ budgetId: s.budgetId, categoryId: s.categoryId, name: s.name, slack: s.slack, cut: amount, newBudget: round2(s.budget - amount) });
          }
          derived = deriveAdjustment(base, clamped);
          toApply = clamped.map(c => ({ budgetId: c.budgetId, name: c.name, newBudget: c.newBudget, cut: c.cut }));
        } else {
          toApply = storedCuts.filter(c => c.budgetId != null && c.newBudget != null).map(c => ({ budgetId: c.budgetId as number, name: c.name, newBudget: c.newBudget as number, cut: c.amount }));
        }
        if (toApply.length === 0) {
          if (storedCuts.length > 0) throw new Error("Los recortes de esta propuesta ya no aplican: los presupuestos cambiaron. Revise el ajuste de nuevo en Metas.");
          // Propuesta sin recortes por diseño: ningún presupuesto tenía
          // margen al proponerla, así que lo único que trae es el cambio
          // de plan (aportación y/o plazo alargado). Se aplica solo esa
          // parte; el error de arriba queda para cuando la propuesta SÍ
          // tenía recortes y los presupuestos cambiaron desde entonces.
          const planMonthly = derived ? derived.newMonthlyAmount : prop.newMonthlyAmount;
          const planExtended = derived ? derived.extendedMonths : prop.extendedMonths;
          const planMonth = derived ? derived.month : prop.month;
          const plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.goalId, prop.goalId));
          const plan = plans[0];
          let aporteText = " Su aportación a la meta sigue igual.";
          if (plan) {
            const patch: { monthlyAmount?: number; months?: number } = {};
            if (planMonthly != null && planMonthly !== plan.monthlyAmount) patch.monthlyAmount = planMonthly;
            if (planExtended > 0) {
              const elapsed = Math.max(0, monthDiff(plan.startMonth, planMonth));
              patch.months = elapsed + planExtended;
              const targetYm = ymAdd(planMonth, planExtended);
              const [ty = 2026, tm = 1] = targetYm.split("-").map(Number);
              const lastDay = new Date(ty, tm, 0).getDate();
              await db.update(schema.goals).set({ targetDate: `${targetYm}-${String(lastDay).padStart(2, "0")}` }).where(eq(schema.goals.id, prop.goalId));
            }
            if (Object.keys(patch).length > 0) await db.update(schema.goalPlans).set(patch).where(eq(schema.goalPlans.id, plan.id));
            aporteText = planExtended > 0
              ? ` Su aportación a la meta queda en ${moneyShort(planMonthly ?? plan.monthlyAmount)} al mes y el plazo se alarga a ${planExtended} meses.`
              : (planMonthly != null && planMonthly > plan.monthlyAmount)
                ? ` Su aportación a la meta queda en ${moneyShort(planMonthly)} al mes.`
                : " Su aportación a la meta sigue igual.";
          }
          await db.update(schema.spendingAdjustments).set({ status: "aplicado" }).where(eq(schema.spendingAdjustments.id, prop.id));
          await logActivity(ctx, prop.householdId, "Ajuste de gastos aplicado", `${goalName} · sin recortes`);
          await notifyHousehold(ctx, prop.householdId, { type: "ajuste_gasto", title: "Ajuste aplicado", body: `Se aplicó el ajuste de gastos para la meta ${goalName}: sin recortes.${aporteText} Sus gastos fijos, sus presupuestos y su aportación quedaron revisados en Metas.`, amount: prop.overAmount, target: "metas" });
          ctx.invalidateQueries();
          return { ok: true, id: prop.id };
        }
        const applied: string[] = [];
        for (const c of toApply) {
          const bRows = await db.select().from(schema.budgets).where(eq(schema.budgets.id, c.budgetId));
          const b = bRows[0];
          if (!b || b.householdId !== prop.householdId || b.month !== prop.month) continue;
          await db.update(schema.budgets).set({ amount: c.newBudget }).where(eq(schema.budgets.id, b.id));
          applied.push(`${c.name}: ${moneyShort(c.cut)}`);
        }
        // Aportación del plan: solo si el recálculo dice que todo queda
        // cubierto; si no alcanza, los recortes se aplican igual, pero la
        // aportación no se toca.
        if (derived?.coversAll) {
          const plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.goalId, prop.goalId));
          const plan = plans[0];
          if (plan) {
            const patch: { monthlyAmount?: number; months?: number } = {};
            if (derived.newMonthlyAmount !== plan.monthlyAmount) patch.monthlyAmount = derived.newMonthlyAmount;
            if (derived.extendedMonths > 0) {
              const elapsed = Math.max(0, monthDiff(plan.startMonth, derived.month));
              patch.months = elapsed + derived.extendedMonths;
              // La fecha objetivo de la meta se mueve al nuevo plazo, para que el plan no quede en riesgo contra su propia fecha.
              const targetYm = ymAdd(derived.month, derived.extendedMonths);
              const [ty = 2026, tm = 1] = targetYm.split("-").map(Number);
              const lastDay = new Date(ty, tm, 0).getDate();
              await db.update(schema.goals).set({ targetDate: `${targetYm}-${String(lastDay).padStart(2, "0")}` }).where(eq(schema.goals.id, prop.goalId));
            }
            if (Object.keys(patch).length > 0) await db.update(schema.goalPlans).set(patch).where(eq(schema.goalPlans.id, plan.id));
          }
        }
        await db.update(schema.spendingAdjustments).set({ status: "aplicado" }).where(eq(schema.spendingAdjustments.id, prop.id));
        await logActivity(ctx, prop.householdId, "Ajuste de gastos aplicado", `${goalName} · ${applied.join(", ") || "sin recortes"}`);
        const aporteText = derived?.coversAll
          ? (derived.extendedMonths > 0
            ? ` Su aportación a la meta queda en ${moneyShort(derived.newMonthlyAmount)} al mes y el plazo se alarga a ${derived.extendedMonths} meses.`
            : derived.monthlyDelta > 0
              ? ` Su aportación a la meta queda en ${moneyShort(derived.newMonthlyAmount)} al mes.`
              : ` Su aportación a la meta sigue igual.`)
          : " La aportación a la meta no se tocó porque aun así no alcanza para cubrir todo.";
        await notifyHousehold(ctx, prop.householdId, { type: "ajuste_gasto", title: "Ajuste aplicado", body: `Se aplicó el ajuste de gastos para la meta ${goalName}: ${applied.join(", ") || "sin recortes"}.${aporteText} Sus gastos fijos, sus presupuestos y su aportación quedaron revisados en Metas.`, amount: prop.overAmount, target: "metas" });
      } else {
        const plans = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.goalId, prop.goalId));
        const plan = plans[0];
        if (!plan?.fundId) throw new Error("La meta ya no tiene fondo para recibir el sobrante.");
        const base = await loadAdjustmentBase(ctx, prop.householdId, prop.goalId);
        let total = 0;
        const moved: string[] = [];
        for (const c of storedCuts) {
          const s = base?.slacks.find(x => x.budgetId === c.budgetId);
          const amount = s ? Math.min(round2(c.amount), s.slack) : round2(c.amount);
          if (amount <= 0) continue;
          total = round2(total + amount);
          moved.push(`${c.name} ${moneyShort(amount)}`);
        }
        if (total <= 0) throw new Error("El sobrante de esta propuesta ya es $0.");
        const now = new Date();
        const today = `${ymOf(now)}-${String(now.getDate()).padStart(2, "0")}`;
        await db.insert(schema.fundMovements).values({ householdId: prop.householdId, fundId: plan.fundId, type: "contribution", amount: total, date: today, note: `Sobrante del mes: ${moved.join(", ")}`, accountId: null } as never);
        await syncGoalSavedFromFund(ctx, prop.householdId, plan.fundId);
        await db.update(schema.spendingAdjustments).set({ status: "aplicado" }).where(eq(schema.spendingAdjustments.id, prop.id));
        await logActivity(ctx, prop.householdId, "Sobrante enviado a la meta", `${goalName} · ${moneyShort(total)}`);
        await notifyHousehold(ctx, prop.householdId, { type: "ajuste_sobrante", title: "Sobrante enviado a la meta", body: `Se movieron ${moneyShort(total)} al fondo de su meta ${goalName} (${moved.join(", ")}). Su meta ahora está más cerca.`, amount: total, target: "metas" });
        await checkGoalPlanAlerts(ctx, prop.householdId);
      }
      ctx.invalidateQueries();
      return { ok: true, id: prop.id };
    },
  }),

  rejectSpendingAdjustment: defineAction({
    description: "Rechaza una propuesta de ajuste de gastos. No se mueve nada.",
    request: z.object({ id: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      let rows: (typeof schema.spendingAdjustments.$inferSelect)[];
      try { rows = await db.select().from(schema.spendingAdjustments).where(eq(schema.spendingAdjustments.id, args.id)); }
      catch { throw new Error("Para usar el ajuste de gastos, primero ejecute supabase/spending-adjustments.sql en el SQL Editor de Supabase."); }
      const prop = rows[0];
      if (!prop) throw new Error("No se encontró la propuesta de ajuste.");
      if (prop.status !== "propuesto") throw new Error("Esta propuesta ya se resolvió.");
      await db.update(schema.spendingAdjustments).set({ status: "rechazado" }).where(eq(schema.spendingAdjustments.id, prop.id));
      const goals = await db.select().from(schema.goals).where(eq(schema.goals.id, prop.goalId)).limit(1);
      await logActivity(ctx, prop.householdId, "Ajuste de gastos rechazado", goals[0]?.name ?? "");
      ctx.invalidateQueries();
      return { ok: true, id: prop.id };
    },
  }),

  saveAgreement: defineAction({
    description: "Creates an agreement proposal.",
    request: z.object({ householdId: z.number(), title: z.string().min(1), description: z.string().default("") }),
    response: okRes,
    async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const [r]=await db.insert(schema.agreements).values({householdId:args.householdId,title:args.title,description:args.description,status:"proposal"}).returning({id:schema.agreements.id}); ctx.invalidateQueries(); return {ok:true,id:r?.id}; },
  }),
  voteAgreement: defineAction({
    description: "Votes on an agreement and auto-updates its status by household rule.",
    request: z.object({ agreementId: z.number(), profileId: z.number(), vote: z.enum(["approve","reject"]), householdId: z.number() }),
    response: okRes,
    async handler(ctx,args): Promise<Ok>{ const db=ctx.db; await requireRowHousehold(db, schema.agreements, args.agreementId, args.householdId, "El acuerdo indicado"); const members=await householdMemberProfiles(db,args.householdId); const prof=members.find(p=>p.id===args.profileId); if(!prof) throw new Error("Ese perfil no es integrante del hogar."); if(prof.userId!==ctx.user.id) throw new Error("Solo puede votar con su propio perfil."); if(prof.kind!=="adult") throw new Error("Solo los perfiles adultos votan los acuerdos."); const existing=await db.select().from(schema.agreementVotes).where(eq(schema.agreementVotes.agreementId,args.agreementId)); const mine=existing.find(v=>v.profileId===args.profileId); if(mine){ await db.update(schema.agreementVotes).set({vote:args.vote}).where(eq(schema.agreementVotes.id,mine.id)); } else { await db.insert(schema.agreementVotes).values({agreementId:args.agreementId,profileId:args.profileId,vote:args.vote}); }
      const votes=await db.select().from(schema.agreementVotes).where(eq(schema.agreementVotes.agreementId,args.agreementId));
      const adults=members.filter(p=>p.kind==="adult"); const hhRows=await db.select().from(schema.households).where(eq(schema.households.id,args.householdId)); const rule=hhRows[0]?.approvalRule||"unanimous";
      const adultIds=new Set(adults.map(p=>p.id)); const approves=votes.filter(v=>v.vote==="approve"&&adultIds.has(v.profileId)).length; const rejects=votes.filter(v=>v.vote==="reject"&&adultIds.has(v.profileId)).length;
      let status:"proposal"|"approved"|"rejected"="proposal";
      if(rule==="unanimous"){ if(rejects>0) status="rejected"; else if(adults.length>0 && approves>=adults.length) status="approved"; } else { const need=Math.floor(adults.length/2)+1; if(approves>=need) status="approved"; else if(rejects>=need) status="rejected"; }
      await db.update(schema.agreements).set({status}).where(eq(schema.agreements.id,args.agreementId));
      ctx.invalidateQueries(); return {ok:true,id:args.agreementId}; },
  }),
  deleteAgreement: defineAction({ description: "Deletes an agreement.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; await db.delete(schema.agreementVotes).where(eq(schema.agreementVotes.agreementId,args.id)); await db.delete(schema.agreements).where(eq(schema.agreements.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),

  savePatrimony: defineAction({
    description: "Creates or updates a patrimony item (asset or liability). Totals are computed, never typed.",
    request: z.object({ id: z.number().optional(), householdId: z.number(), name: z.string().min(1), kind: z.enum(["asset","liability"]), category: z.string().default(""), value: z.number().min(0), owner: z.string().optional() }),
    response: okRes,
    async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const vals={householdId:args.householdId,name:args.name,kind:args.kind,category:args.category,value:args.value,owner:args.owner||null}; if(args.id){ await requireRowHousehold(db, schema.patrimonyItems, args.id, args.householdId, "El elemento de patrimonio indicado"); await db.update(schema.patrimonyItems).set(vals).where(eq(schema.patrimonyItems.id,args.id)); ctx.invalidateQueries(); return {ok:true,id:args.id}; } const [r]=await db.insert(schema.patrimonyItems).values(vals).returning({id:schema.patrimonyItems.id}); if(r?.id){ try{ const profs=await db.select({id:schema.profiles.id}).from(schema.profiles).where(and(eq(schema.profiles.householdId,args.householdId),eq(schema.profiles.userId,ctx.user.id))); const creatorId=profs[0]?.id ?? null; if(creatorId!=null) await db.execute(sql`UPDATE patrimony_items SET created_by_profile_id = ${creatorId} WHERE id = ${r.id}`); }catch{ /* columna aún no creada */ } } ctx.invalidateQueries(); return {ok:true,id:r?.id}; },
  }),
  deletePatrimony: defineAction({ description: "Deletes a patrimony item. Only the household admin or the profile that created the item can delete it.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const rows=await db.select().from(schema.patrimonyItems).where(eq(schema.patrimonyItems.id,args.id)).limit(1); const row=rows[0]; if(!row) throw new Error("Registro no encontrado."); const hid=ctx.householdId; if(hid==null) throw new Error("No se pudo determinar el hogar de esta acción."); await requireRowHousehold(db, schema.patrimonyItems, args.id, hid, "El elemento de patrimonio indicado"); if(ctx.userRole!=="admin"){ let creator: number|null=null; try{ const res=await db.execute(sql`SELECT created_by_profile_id FROM patrimony_items WHERE id = ${args.id}`) as unknown as { rows?: { created_by_profile_id: number|null }[] } | { created_by_profile_id: number|null }[]; const list=Array.isArray(res)?res:(res.rows??[]); creator=list[0]?.created_by_profile_id ?? null; }catch{ creator=null; } if(creator==null) throw new Error("Solo el administrador del hogar o quien creó este bien puede borrarlo."); const profs=await db.select({id:schema.profiles.id}).from(schema.profiles).where(and(eq(schema.profiles.householdId,row.householdId),eq(schema.profiles.userId,ctx.user.id))); if(!profs.some(p=>p.id===creator)) throw new Error("Solo el administrador del hogar o quien creó este bien puede borrarlo."); } await db.delete(schema.patrimonyItems).where(eq(schema.patrimonyItems.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),



  createInvitation: defineAction({
    description: "Creates a pending household invitation by email and sends it by email with a direct link (single-use token, 7 days). Reuses an existing pending one instead of erroring (no 409). If email sending is not configured, returns the invite link to copy as a fallback.",
    request: z.object({ householdId: z.number(), email: z.string().email(), invitedName: z.string().optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), reused: z.boolean(), emailSent: z.boolean(), emailConfigured: z.boolean(), inviteUrl: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; id?: number; reused: boolean; emailSent: boolean; emailConfigured: boolean; inviteUrl: string }> {
      await rateLimit("createInvitation", 20, 60_000);
      const db = ctx.db;
      const email = args.email.trim().toLowerCase();
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, args.householdId)).limit(1);
      const householdName = hhRows[0]?.name || "su hogar";
      const existing = await db.select().from(schema.invitations).where(eq(schema.invitations.householdId, args.householdId));
      const pending = existing.find(i=>i.email.toLowerCase()===email && i.status==="pending");
      if (pending) {
        const sent = await sendInviteForToken(ctx, "household", { email, householdId: args.householdId, invitationId: pending.id, invitedName: pending.invitedName ?? args.invitedName }, {
          subject: `Invitación para unirse al hogar ${householdName} en SyncFinanzas`,
          heading: `Usted fue invitado a unirse al hogar ${householdName}`,
          bodyHtml: `<p>Usted recibió una invitación para unirse al hogar <b>${householdName}</b> en SyncFinanzas, la aplicación para administrar las finanzas del hogar con claridad.</p><p>Al aceptar, ingresará directamente a ese hogar como integrante, sin crear uno nuevo y sin errores. Podrá consultar los movimientos compartidos y registrar los suyos, con sus movimientos privados visibles solo para usted.</p>`,
          bodyText: `Usted recibió una invitación para unirse al hogar ${householdName} en SyncFinanzas. Al aceptar, ingresará directamente a ese hogar como integrante, sin crear uno nuevo.`,
        });
        ctx.invalidateQueries(); return { ok: true, id: pending.id, reused: true, ...sent };
      }
      const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, args.householdId));
      if (profs.some(pr=>(pr.email||"").toLowerCase()===email)) throw new Error("Esa persona ya es integrante de este hogar.");
      const [r] = await db.insert(schema.invitations).values({ householdId: args.householdId, email, invitedName: args.invitedName || null, status: "pending" }).returning({ id: schema.invitations.id });
      await logActivity(ctx, args.householdId, "Invitación al hogar creada", email);
      const sent = await sendInviteForToken(ctx, "household", { email, householdId: args.householdId, invitationId: r?.id ?? null, invitedName: args.invitedName }, {
        subject: `Invitación para unirse al hogar ${householdName} en SyncFinanzas`,
        heading: `Usted fue invitado a unirse al hogar ${householdName}`,
        bodyHtml: `<p>Usted recibió una invitación para unirse al hogar <b>${householdName}</b> en SyncFinanzas, la aplicación para administrar las finanzas del hogar con claridad.</p><p>Al aceptar, ingresará directamente a ese hogar como integrante, sin crear uno nuevo y sin errores. Podrá consultar los movimientos compartidos y registrar los suyos, con sus movimientos privados visibles solo para usted.</p>`,
        bodyText: `Usted recibió una invitación para unirse al hogar ${householdName} en SyncFinanzas. Al aceptar, ingresará directamente a ese hogar como integrante, sin crear uno nuevo.`,
      });
      ctx.invalidateQueries(); return { ok: true, id: r?.id, reused: false, ...sent };
    },
  }),
  findInvitations: defineAction({
    description: "Finds pending invitations for an email across households, with the inviting household name. Includes tanda invitations, so someone invited to a tanda can find it by email even if they lost the link.",
    request: z.object({ email: z.string().email() }),
    response: z.object({ invitations: z.array(z.object({ id: z.number(), email: z.string(), invitedName: z.string().nullable(), householdId: z.number(), householdName: z.string(), kind: z.enum(["household", "tanda"]), tandaId: z.number().nullable(), tandaName: z.string().nullable() })) }),
    async handler(ctx, args) {
      await rateLimit("findInvitations", 20, 60_000);
      const db = ctx.db;
      const email = args.email.trim().toLowerCase();
      const all = await db.select().from(schema.invitations);
      // Las solicitudes de ingreso por código del hogar NO tienen token de
      // invitación: no son invitaciones que se puedan aceptar desde aquí;
      // las aprueba o rechaza el administrador en «Invitaciones al hogar».
      const tokRows = await db.select({ invitationId: schema.invitationTokens.invitationId }).from(schema.invitationTokens);
      const withToken = new Set(tokRows.map(r => r.invitationId));
      const mine = all.filter(i=>i.email.toLowerCase()===email && i.status==="pending" && withToken.has(i.id));
      const tAll = await db.select().from(schema.tandaInvitations);
      const tMine = tAll.filter(i=>i.email.toLowerCase()===email && i.status==="pending");
      const hhs = await db.select().from(schema.households);
      const tds = await db.select().from(schema.tandas);
      return { invitations: [
        ...mine.map(i=>({ id: i.id, email: i.email, invitedName: i.invitedName ?? null, householdId: i.householdId, householdName: hhs.find(h=>h.id===i.householdId)?.name || "Hogar", kind: "household" as const, tandaId: null as number | null, tandaName: null as string | null })),
        ...tMine.map(i=>({ id: i.id, email: i.email, invitedName: i.invitedName ?? null, householdId: i.householdId, householdName: hhs.find(h=>h.id===i.householdId)?.name || "Hogar", kind: "tanda" as const, tandaId: i.tandaId, tandaName: tds.find(t=>t.id===i.tandaId)?.name ?? null })),
      ] };
    },
  }),
  resolveInvite: defineAction({
    description: "Resolves an invite link token (public preview after login): returns the invitation kind, invited email, inviter and household/tanda names, and the invitation ids needed to accept or reject. Never reveals the token itself.",
    request: z.object({ token: z.string().min(10) }),
    response: z.object({
      ok: z.literal(true),
      kind: z.enum(["household", "tanda", "general", "household_code"]),
      email: z.string(),
      invitedName: z.string().nullable(),
      inviterName: z.string().nullable(),
      householdId: z.number().nullable(),
      householdName: z.string().nullable(),
      tandaId: z.number().nullable(),
      tandaName: z.string().nullable(),
      invitationId: z.number().nullable(),
      tandaInvitationId: z.number().nullable(),
      expiresAt: z.string(),
      usable: z.boolean(),
      /** Enlace para probar la app (sin correo ni invitación concreta):
       *  solo dice quién invitó; no da acceso al hogar. */
      generic: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      const t = await resolveInviteToken(db, args.token.trim());
      if (!t) throw new Error("El enlace de invitación no es válido. Solicite una invitación nueva.");
      let householdName: string | null = null;
      let tandaName: string | null = null;
      if (t.householdId != null) {
        const hh = await db.select().from(schema.households).where(eq(schema.households.id, t.householdId)).limit(1);
        householdName = hh[0]?.name ?? null;
      }
      if (t.tandaId != null) {
        const td = await db.select().from(schema.tandas).where(eq(schema.tandas.id, t.tandaId)).limit(1);
        tandaName = td[0]?.name ?? null;
      }
      return {
        ok: true as const,
        kind: t.kind,
        email: t.email,
        invitedName: t.invitedName,
        inviterName: t.inviterName,
        householdId: t.householdId,
        householdName,
        tandaId: t.tandaId,
        tandaName,
        invitationId: t.invitationId,
        tandaInvitationId: t.tandaInvitationId,
        expiresAt: t.expiresAt.toISOString(),
        usable: tokenIsUsable(t),
        generic: isHouseholdGenericToken(t),
      };
    },
  }),
  createGeneralInvitation: defineAction({
    description: "Invites someone by email to create their own personal SyncFinanzas account (no household yet). Sends the invite email with a direct link; the invitee signs up with the invited email and then creates their own personal space.",
    request: z.object({ email: z.string().email(), invitedName: z.string().optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), emailSent: z.boolean(), emailConfigured: z.boolean(), inviteUrl: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; id?: number; emailSent: boolean; emailConfigured: boolean; inviteUrl: string }> {
      await rateLimit(`createGeneralInvitation:${ctx.user.id}`, 20, 60_000);
      const email = args.email.trim().toLowerCase();
      const sent = await sendInviteForToken(ctx, "general", { email, invitedName: args.invitedName }, {
        subject: "Invitación para crear su cuenta personal en SyncFinanzas",
        heading: "Usted fue invitado a crear su cuenta personal en SyncFinanzas",
        bodyHtml: `<p>Usted recibió una invitación para crear su cuenta personal en <b>SyncFinanzas</b>, la aplicación para administrar sus finanzas con claridad: su sueldo, sus gastos del día y la distribución de su dinero por categoría, además de sus tandas con invitados.</p><p>Al abrir la invitación, creará su cuenta con este correo y luego su espacio personal, sin crear un hogar de otra persona por error.</p>`,
        bodyText: "Usted recibió una invitación para crear su cuenta personal en SyncFinanzas. Al abrir la invitación, creará su cuenta con este correo y luego su espacio personal.",
      });
      return { ok: true, id: sent.tokenId, emailSent: sent.emailSent, emailConfigured: sent.emailConfigured, inviteUrl: sent.inviteUrl };
    },
  }),
  acceptGeneralInvite: defineAction({
    description: "Marks a general (personal account) invite token as accepted. Only the invited email can accept it. The invitee then creates their own personal space; no household is created or joined by this action.",
    request: z.object({ token: z.string().min(10) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db;
      const t = await resolveInviteToken(db, args.token.trim());
      if (!t || t.kind !== "general") throw new Error("El enlace de invitación no es válido. Solicite una invitación nueva.");
      if (!tokenIsUsable(t)) throw new Error("Esta invitación ya fue utilizada o venció. Solicite una invitación nueva.");
      if (t.email.toLowerCase() !== ctx.user.email.toLowerCase()) throw new Error("Esta invitación fue enviada a otro correo electrónico. Inicie sesión con el correo invitado.");
      await markToken(db, t.id, "accepted");
      return { ok: true };
    },
  }),
  resendInvitation: defineAction({
    description: "Resends an invitation by email with a fresh single-use link. The previous pending token is marked as replaced and stops working. No 409 error.",
    request: z.object({ kind: z.enum(["household", "tanda", "general"]), invitationId: z.number() }),
    response: z.object({ ok: z.literal(true), emailSent: z.boolean(), emailConfigured: z.boolean(), inviteUrl: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; emailSent: boolean; emailConfigured: boolean; inviteUrl: string }> {
      await rateLimit(`resendInvitation:${ctx.user.id}`, 20, 60_000);
      const db = ctx.db;
      if (args.kind === "household") {
        const rows = await db.select().from(schema.invitations).where(eq(schema.invitations.id, args.invitationId));
        const inv = rows[0]; if (!inv) throw new Error("Invitación no encontrada.");
        if (inv.status !== "pending") throw new Error("Esta invitación ya fue respondida.");
        // Una solicitud de ingreso (sin token) no se reenvía: la aprueba o
        // rechaza el administrador en «Invitaciones al hogar».
        const tokRows = await db.select().from(schema.invitationTokens).where(eq(schema.invitationTokens.invitationId, inv.id)).limit(1);
        if (!tokRows[0]) throw new Error("Esta es una solicitud de ingreso; apruébela o rechácela en Invitaciones al hogar.");
        const hh = await db.select().from(schema.households).where(eq(schema.households.id, inv.householdId)).limit(1);
        const sent = await sendInviteForToken(ctx, "household", { email: inv.email, householdId: inv.householdId, invitationId: inv.id, invitedName: inv.invitedName }, {
          subject: `Invitación para unirse al hogar ${hh[0]?.name || "su hogar"} en SyncFinanzas`,
          heading: `Usted fue invitado a unirse al hogar ${hh[0]?.name || "su hogar"}`,
          bodyHtml: `<p>Usted recibió una invitación para unirse al hogar <b>${hh[0]?.name || "su hogar"}</b> en SyncFinanzas.</p><p>Al aceptar, ingresará directamente a ese hogar como integrante, sin crear uno nuevo y sin errores.</p>`,
          bodyText: `Usted recibió una invitación para unirse al hogar ${hh[0]?.name || "su hogar"} en SyncFinanzas. Al aceptar, ingresará directamente a ese hogar como integrante.`,
        });
        await logActivity(ctx, inv.householdId, "Invitación al hogar reenviada", inv.email);
        return { ok: true, ...sent };
      }
      if (args.kind === "tanda") {
        const rows = await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.id, args.invitationId));
        const inv = rows[0]; if (!inv) throw new Error("Invitación de tanda no encontrada.");
        if (inv.status !== "pending") throw new Error("Esta invitación ya fue respondida.");
        const acc = await tandaAccess(ctx, inv.tandaId); requireTandaRank(acc, 3);
        const td = await db.select().from(schema.tandas).where(eq(schema.tandas.id, inv.tandaId)).limit(1);
        const sent = await sendInviteForToken(ctx, "tanda", { email: inv.email, householdId: inv.householdId, tandaId: inv.tandaId, tandaInvitationId: inv.id, invitedName: inv.invitedName }, {
          subject: `Invitación para participar en la tanda ${td[0]?.name || ""} en SyncFinanzas`,
          heading: `Usted fue invitado a participar en la tanda ${td[0]?.name || ""}`,
          bodyHtml: `<p>Usted recibió una invitación para participar en la tanda <b>${td[0]?.name || ""}</b> en SyncFinanzas.</p><p>Al aceptar, se incorporará como participante visible para todos, con el calendario de entregas y los comprobantes verificados.</p>`,
          bodyText: `Usted recibió una invitación para participar en la tanda ${td[0]?.name || ""} en SyncFinanzas. Al aceptar, se incorporará como participante visible.`,
        });
        await logActivity(ctx, inv.householdId, "Invitación de tanda reenviada", inv.email);
        return { ok: true, ...sent };
      }
      const rows = await db.select().from(schema.invitationTokens).where(eq(schema.invitationTokens.id, args.invitationId));
      const tok = rows[0]; if (!tok || tok.kind !== "general") throw new Error("Invitación no encontrada.");
      if (tok.createdByUserId !== ctx.user.id) throw new Error("Solo la persona que envió la invitación puede reenviarla.");
      if (tok.status !== "pending") throw new Error("Esta invitación ya fue respondida.");
      const sent = await sendInviteForToken(ctx, "general", { email: tok.email, invitedName: tok.invitedName }, {
        subject: "Invitación para crear su cuenta personal en SyncFinanzas",
        heading: "Usted fue invitado a crear su cuenta personal en SyncFinanzas",
        bodyHtml: `<p>Usted recibió una invitación para crear su cuenta personal en <b>SyncFinanzas</b>.</p><p>Al abrir la invitación, creará su cuenta con este correo y luego su espacio personal.</p>`,
        bodyText: "Usted recibió una invitación para crear su cuenta personal en SyncFinanzas. Al abrir la invitación, creará su cuenta con este correo y luego su espacio personal.",
      });
      return { ok: true, ...sent };
    },
  }),
  respondInvitation: defineAction({
    description: "Accepts or rejects a pending invitation. Accepting creates the person's member profile INSIDE the inviting household (never a new household) with their chosen first and last name.",
    request: z.object({ id: z.number(), accept: z.boolean(), firstName: z.string().optional(), lastName: z.string().optional() }),
    response: z.object({ ok: z.literal(true), profileId: z.number().optional(), householdId: z.number().optional() }),
    async handler(ctx, args): Promise<{ ok: true; profileId?: number; householdId?: number }> {
      const db = ctx.db;
      const rows = await db.select().from(schema.invitations).where(eq(schema.invitations.id, args.id));
      const inv = rows[0]; if (!inv) throw new Error("Invitación no encontrada.");
      if (inv.status !== "pending") throw new Error("Esta invitación ya fue respondida.");
      // Una solicitud de ingreso por código del hogar (sin token) no se
      // acepta ni se rechaza desde aquí: solo el administrador del hogar
      // la aprueba o rechaza en «Invitaciones al hogar». Sin este freno,
      // quien solicita podría aprobarse solo.
      const tokRows = await db.select().from(schema.invitationTokens).where(eq(schema.invitationTokens.invitationId, inv.id)).limit(1);
      if (!tokRows[0]) throw new Error("Esta solicitud la aprueba el administrador del hogar. Pídale que la apruebe en Invitaciones al hogar.");
      if (inv.email.toLowerCase() !== ctx.user.email.toLowerCase()) throw new Error("Esta invitación fue enviada a otro correo electrónico. Inicie sesión con el correo invitado.");
      if (!args.accept) { await db.update(schema.invitations).set({ status: "rejected" }).where(eq(schema.invitations.id, args.id)); await markTokensForInvitation(db, inv.id, null, "rejected"); await logActivity(ctx, inv.householdId, "Invitación al hogar rechazada", inv.email); ctx.invalidateQueries(); return { ok: true, householdId: inv.householdId }; }
      const first = (args.firstName || inv.invitedName || "").trim();
      if (!first) throw new Error("Escriba su nombre para ingresar al hogar. El nombre lo define usted; no se deriva de su correo electrónico.");
      const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, inv.householdId));
      const already = profs.find(pr=>(pr.email||"").toLowerCase()===inv.email.toLowerCase());
      let profileId = already?.id;
      if (!already) {
        const [r] = await db.insert(schema.profiles).values({ householdId: inv.householdId, userId: ctx.user.id, name: first, lastName: (args.lastName||"").trim() || null, role: "member", email: inv.email, kind: "adult", monthlyIncome: 0, fixedCommitments: 0 }).returning({ id: schema.profiles.id });
        profileId = r?.id;
      }
      await db.update(schema.invitations).set({ status: "accepted" }).where(eq(schema.invitations.id, args.id));
      await markTokensForInvitation(db, inv.id, null, "accepted");
      if (profileId) {
        await db.update(schema.profiles).set({ userId: ctx.user.id }).where(eq(schema.profiles.id, profileId));
        const existingMember = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, inv.householdId));
        if (!existingMember.some(m => m.userId === ctx.user.id)) {
          await db.insert(schema.householdMembers).values({ householdId: inv.householdId, userId: ctx.user.id, profileId, role: "member" });
        }
      }
      await logActivity(ctx, inv.householdId, "Invitación al hogar aceptada", `${first} · ${inv.email}`);
      await notifyHousehold(ctx, inv.householdId, { type: "nuevo_integrante", title: "Nuevo integrante en el hogar", body: `${first} se unió al hogar.`, target: "hogar" }, ctx.user.id);
      ctx.invalidateQueries(); return { ok: true, profileId, householdId: inv.householdId };
    },
  }),
  deleteInvitation: defineAction({ description: "Deletes an invitation record (admin housekeeping).", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; await markTokensForInvitation(db, args.id, null, "revoked"); await db.delete(schema.invitations).where(eq(schema.invitations.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),

  // ---- Enlace para probar la app (antes: invitación genérica al hogar) ----
  // Un solo enlace reutilizable por hogar (sin correo): quien lo abre crea
  // su cuenta y empieza con SU PROPIO espacio. El enlace NO da acceso al
  // hogar de quien invita ni genera solicitud de entrada: solo dice quién
  // invitó (atribución). Para entrar a un hogar está el código del hogar
  // (abajo) o la invitación por correo. Sin SQL nuevo: el token vive en
  // invitation_tokens (kind "household", email "", sin invitationId).
  createGenericHouseholdInvite: defineAction({
    description: "Creates (or regenerates) the reusable trial link for a household: whoever opens it creates their account and starts with their OWN space. The link gives no access to the inviter's household and creates no join request; it only records who invited (attribution). Only the household admin can do it. The previous link is invalidated when regenerating. The raw link is returned only at creation/regeneration time: it is never stored in plain text, so it cannot be shown again later.",
    request: z.object({ householdId: z.number(), regenerate: z.boolean().optional() }),
    response: z.object({ ok: z.literal(true), inviteUrl: z.string().nullable(), hasActive: z.boolean(), reused: z.boolean(), expiresAt: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; inviteUrl: string | null; hasActive: boolean; reused: boolean; expiresAt: string | null }> {
      await rateLimit(`createGenericHouseholdInvite:${ctx.user.id}`, 10, 60_000);
      if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede crear el enlace para probar la app.");
      const db = ctx.db;
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, args.householdId)).limit(1);
      if (!hhRows[0]) throw new Error("Hogar no encontrado.");
      const existing = await findHouseholdGenericToken(db, args.householdId);
      if (existing && !args.regenerate) {
        // El enlace ya existe y el token en texto plano no se guarda: no se
        // puede volver a mostrar. El administrador lo comparte desde donde
        // lo guardó, o genera uno nuevo.
        return { ok: true, inviteUrl: null, hasActive: true, reused: true, expiresAt: existing.expiresAt.toISOString() };
      }
      await replaceHouseholdGenericTokens(db, args.householdId);
      const issued = await issueInviteToken(db, {
        kind: "household",
        email: "",
        householdId: args.householdId,
        ttlDays: GENERIC_HOUSEHOLD_INVITE_TTL_DAYS,
        inviterName: await inviterDisplayName(ctx, args.householdId),
        createdByUserId: ctx.user.id,
      });
      await logActivity(ctx, args.householdId, "Enlace para probar la app creado", `Vence ${issued.expiresAt.toISOString().slice(0, 10)}`);
      ctx.invalidateQueries();
      return { ok: true, inviteUrl: inviteUrl(ctx.appUrl, issued.raw), hasActive: true, reused: false, expiresAt: issued.expiresAt.toISOString() };
    },
  }),
  getGenericHouseholdInvite: defineAction({
    description: "Returns whether the household has an active generic invite link and when it expires. It never returns the link itself (the raw token is not stored). Admin only.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ ok: z.literal(true), hasActive: z.boolean(), expiresAt: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; hasActive: boolean; expiresAt: string | null }> {
      if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede consultar el enlace para probar la app.");
      const t = await findHouseholdGenericToken(ctx.db, args.householdId);
      return { ok: true, hasActive: !!t, expiresAt: t ? t.expiresAt.toISOString() : null };
    },
  }),
  // ---- Código del hogar: entrar directo a un hogar entre cuentas ----
  // Segunda vía para entrar a un hogar (la primera es la invitación por
  // correo del administrador). El administrador ve/copia/regenera el código
  // de su hogar; quien lo tiene lo escribe en su app y entra DIRECTO, sin
  // aprobación del administrador (decisión 2026-11-28: el código ES el
  // candado del join; multi-hogar permitido por esta vía). Sin SQL nuevo:
  // el código vive en invitation_tokens (kind "household_code", solo su hash).
  // Las solicitudes pendientes creadas por código antes de esa fecha siguen
  // resolviéndose con respondJoinRequest, o se convierten en membresía al
  // usar el código de nuevo.
  createHouseholdCode: defineAction({
    description: "Creates (or regenerates) the household code: a short 6-character code the admin shares with whoever should join the household. Only the household admin can do it. The previous code is invalidated when regenerating. The code is returned only at creation/regeneration time: it is never stored in plain text, so it cannot be shown again later.",
    request: z.object({ householdId: z.number(), regenerate: z.boolean().optional() }),
    response: z.object({ ok: z.literal(true), code: z.string().nullable(), hasActive: z.boolean(), expiresAt: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; code: string | null; hasActive: boolean; expiresAt: string | null }> {
      await rateLimit(`createHouseholdCode:${ctx.user.id}`, 10, 60_000);
      if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede crear el código del hogar.");
      const db = ctx.db;
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, args.householdId)).limit(1);
      if (!hhRows[0]) throw new Error("Hogar no encontrado.");
      const existing = await findHouseholdCodeToken(db, args.householdId);
      if (existing && !args.regenerate) {
        // El código ya existe y en texto plano no se guarda: no se puede
        // volver a mostrar. El administrador lo comparte desde donde lo
        // guardó, o genera uno nuevo.
        return { ok: true, code: null, hasActive: true, expiresAt: existing.expiresAt.toISOString() };
      }
      const issued = await issueHouseholdCodeToken(db, {
        householdId: args.householdId,
        inviterName: await inviterDisplayName(ctx, args.householdId),
        createdByUserId: ctx.user.id,
      });
      await logActivity(ctx, args.householdId, "Código del hogar creado", `Vence ${issued.expiresAt.toISOString().slice(0, 10)}`);
      ctx.invalidateQueries();
      return { ok: true, code: issued.code, hasActive: true, expiresAt: issued.expiresAt.toISOString() };
    },
  }),
  getHouseholdCode: defineAction({
    description: "Returns whether the household has an active household code and when it expires. It never returns the code itself (the code is not stored in plain text). Admin only.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ ok: z.literal(true), hasActive: z.boolean(), expiresAt: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; hasActive: boolean; expiresAt: string | null }> {
      if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede consultar el código del hogar.");
      const t = await findHouseholdCodeToken(ctx.db, args.householdId);
      return { ok: true, hasActive: !!t, expiresAt: t ? t.expiresAt.toISOString() : null };
    },
  }),
  requestHouseholdJoinByCode: defineAction({
    description: "Joins a household directly with its household code. Since 2026-11-28 (decisión de Heriberto) the code IS the lock: whoever has a valid code joins at once, with no admin approval, and the joiner may already belong to another household (multi-household allowed via this path). Creates the member profile and the membership in the destination household; a pending join request for the same email is resolved into the membership (reused: true). Invalid/expired codes and existing members are rejected with the formal messages. The response id is the member profile id.",
    request: z.object({ code: z.string(), firstName: z.string().min(1), lastName: z.string().optional() }),
    response: z.object({ ok: z.literal(true), id: z.number(), reused: z.boolean(), householdName: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; id: number; reused: boolean; householdName: string | null }> {
      await rateLimit(`requestHouseholdJoinByCode:${ctx.user.id}`, 10, 60_000);
      const db = ctx.db;
      const code = normalizeHouseholdCode(args.code);
      if (code.length !== 6) throw new Error("El código del hogar no es válido. Revise el código con el administrador del hogar.");
      const t = await resolveInviteToken(db, code);
      if (!t || !isHouseholdCodeToken(t)) throw new Error("El código del hogar no es válido. Revise el código con el administrador del hogar.");
      if (!tokenIsUsable(t)) throw new Error("Este código ya no funciona. Pida al administrador que genere uno nuevo.");
      if (t.householdId == null) throw new Error("El código del hogar no es válido.");
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, t.householdId)).limit(1);
      if (!hhRows[0]) throw new Error("El hogar de este código ya no existe.");
      const householdName = hhRows[0].name ?? null;
      const members = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, t.householdId));
      if (members.some(m => m.userId === ctx.user.id)) throw new Error("Ya es integrante de este hogar.");
      const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, t.householdId));
      // NOTA (restablecimiento, 2026-12-09): aquí NO se rechaza por
      // tener ya un perfil con este correo y cuenta asignada. Tras un
      // restablecimiento el perfil existe con correo y userId, pero SIN
      // membresía (householdMembers es lo único que da acceso); esa
      // persona aún no es integrante y debe poder entrar con el código.
      // El chequeo de membresía de arriba ya cubre a quien sí lo es, y
      // el código de abajo reutiliza el perfil por correo y le crea la
      // membresía sin duplicarlo (mismo patrón que respondInvitation).
      // Un perfil HUÉRFANO (userId null, p. ej. de invitado solo de
      // tanda) tampoco es integrante: se reutiliza abajo y se le crea
      // la membresía.
      const email = ctx.user.email.trim().toLowerCase();
      const firstName = args.firstName.trim();
      const lastName = (args.lastName || "").trim() || null;
      // Solicitudes pendientes viejas (creadas por código antes del
      // 2026-11-28, cuando el flujo pedía aprobación del administrador):
      // el join directo las resuelve en membresía (reused: true) y revoca
      // sus enlaces si el administrador ya las había convertido en
      // invitación normal. No se crea ninguna solicitud nueva por código.
      const existing = await db.select().from(schema.invitations).where(eq(schema.invitations.householdId, t.householdId));
      const mine = existing.filter(i => i.email.toLowerCase() === email && i.status === "pending");
      const reused = mine.length > 0;
      const already = profs.find(pr => (pr.email || "").toLowerCase() === email);
      let profileId = already?.id;
      if (!already) {
        const [r] = await db.insert(schema.profiles).values({ householdId: t.householdId, userId: ctx.user.id, name: firstName, lastName, role: "member", email, kind: "adult", monthlyIncome: 0, fixedCommitments: 0 }).returning({ id: schema.profiles.id });
        profileId = r?.id;
      }
      for (const inv of mine) {
        await db.update(schema.invitations).set({ status: "accepted" }).where(eq(schema.invitations.id, inv.id));
        await markTokensForInvitation(db, inv.id, null, "accepted");
      }
      if (profileId) {
        await db.update(schema.profiles).set({ userId: ctx.user.id }).where(eq(schema.profiles.id, profileId));
        const existingMember = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, t.householdId));
        if (!existingMember.some(m => m.userId === ctx.user.id)) {
          await db.insert(schema.householdMembers).values({ householdId: t.householdId, userId: ctx.user.id, profileId, role: "member" });
        }
      }
      await logActivity(ctx, t.householdId, "Se unió al hogar con el código", `${firstName} · ${email}`);
      await notifyHousehold(ctx, t.householdId, { type: "nuevo_integrante", title: "Nuevo integrante en el hogar", body: `${firstName} se unió al hogar.`, target: "hogar" }, ctx.user.id);
      ctx.invalidateQueries();
      return { ok: true, id: profileId ?? 0, reused, householdName };
    },
  }),
  getJoinRequestStatusByCode: defineAction({
    description: "Returns the requester's join-request status for a household code: none (no request yet), pending, approved (admin approved; the requester still has to accept the invitation), rejected, or member. Since 2026-11-28 joining by code is direct, so new joins report member right away; pending/approved only occur for join requests created before that date.",
    request: z.object({ code: z.string() }),
    response: z.object({ ok: z.literal(true), status: z.enum(["none", "pending", "approved", "rejected", "member"]), householdName: z.string().nullable() }),
    async handler(ctx, args): Promise<{ ok: true; status: "none" | "pending" | "approved" | "rejected" | "member"; householdName: string | null }> {
      const db = ctx.db;
      const code = normalizeHouseholdCode(args.code);
      if (code.length !== 6) throw new Error("El código del hogar no es válido. Revise el código con el administrador del hogar.");
      const t = await resolveInviteToken(db, code);
      if (!t || !isHouseholdCodeToken(t)) throw new Error("El código del hogar no es válido. Revise el código con el administrador del hogar.");
      // Un código reemplazado al regenerar o vencido ya no resuelve: sin
      // esta comprobación, la búsqueda devolvía el nombre del hogar para
      // el código viejo (el revoke sí ocurría, pero la búsqueda lo
      // ignoraba). Mismo mensaje que requestHouseholdJoinByCode.
      if (!tokenIsUsable(t)) throw new Error("Este código ya no funciona. Pida al administrador que genere uno nuevo.");
      if (t.householdId == null) throw new Error("El código del hogar no es válido.");
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, t.householdId)).limit(1);
      const householdName = hhRows[0]?.name ?? null;
      const members = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, t.householdId));
      if (members.some(m => m.userId === ctx.user.id)) return { ok: true, status: "member", householdName };
      const email = ctx.user.email.trim().toLowerCase();
      const rows = await db.select().from(schema.invitations).where(eq(schema.invitations.householdId, t.householdId));
      const mine = rows.filter(i => i.email.toLowerCase() === email).sort((a, b) => b.id - a.id)[0];
      if (!mine) return { ok: true, status: "none", householdName };
      if (mine.status === "accepted") return { ok: true, status: "member", householdName };
      if (mine.status === "rejected") return { ok: true, status: "rejected", householdName };
      const toks = await db.select().from(schema.invitationTokens).where(eq(schema.invitationTokens.invitationId, mine.id)).limit(1);
      // Si la solicitud ya tiene token, el administrador la aprobó y la
      // convirtió en invitación normal: falta que la persona la acepte.
      if (toks[0]) return { ok: true, status: "approved", householdName };
      return { ok: true, status: "pending", householdName };
    },
  }),
  respondJoinRequest: defineAction({
    description: "Approves or rejects a pending household join request (household code). Admin only. Approving adds the requester to the household as a member, exactly like accepting a normal invitation; rejecting removes the request. Only for join requests created before 2026-11-28; since then joining by code is direct and creates no new requests.",
    request: z.object({ id: z.number(), accept: z.boolean() }),
    response: z.object({ ok: z.literal(true), id: z.number(), accepted: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; id: number; accepted: boolean }> {
      if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede aprobar o rechazar solicitudes de ingreso.");
      const db = ctx.db;
      const rows = await db.select().from(schema.invitations).where(eq(schema.invitations.id, args.id));
      const inv = rows[0]; if (!inv) throw new Error("Solicitud no encontrada.");
      if (inv.status !== "pending") throw new Error("Esta solicitud ya fue respondida.");
      const toks = await db.select().from(schema.invitationTokens).where(eq(schema.invitationTokens.invitationId, inv.id)).limit(1);
      if (toks[0]) throw new Error("Esta invitación ya tiene enlace; la persona la acepta desde su cuenta.");
      if (!args.accept) {
        await db.update(schema.invitations).set({ status: "rejected" }).where(eq(schema.invitations.id, args.id));
        await logActivity(ctx, inv.householdId, "Solicitud de ingreso rechazada", inv.email);
        ctx.invalidateQueries();
        return { ok: true, id: inv.id, accepted: false };
      }
      // La membresía se crea con la cuenta de QUIEN SOLICITÓ, no con la del
      // administrador que aprueba: se resuelve por correo en auth.users.
      const requesterId = await findUserIdByEmail(db, inv.email);
      if (!requesterId) {
        // La cuenta ya no existe (se borró entre la solicitud y la
        // aprobación): la solicitud se convierte en invitación normal con
        // enlace; si la persona vuelve a crear su cuenta, la acepta.
        await issueInviteToken(db, { kind: "household", email: inv.email, householdId: inv.householdId, invitationId: inv.id, invitedName: inv.invitedName, createdByUserId: ctx.user.id });
        await logActivity(ctx, inv.householdId, "Solicitud de ingreso aprobada (falta aceptar)", inv.email);
        ctx.invalidateQueries();
        return { ok: true, id: inv.id, accepted: false };
      }
      const [first, ...rest] = (inv.invitedName || "").trim().split(/\s+/);
      const firstName = first || inv.email.split("@")[0] || "Integrante";
      const lastName = rest.join(" ") || null;
      const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, inv.householdId));
      const already = profs.find(pr => (pr.email || "").toLowerCase() === inv.email.toLowerCase());
      let profileId = already?.id;
      if (!already) {
        const [r] = await db.insert(schema.profiles).values({ householdId: inv.householdId, userId: requesterId, name: firstName, lastName, role: "member", email: inv.email, kind: "adult", monthlyIncome: 0, fixedCommitments: 0 }).returning({ id: schema.profiles.id });
        profileId = r?.id;
      }
      await db.update(schema.invitations).set({ status: "accepted" }).where(eq(schema.invitations.id, args.id));
      if (profileId) {
        await db.update(schema.profiles).set({ userId: requesterId }).where(eq(schema.profiles.id, profileId));
        const existingMember = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.householdId, inv.householdId));
        if (!existingMember.some(m => m.userId === requesterId)) {
          await db.insert(schema.householdMembers).values({ householdId: inv.householdId, userId: requesterId, profileId, role: "member" });
        }
      }
      await logActivity(ctx, inv.householdId, "Solicitud de ingreso aprobada", `${firstName} · ${inv.email}`);
      await notifyHousehold(ctx, inv.householdId, { type: "nuevo_integrante", title: "Nuevo integrante en el hogar", body: `${firstName} se unió al hogar.`, target: "hogar" }, requesterId);
      ctx.invalidateQueries();
      return { ok: true, id: inv.id, accepted: true };
    },
  }),

  updatePersonalSalary: defineAction({
    description: "Sets the monthly salary/income used by Personal mode.",
    request: z.object({ householdId: z.number(), salary: z.number().min(0) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, args.householdId));
      const adult = profs.find(p=>p.kind==="adult") || profs[0];
      if (!adult) throw new Error("Primero cree su perfil en la sección Perfiles.");
      await db.update(schema.profiles).set({ monthlyIncome: args.salary }).where(eq(schema.profiles.id, adult.id));
      ctx.invalidateQueries(); return { ok: true, id: adult.id };
    },
  }),

  saveTanda: defineAction({
    description: "Creates a tanda with name, participant count, amount per period, start date, organizer and collection frequency (semanal/quincenal/mensual). Works from Personal or Familiar mode.",
    request: z.object({ householdId: z.number(), name: z.string().min(1), participantCount: z.number().int().min(2).max(30), amountPerQuincena: z.number().positive(), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), organizerProfileId: z.number().nullable().optional(), organizerName: z.string().optional(), frequency: z.enum(["semanal","quincenal","mensual"]).default("quincenal"), drawMode: z.enum(["random","weighted"]).default("random"), coverageRule: z.enum(["fondo","prorroga","reparto"]).default("fondo"), fineAmount: z.number().min(0).default(0), meetingDay: z.string().default(""), treasurerProfileId: z.number().nullable().optional(), substituteProfileId: z.number().nullable().optional(), kind: z.enum(["ordinaria","compartamos"]).default("ordinaria") }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const cadenceDays = args.frequency==="semanal" ? 7 : args.frequency==="mensual" ? 30 : 15;
      let orgName = (args.organizerName||"").trim() || null;
      if (!orgName && args.organizerProfileId) { const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.id, args.organizerProfileId)); orgName = profs[0] ? `${profs[0].name} ${profs[0].lastName||""}`.trim() : null; }
      const [r] = await db.insert(schema.tandas).values({ householdId: args.householdId, name: args.name, participantCount: args.participantCount, amountPerQuincena: args.amountPerQuincena, startDate: args.startDate, organizerProfileId: args.organizerProfileId ?? null, organizerName: orgName, frequency: args.frequency, cadenceDays, drawMode: args.drawMode, coverageRule: args.coverageRule, fineAmount: args.fineAmount, meetingDay: args.meetingDay, treasurerProfileId: args.treasurerProfileId ?? null, substituteProfileId: args.substituteProfileId ?? null, turnsLocked: 0 }).returning({ id: schema.tandas.id });
      if (r?.id) {
        // El organizador también participa: su fila cuenta en el número de
        // participantes y sin ella el sorteo no puede correr.
        await ensureOrganizerParticipant(db, { id: r.id, householdId: args.householdId, participantCount: args.participantCount, organizerProfileId: args.organizerProfileId ?? null, organizerName: orgName });
        // Tipo de tanda (2026-11-26): solo las Compartamos tienen multas.
        // La columna no está en el esquema Drizzle: se escribe aparte con
        // SQL directo (sin ella, la tanda queda ordinaria, que es el valor
        // por defecto). Solo se escribe cuando es Compartamos.
        if (args.kind === "compartamos") await writeTandaKind(db, r.id, "compartamos");
      }
      ctx.invalidateQueries(); return { ok: true, id: r?.id };
    },
  }),
  deleteTanda: defineAction({ description: "Deletes a tanda and its participants, payments, invitations and invite tokens.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const acc = await tandaAccess(ctx, args.id); requireTandaRank(acc, 3); const tinvs=await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.tandaId,args.id)); for (const iv of tinvs) await markTokensForInvitation(db, null, iv.id, "revoked"); // Los enlaces mueren con la tanda: invitation_tokens.tanda_id REFERENCES tandas(id) sin ON DELETE CASCADE. Solo revocarlos no bastaba: el DELETE de la tanda chocaba con la clave foránea (error 23503) en cuanto la tanda tenía un enlace emitido, pendiente o no. Se borran los tokens por tanda y, por seguridad, por invitación.
    await db.delete(schema.invitationTokens).where(eq(schema.invitationTokens.tandaId,args.id)); for (const iv of tinvs) await db.delete(schema.invitationTokens).where(eq(schema.invitationTokens.tandaInvitationId,iv.id)); await deleteTandaPaymentMovements(db, args.id); await db.delete(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId,args.id)); await db.delete(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId,args.id)); await db.delete(schema.tandaInvitations).where(eq(schema.tandaInvitations.tandaId,args.id)); await db.delete(schema.organizerRatings).where(eq(schema.organizerRatings.tandaId,args.id)); try { await db.delete(schema.tandaFines).where(eq(schema.tandaFines.tandaId,args.id)); await db.delete(schema.tandaVotes).where(eq(schema.tandaVotes.tandaId,args.id)); await db.delete(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.tandaId,args.id)); await db.delete(schema.tandaFundEntries).where(eq(schema.tandaFundEntries.tandaId,args.id)); } catch { /* tablas v3 aún no creadas */ } await db.delete(schema.tandas).where(eq(schema.tandas.id,args.id)); ctx.invalidateQueries(); return {ok:true}; } }),

  addTandaParticipant: defineAction({
    description: "Adds a participant to a tanda, optionally registering a SIMULATED card requirement as last-4-digits only. No real card data is accepted or stored. Since 2026-11-27, adding a person whose email belongs to an existing account requires that account to own at least a Personal household (since 2026-11-28 the account is also resolved via auth.users when it has no profile row yet); without an account yet, the email invitation goes on as before and the rule applies when accepting. Since 2026-11-28, adding the same email twice is rejected, and adding after the draw is rejected (turns are fixed); the replacement flow is unaffected.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), name: z.string().min(1), email: z.string().email().optional(), cardLast4: z.string().regex(/^\d{4}$/, "Deben ser exactamente los últimos 4 dígitos").optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaRank(acc, 3); requireTandaHousehold(acc, args.householdId);
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0]; if (!td) throw new Error("Tanda no encontrada");
      // DEFECTO #137-3 (2026-11-28): agregar tras el sorteo dejaba la fila
      // sin turno para siempre (el sorteo no se puede repetir). El reemplazo
      // de un excluido es otra acción (addReplacementParticipant) y sigue
      // funcionando después del sorteo; esto solo cierra el agregado directo.
      if (td.turnsLocked === 1) throw new Error("Los turnos ya están fijados. No se puede agregar a nadie después del sorteo.");
      const existing = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      if (existing.length >= td.participantCount) throw new Error(`La tanda ya tiene sus ${td.participantCount} participantes.`);
      // REGLA (2026-11-27, cerrada 2026-11-28): agregar directo también
      // exige hogar propio del destinatario. Antes solo se comprobaba
      // cuando el correo tenía una fila de perfil con userId: una cuenta
      // recién registrada, sin hogar y sin ninguna fila de perfil, era
      // invisible y se agregaba con 200 (defecto #137-1). Ahora, si los
      // perfiles no resuelven la cuenta, se busca en Auth Admin; solo si
      // no hay cuenta en ningún lado se procede y la regla se aplica al
      // aceptar la invitación, como hoy.
      // Sin correo (vía de la UI: solo nombre + últimos 4 dígitos) no hay
      // cuenta que verificar ni duplicado que detectar por correo: el
      // agregado queda sin correo y sin acceso hasta que se le invite por
      // correo aparte. El nombre no es identificador (dos personas pueden
      // llamarse igual), así que no se deduplica por nombre.
      if (args.email) {
        const mail = args.email.trim().toLowerCase();
        const owners = await db.select().from(schema.profiles).where(sql`lower(${schema.profiles.email}) = ${mail}`);
        let userIds = [...new Set(owners.map(pr => pr.userId).filter((u): u is string => !!u))];
        if (userIds.length === 0) {
          // Una cuenta recién registrada, sin hogar y sin ninguna fila de
          // perfil, es invisible para el chequeo por perfiles: se resuelve
          // por correo en auth.users (findUserIdByEmail, el mismo mecanismo
          // que respondJoinRequest usa para crear la membresía de quien
          // solicitó). Si auth.users no se puede leer, findUserIdByEmail
          // devuelve null y se procede como antes — ese es el límite
          // residual, el mismo que ya tiene ese mecanismo.
          const authId = await findUserIdByEmail(db, mail);
          if (authId) userIds = [authId];
        }
        for (const uid of userIds) {
          if (!(await userHasOwnHousehold(db, uid))) throw new Error(TANDA_REQUIRES_PERSONAL_MSG);
        }
        // DEFECTO #137-2 (2026-11-28): agregar dos veces el mismo correo
        // creaba dos filas. Mismo mensaje y misma regla que la invitación
        // por correo (sin filtro de excluidos): un excluido tampoco se
        // puede volver a agregar directo, porque tandaAccess resuelve al
        // usuario a la PRIMERA fila con su correo (la excluida) y quedaría
        // sin poder actuar; la vía de reingreso de un excluido es el
        // reemplazo (addReplacementParticipant).
        if (existing.some(p => (p.email || "").toLowerCase() === mail)) throw new Error("Esa persona ya participa en esta tanda.");
      }
      const nowD = new Date(); const joined = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
      const [r] = await db.insert(schema.tandaParticipants).values({ householdId: args.householdId, tandaId: args.tandaId, name: args.name, email: args.email?.trim().toLowerCase() || null, cardLast4: args.cardLast4 || null, joinedDate: joined }).returning({ id: schema.tandaParticipants.id });
      ctx.invalidateQueries(); return { ok: true, id: r?.id };
    },
  }),
  // Dos números por persona (decisión de Heriberto 2026-12-15): el
  // organizador autoriza o coloca el segundo número de una persona que
  // ya participa con correo. Es una segunda fila con el mismo nombre y
  // correo, rol «participante», que ocupa un cupo: paga doble en los
  // periodos ajenos, una cuota en cada turno propio y recibe dos veces.
  // Solo rango 3 en servidor (el tesorero NO puede); el administrador
  // del hogar pasa como en todo lo demás. Máximo 2 números por persona
  // en v1. Antes del sorteo la fila entra al sorteo como cualquier otra;
  // después del sorteo solo si queda un número libre, y recibe el libre
  // más bajo (misma regla de la aceptación tardía). No se invita dos
  // veces: createTandaInvitation conserva su bloqueo.
  addSecondNumber: defineAction({
    description: "Adds a second number (second participant row with the same name and email) for a person who already participates with an email in the tanda. Organizer only (rank 3; the treasurer cannot). Max 2 numbers per person. Before the draw the row joins the draw; after the draw it is only allowed when a number is still free and it takes the lowest free number.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaRank(acc, 3); requireTandaHousehold(acc, args.householdId);
      const td = acc.tanda;
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const part = parts.find(p => p.id === args.participantId);
      if (!part) throw new Error("Participante no encontrado en esta tanda.");
      const email = (part.email || "").trim().toLowerCase();
      if (!email) throw new Error("El segundo número solo se puede colocar a una persona que ya participa con correo en esta tanda.");
      if ((part as unknown as { excluded?: number }).excluded === 1) throw new Error("Ese participante está fuera de la tanda; no se le puede colocar un segundo número.");
      const mine = parts.filter(p => (p.email || "").trim().toLowerCase() === email && (p as unknown as { excluded?: number }).excluded !== 1);
      if (mine.length >= 2) throw new Error("Esa persona ya tiene dos números en esta tanda.");
      if (parts.length >= td.participantCount) throw new Error(`La tanda ya tiene sus ${td.participantCount} participantes. Para el segundo número hace falta un cupo más.`);
      let drawOrder: number | null = null;
      if ((td as unknown as { turnsLocked?: number }).turnsLocked === 1) {
        const used = new Set(parts.map(p => p.drawOrder).filter((n): n is number => n != null));
        for (let n = 1; n <= td.participantCount; n++) { if (!used.has(n)) { drawOrder = n; break; } }
        if (drawOrder == null) throw new Error("Los turnos ya están fijados y no queda ningún número libre para el segundo número.");
      }
      const nowD = new Date(); const joined = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
      const [r] = await db.insert(schema.tandaParticipants).values({ householdId: args.householdId, tandaId: args.tandaId, name: part.name, email, role: "participante", drawOrder, joinedDate: joined }).returning({ id: schema.tandaParticipants.id });
      await logActivity(ctx, args.householdId, "Segundo número colocado en la tanda", `Tanda ${args.tandaId} · ${part.name}${drawOrder != null ? ` · n.º ${drawOrder}` : ""}`);
      await notifyTandaParticipants(ctx, args.householdId, args.tandaId, { type: "nuevo_integrante", title: `Segundo número para ${part.name}`, body: `${part.name} ahora tiene dos números en la tanda ${td.name}: pagará el doble en los periodos ajenos y recibirá el fondo dos veces.`, target: "tandas" }, ctx.user.id);
      ctx.invalidateQueries(); return { ok: true, id: r?.id };
    },
  }),
  // Cambiar la fecha de inicio de una tanda ya creada (2026-12-16,
  // pedido de Heriberto: la Tanda Saul corre en la vida real un día
  // antes de lo capturado y no había forma de mover el inicio). Solo
  // el organizador (rango 3 en servidor; el administrador del hogar
  // pasa como en addSecondNumber). El periodo actual, el calendario,
  // los vencimientos y el pase de lista se recalculan solos porque
  // todo sale de startDate + cadencia; no se toca ningún pago.
  setTandaStartDate: defineAction({
    description: "Changes the start date of an existing tanda. Organizer only (rank 3; treasurer, participant and guest are rejected). Current period, calendar, due dates and attendance recalculate from the new start date; payments are untouched.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaRank(acc, 3); requireTandaHousehold(acc, args.householdId);
      const parts = ymdParts(args.startDate);
      const dt = parts ? new Date(Date.UTC(parts.y, parts.m - 1, parts.d)) : null;
      if (!parts || !dt || dt.getUTCFullYear() !== parts.y || dt.getUTCMonth() !== parts.m - 1 || dt.getUTCDate() !== parts.d) throw new Error("La fecha de inicio no es válida.");
      const before = acc.tanda.startDate;
      if (before === args.startDate) return { ok: true };
      await db.update(schema.tandas).set({ startDate: args.startDate }).where(eq(schema.tandas.id, args.tandaId));
      await logActivity(ctx, args.householdId, "Fecha de inicio de la tanda cambiada", `Tanda ${args.tandaId} · ${acc.tanda.name} · de ${before} a ${args.startDate}`);
      await notifyTandaParticipants(ctx, args.householdId, args.tandaId, { type: "nuevo_integrante", title: `Fecha de inicio actualizada en ${acc.tanda.name}`, body: `El organizador movió la fecha de inicio de la tanda ${acc.tanda.name} al ${args.startDate}. El calendario, los vencimientos y el periodo actual se recalculan para todos los participantes.`, target: "tandas" }, ctx.user.id);
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  // Pasar mi número a otra persona (2026-12-17, decisión de Heriberto:
  // su n.º 3 de la Tanda Pati pasa a ser el segundo número de Rebeca,
  // tesorera con el n.º 5, sin aviso de salida ni etiqueta de
  // reemplazo). Alcance cerrado: SOLO el organizador (rango 3) pasa
  // SU PROPIA fila activa a una persona que ya participa con correo y
  // tiene menos de dos números. La fila cambia nombre/correo y queda
  // «participante» (la otra fila de la receptora conserva su rol, p.
  // ej. Tesorero); se preservan número/turno, pagos, comprobantes,
  // verificación, exención y saldos porque la fila es la misma. La
  // tarjeta simulada se limpia: era de quien pasa el número.
  // El organizador conserva verificar y administrar aunque ya no
  // tenga fila: su designación por perfil (organizerProfileId) manda
  // en tandaAccess/callerTandaRole sin fila; si la tanda no traía
  // designación, aquí se fija la suya. Si el organizador designado
  // es otra persona, se rechaza: quien pasa el número perdería la
  // administración al quedarse sin fila. Un organizador excluido por
  // votación sigue sin verificar: esto no abre esa puerta.
  transferTandaNumber: defineAction({
    description: "Transfers the organizer's own participant row (their number) to another person who already participates with an email and has fewer than two numbers, becoming that person's second number. Organizer only (rank 3; treasurer, participant and guest are rejected) and only their own active row. The row keeps its draw order, payments, proofs, verification and exemption; its role becomes participante and the receiver's other row keeps its role. The designated organizer keeps managing and verifying payments even with no row of their own.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), toParticipantId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaRank(acc, 3); requireTandaHousehold(acc, args.householdId);
      const td = acc.tanda;
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const src = parts.find(p => p.id === args.participantId);
      if (!src) throw new Error("Participante no encontrado en esta tanda.");
      const dst = parts.find(p => p.id === args.toParticipantId);
      if (!dst) throw new Error("La persona destino no participa en esta tanda.");
      const myEmail = ctx.user.email.trim().toLowerCase();
      const srcEmail = (src.email || "").trim().toLowerCase();
      // La fila del organizador nace del perfil y puede ir sin correo
      // (el perfil dueño no guarda correo): también es propia si es la
      // fila «organizador» y quien llama es el organizador designado
      // por perfil. Sin eso, el botón se veía y el servidor rechazaba.
      const isOwnRow = srcEmail !== ""
        ? srcEmail === myEmail
        : src.role === "organizador" && acc.profileId != null && td.organizerProfileId === acc.profileId;
      if (!isOwnRow) throw new Error("Solo puede pasar su propio número.");
      if ((src as unknown as { excluded?: number }).excluded === 1) throw new Error("Ese número está fuera de la tanda; no se puede pasar.");
      const dstEmail = (dst.email || "").trim().toLowerCase();
      if (!dstEmail) throw new Error("El número solo se puede pasar a una persona que ya participa con correo en esta tanda.");
      if (dstEmail === srcEmail) throw new Error("Ese número ya es de esa persona.");
      if ((dst as unknown as { excluded?: number }).excluded === 1) throw new Error("Esa persona está fuera de la tanda; no se le puede pasar el número.");
      const dstRows = parts.filter(p => (p.email || "").trim().toLowerCase() === dstEmail && (p as unknown as { excluded?: number }).excluded !== 1);
      if (dstRows.length >= 2) throw new Error("Esa persona ya tiene dos números en esta tanda.");
      // Sin fila propia, la administración y la verificación quedan en
      // la designación por perfil: debe ser la de quien pasa el número
      // (o fijarse aquí si la tanda no traía ninguna).
      if (acc.profileId == null) throw new Error("Para pasar su número y seguir administrando la tanda necesita un perfil en el hogar de la tanda.");
      if (td.organizerProfileId != null && td.organizerProfileId !== acc.profileId) throw new Error("El organizador designado de esta tanda es otra persona; al pasar su número perdería la administración.");
      if (td.organizerProfileId == null) {
        await db.update(schema.tandas).set({ organizerProfileId: acc.profileId }).where(eq(schema.tandas.id, args.tandaId));
      }
      await db.update(schema.tandaParticipants).set({ name: dst.name, email: dstEmail, role: "participante", cardLast4: null }).where(eq(schema.tandaParticipants.id, src.id));
      const num = (src as unknown as { drawOrder?: number | null }).drawOrder ?? null;
      await logActivity(ctx, args.householdId, "Número de tanda pasado a otra persona", `Tanda ${args.tandaId} · ${td.name}${num != null ? ` · n.º ${num}` : ""} · ahora de ${dst.name}`);
      await notifyTandaParticipants(ctx, args.householdId, args.tandaId, { type: "nuevo_integrante", title: num != null ? `El número ${num} ahora es de ${dst.name}` : `Un número ahora es de ${dst.name}`, body: `${dst.name} ahora tiene dos números en la tanda ${td.name}: pagará el doble en los periodos ajenos y recibirá el fondo dos veces. Los pagos ya registrados de ese número se conservan.`, target: "tandas" }, ctx.user.id);
      ctx.invalidateQueries(); return { ok: true, id: src.id };
    },
  }),
  removeTandaParticipant: defineAction({ description: "Removes a participant from a tanda (organizer only). Since 2026-11-28 the row is NOT deleted: the participant is marked out (same flag as a voted exclusion) so their verified payments stay counted, no fine/vote/delivery/fund-entry/invitation row is orphaned, and their turn stays 'por asignar' until the Organizer picks a replacement or reassigns it — same as an exclusion. D3 lock: someone who already received their turn cannot be removed. Pending invitations for that email are cancelled.", request: z.object({ id: z.number() }), response: okRes, async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const prows = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.id,args.id)); const pr = prows[0]; if (!pr) throw new Error("Participante no encontrado"); const acc = await tandaAccess(ctx, pr.tandaId); requireTandaRank(acc, 3);
    // Ya fuera: no hay nada que quitar (la exclusión por voto y la quita
    // del Organizador comparten la marca; un segundo intento es error).
    if ((pr as unknown as { excluded?: number }).excluded === 1) throw new Error("Ese participante ya está fuera de la tanda.");
    const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, pr.tandaId)); const td = tdRows[0];
    // D3 (mismo candado que la exclusión por voto, 2026-11-26): quien ya
    // recibió su turno ya no se puede quitar — el dinero ya se entregó.
    // Vale la fecha del turno vencida o la entrega confirmada por
    // cualquiera de los dos lados.
    const drawOrder = (pr as unknown as { drawOrder?: number | null }).drawOrder ?? null;
    const nowD = new Date(); const todayS = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
    let alreadyReceived = false;
    if (td && drawOrder != null) {
      const dueDate = addDays(td.startDate, (td.cadenceDays || 15) * (drawOrder - 1));
      if (dueDate < todayS) alreadyReceived = true;
      const dels = await db.select().from(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.tandaId, pr.tandaId));
      if (dels.some((d) => d.quincenaIndex === drawOrder - 1 && d.receiverId === pr.id && (d.organizerConfirmed === 1 || d.receiverConfirmed === 1))) alreadyReceived = true;
    }
    if (alreadyReceived) throw new Error("Ese participante ya recibió su turno; ya no se puede quitar de la tanda.");
    // La fila NO se borra (defectos #136-3/4/5/7, 2026-11-27): borrarla se
    // llevaba los pagos verificados sin dejar registro, dejaba huérfanas
    // la multa, el voto, la entrega, el apunte de fondo y la invitación,
    // y perdía el turno sin recuperación. Se marca fuera como un
    // excluido: los pagos se conservan y siguen contando en lo aportado,
    // el turno queda «por asignar» y el reemplazo o la reasignación ya
    // existentes lo cubren; el bote no se recalcula, igual que en la
    // exclusión. El Organizador puede quitarse a sí mismo: su turno se
    // conserva igual y sigue administrando la tanda como administrador
    // del hogar (si no fuera admin del hogar, perdería el acceso como
    // cualquier excluido y el admin del hogar seguiría administrando).
    await db.update(schema.tandaParticipants).set({ excluded: 1 }).where(eq(schema.tandaParticipants.id, args.id));
    await logActivity(ctx, pr.householdId, "Participante quitado de la tanda por el Organizador", `Tanda ${pr.tandaId} · ${pr.name}`);
    // Aviso a todos (defecto #136-6): mismo tipo que la exclusión, con
    // el texto de quién salió y qué pasa con su turno. Quien salió no lo
    // recibe (notifyTandaParticipants salta a los excluidos), igual que
    // en la exclusión por voto.
    const turnText = td && drawOrder != null ? `Su turno era el n.º ${drawOrder} (${addDays(td.startDate, (td.cadenceDays || 15) * (drawOrder - 1))}) y queda por asignar: el Organizador elegirá un reemplazo o reasignará el turno a un participante activo.` : "Su turno queda por asignar: el Organizador elegirá un reemplazo o reasignará el turno a un participante activo.";
    await notifyTandaParticipants(ctx, pr.householdId, pr.tandaId, { type: "exclusion_tanda", title: `${pr.name} salió de la tanda`, body: `${pr.name} salió de la tanda ${td?.name ?? ""} por decisión del Organizador. ${turnText}`, target: "tandas" });
    // Las invitaciones pendientes de esa persona se cancelan y sus
    // enlaces dejan de funcionar: si aceptara después, reutilizaría su
    // fila (excluida) y seguiría sin acceso. La invitación ya aceptada
    // queda como registro histórico.
    const invs = await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.tandaId, pr.tandaId));
    for (const iv of invs) {
      if (iv.status === "pending" && pr.email && (iv.email || "").trim().toLowerCase() === pr.email.trim().toLowerCase()) {
        await db.update(schema.tandaInvitations).set({ status: "cancelled" }).where(eq(schema.tandaInvitations.id, iv.id));
        await markTokensForInvitation(db, null, iv.id, "revoked");
      }
    }
    ctx.invalidateQueries(); return {ok:true}; } }),
  setParticipantCard: defineAction({
    description: "Registers, corrects or removes a participant's SIMULATED card last-4-digits only. The full number never leaves the phone: the client validates it with Luhn and sends only the last 4. cardLast4 null removes it.",
    request: z.object({ id: z.number(), cardLast4: z.string().regex(/^\d{4}$/, "Deben ser exactamente los últimos 4 dígitos").nullable() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> { const db = ctx.db; const prows = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.id, args.id)); const pr = prows[0]; if (!pr) throw new Error("Participante no encontrado"); const acc = await tandaAccess(ctx, pr.tandaId); const isOwner = acc.participantIds.includes(args.id); const isRemoval = args.cardLast4 == null;
      // Poner o corregir dígitos: SOLO el dueño de la fila (D6, propuesta
      // del diseño 2026-11-26 — el Organizador ya no anota dígitos ajenos
      // sin consentimiento; al crear al participante sí puede anotarlos).
      // Quitar: el dueño o el Organizador / administrador del hogar.
      if (isRemoval) { if (!acc.isAdmin && acc.rank < 3 && !isOwner) throw new Error("No tiene permiso para esta acción."); }
      else if (!isOwner) throw new Error("Solo el propio participante registra su tarjeta simulada.");
      await db.update(schema.tandaParticipants).set({ cardLast4: args.cardLast4 }).where(eq(schema.tandaParticipants.id, args.id));
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, pr.tandaId));
      await logActivity(ctx, pr.householdId, isRemoval ? "Tarjeta simulada retirada" : "Tarjeta simulada registrada", `${pr.name} · ${tdRows[0]?.name ?? ""} · por ${isOwner ? pr.name : "el Organizador"}`);
      ctx.invalidateQueries(); return { ok: true, id: args.id }; },
  }),

  drawTanda: defineAction({
    description: "Runs the sorteo and assigns each participant a number 1..N. Mode 'random' is pure chance; mode 'weighted' favors reliable participants using their real payment history in this space: on-time payment rate, how early they pay, and seniority with the organizer. The chosen mode is saved on the tanda.",
    request: z.object({ tandaId: z.number(), mode: z.enum(["random","weighted"]).optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaRank(acc, 3);
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0]; if (!td) throw new Error("Tanda no encontrada");
      // Tandas creadas antes de este arreglo no tienen la fila del
      // organizador: se agrega aquí (si hay hueco) para que el sorteo
      // pueda correr sin pedirle nada al organizador.
      const parts = await ensureOrganizerParticipant(db, td);
      // Exclusión antes del sorteo (D8, regla fija 2026-11-26): el excluido
      // no entra al sorteo; la tanda se sortea solo con los activos y el
      // número de participantes se ajusta al número sorteable (10 creados
      // y 1 fuera → 9 números y 9 turnos).
      const drawable = parts.filter(p => (p as unknown as { excluded?: number }).excluded !== 1);
      const drawCount = drawable.length;
      if (drawCount < 2) throw new Error("Se necesitan al menos 2 participantes para el sorteo.");
      if ((td as unknown as { turnsLocked?: number }).turnsLocked === 1) throw new Error("Los turnos ya están fijados. El sorteo no se puede repetir.");
      const mode = args.mode || td.drawMode || "random";
      let orderedParts: typeof parts;
      if (mode === "weighted") {
        // Puntaje real desde el historial de pagos de TODO el espacio, por nombre.
        const allParts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.householdId, td.householdId));
        const allPays = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.householdId, td.householdId));
        const allTandas = await db.select().from(schema.tandas).where(eq(schema.tandas.householdId, td.householdId));
        const nowD = new Date(); const todayS = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
        const addD = (iso:string, days:number) => { const [y=2026,mo=1,d=1]=iso.split("-").map(Number); const dt=new Date(y,(mo||1)-1,(d||1)+days); return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`; };
        const dDiff = (a:string, b:string) => { const [ay=2026,am=1,ad=1]=a.split("-").map(Number); const [by=2026,bm=1,bd=1]=b.split("-").map(Number); return Math.round((new Date(ay,(am||1)-1,ad||1).getTime()-new Date(by,(bm||1)-1,bd||1).getTime())/86400000); };
        const scoreFor = (name:string) => {
          const key = name.trim().toLowerCase();
          const mine = allParts.filter(x=>x.name.trim().toLowerCase()===key);
          const ids = new Set(mine.map(x=>x.id));
          const pays = allPays.filter(x=>ids.has(x.participantId));
          let due = 0; let paid = 0; let onTime = 0;
          for (const t2 of allTandas) { const cad = t2.cadenceDays || 15; for (let i=0;i<t2.participantCount;i++) { if (addD(t2.startDate, i*cad) <= todayS) due += mine.filter(x=>x.tandaId===t2.id).length; } }
          for (const pay of pays) { if (pay.status!=="paid") continue; paid++; const t2 = allTandas.find(x=>x.id===pay.tandaId); if (t2 && pay.paidDate && dDiff(addD(t2.startDate,(t2.cadenceDays||15)*pay.quincenaIndex), pay.paidDate) >= 0) onTime++; }
          const joined = mine.map(x=>x.joinedDate).filter((d): d is string => !!d).sort();
          const seniority = joined[0] ? Math.max(0, dDiff(todayS, joined[0])) : 0;
          const base = due===0 ? 70 : (paid/Math.max(1,due))*70;
          return Math.max(5, Math.min(100, Math.round(base + (paid>0 ? (onTime/paid)*20 : 10) + Math.min(10, seniority/3))));
        };
        // Muestreo ponderado sin reemplazo (Efraimidis–Spirakis): mayor puntaje = más probabilidad de número temprano.
        orderedParts = drawable.map(p=>({ p, key: Math.pow(Math.random(), 1/Math.max(5, scoreFor(p.name))) })).sort((a,b)=>b.key-a.key).map(x=>x.p);
      } else {
        const shuffled = [...drawable];
        for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const tmp = shuffled[i]!; shuffled[i] = shuffled[j]!; shuffled[j] = tmp; }
        orderedParts = shuffled;
      }
      // Números fijos elegibles (2026-11-26): los que el Organizador fijó
      // antes del sorteo se asignan tal cual; los demás se ordenan como
      // hoy (azar o ponderado) y reciben los números libres en ese orden.
      // El espacio de números es 1..slotCount, los CUPOS de la tanda, no
      // 1..drawCount (los presentes): con 2 de 6 presentes y fijos 3 y 5,
      // el sorteo asigna 3 y 5 y los números 1, 2, 4 y 6 quedan «Pendiente
      // de sorteo» hasta que alguien acepte (regla verificada 5c0801b
      // 46/0). Excepción D8: si hay excluidos, la tanda se achica a los
      // sorteables (drawCount) y el espacio es 1..drawCount — si no, un
      // fijo mayor que drawCount dejaría un hueco sin turno al achicarse
      // participantCount. Si no hay Tesorero asignado, solo el
      // Organizador queda fijo y el sorteo no se bloquea.
      // slotCount: cupos finales del sorteo (D8-consciente).
      const slotCount = drawCount !== parts.length ? drawCount : td.participantCount;
      const fixedAll = await readFixedDrawOrders(db, td.householdId);
      const fixedHere = new Map<number, number>();
      for (const p of drawable) {
        const n = fixedAll.get(p.id);
        if (n == null) continue;
        const role = await resolvedParticipantRole(db, td, p);
        if (role !== "organizador" && role !== "tesorero") throw new Error(`El número fijo de ${p.name} ya no aplica: ya no es Organizador ni Tesorero. Quítelo antes de sortear.`);
        if (n < 1 || n > slotCount) throw new Error(`El número fijo de ${p.name} está fuera de rango (1 a ${slotCount}).`);
        if ([...fixedHere.values()].includes(n)) throw new Error(`El n.º ${n} está fijo para dos participantes.`);
        fixedHere.set(p.id, n);
      }
      const freeNumbers: number[] = [];
      for (let i = 1; i <= slotCount; i++) if (![...fixedHere.values()].includes(i)) freeNumbers.push(i);
      const rest = orderedParts.filter(x => !fixedHere.has(x.id));
      for (const [pid, n] of fixedHere) { await db.update(schema.tandaParticipants).set({ drawOrder: n }).where(eq(schema.tandaParticipants.id, pid)); }
      for (let idx = 0; idx < rest.length; idx++) { const part = rest[idx]; const n = freeNumbers[idx]; if (part && n != null) await db.update(schema.tandaParticipants).set({ drawOrder: n }).where(eq(schema.tandaParticipants.id, part.id)); }
      await db.update(schema.tandas).set({ drawMode: mode, turnsLocked: 1, ...(drawCount !== parts.length ? { participantCount: drawCount } : {}) }).where(eq(schema.tandas.id, args.tandaId));
      ctx.invalidateQueries(); return { ok: true, id: args.tandaId };
    },
  }),

  setTandaPayment: defineAction({
    description: "Registers a participant's payment for one period. CANDADO (2026-11-26): marking paid REQUIRES the deposit/transfer proof photo — without proof only pending/late are allowed, so a payment closes only through (guest sends proof → Organizador or Tesorero reviews it). A paid payment stays unverified (shown as 'En revisión') until verified. When a proof is uploaded, the organizer (owner of the tanda) gets a bell notification with the amount read from the proof and whether it matches the tanda amount. No real charge is made.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), alsoParticipantIds: z.array(z.number().int().positive()).max(3).optional(), quincenaIndex: z.number().int().min(0), status: z.enum(["paid","pending","late"]), paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), readAmount: z.number().nullable().optional(), accountId: z.number().int().positive().nullable().optional(), proof: z.object({ dataBase64: z.string(), mimeType: z.string() }).optional(), proofs: z.array(z.object({ dataBase64: z.string(), mimeType: z.string(), readAmount: z.number().nullable().optional() })).max(3).optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      // Comprobante compartido (2026-12-15): un registro cubre dos
      // números (participantId + alsoParticipantIds) con la misma foto.
      const coveredIds = [...new Set([args.participantId, ...(args.alsoParticipantIds ?? [])])];
      // Su propio pago lo marca el participante; el pago de otro solo lo
      // registra el tesorero, el suplente, el organizador o el administrador.
      // En el registro compartido quien registra debe ser dueño de TODAS
      // las filas cubiertas o tener rango >= 2: un participante común no
      // registra el pago de otro ni disfrazado de compartido. Así el caso
      // de Rebeca (tesorera) cubriendo su número y el de Heriberto con un
      // comprobante funciona, y el de la persona con dos números también.
      if (!acc.isAdmin && acc.rank < 2 && !coveredIds.every(id => acc.participantIds.includes(id))) throw new Error("No tiene permiso para esta acción.");
      // La cuenta elegida se valida ANTES de subir el comprobante: si no
      // vale, el pago no se guarda y no se sube nada.
      if (args.accountId != null) await resolveTandaPaymentAccount(db, ctx.user.id, ctx.user.email, args.accountId);
      // Regla «pagas 5, recibes 5» (2026-12-11): en su propio periodo el
      // receptor NO paga — el servidor es el candado, no solo el cliente.
      // Se rechaza ANTES de subir el comprobante. Si ya existe un pago
      // PAGADO del receptor en ese periodo es historia (Periodo 1 de
      // Tanda Saul) y se permite actualizarlo (re-subir el comprobante).
      const payParts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const payExtras = await readParticipantExtras(db, args.householdId);
      const rows = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId, args.tandaId));
      for (const cid of coveredIds) {
        if (!payParts.some(p => p.id === cid)) throw new Error("Participante no encontrado en esta tanda.");
      }
      // Exención por fila: si una fila cubierta es la receptora del
      // periodo, el registro completo se rechaza nombrando el número (en
      // su turno propio solo debe la otra cuota: un pago de una cuota).
      const receiverId = receiverIdOfPeriod(payParts, payExtras, args.quincenaIndex);
      for (const cid of coveredIds) {
        const existing = rows.find(r=>r.participantId===cid && r.quincenaIndex===args.quincenaIndex);
        if (receiverId === cid && existing?.status !== "paid") {
          if (coveredIds.length > 1) {
            const row = payParts.find(p => p.id === cid);
            throw new Error(`En su turno no paga: el n.º ${row?.drawOrder ?? "?"} recibe en este periodo. Registre solo el número que debe.`);
          }
          throw new Error(`En su turno no paga: en este periodo usted recibe $${Math.round(acc.tanda.amountPerQuincena*Math.max(0, acc.tanda.participantCount-1)*100)/100}.`);
        }
      }
      // Candado de pago (2026-11-26): pagado exige comprobante. Sin foto
      // solo se puede dejar pendiente o atrasado; el botón «Marcar pagado
      // sin comprobante» ya no existe en la pantalla.
      // Comprobantes (hasta 3 fotos, 2026-12-02): la lista nueva manda;
      // sin ella, el comprobante único de antes sigue valiendo. Cada foto
      // se sube con la misma validación de antes (storeTandaProof).
      const proofList = args.proofs !== undefined
        ? args.proofs.map(p => ({ dataBase64: p.dataBase64, mimeType: p.mimeType, readAmount: p.readAmount ?? null }))
        : (args.proof ? [{ dataBase64: args.proof.dataBase64, mimeType: args.proof.mimeType, readAmount: args.readAmount ?? null }] : []);
      if (proofList.length > 3) throw new Error("Máximo 3 comprobantes por pago.");
      if (args.status === "paid" && proofList.length === 0) throw new Error("El pago requiere el comprobante.");
      const proofKeys: string[] = [];
      for (const p of proofList) proofKeys.push(await storeTandaProof(ctx, args.householdId, p));
      const today = new Date(); const todayStr = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
      // Fecha de pago leída del comprobante (opcional): si viene y es válida
      // se guarda; si no, se conserva la anterior o se usa hoy.
      const paidDateArg = args.paidDate && !Number.isNaN(new Date(args.paidDate + "T00:00:00").getTime()) ? args.paidDate : null;
      const status = proofKeys.length > 0 ? "paid" as const : args.status;
      // Importes leídos de cada foto (opcional): la suma es lo que se usa
      // para el aviso al organizador y para la comparación en la pantalla
      // de verificación; si alguna foto no se leyó, la suma queda
      // desconocida (null).
      const proofReadAmounts: (number | null)[] = proofList.map(p => (typeof p.readAmount === "number" && Number.isFinite(p.readAmount) && p.readAmount > 0 ? p.readAmount : null));
      const proofSum: number | null = proofKeys.length > 0 && proofReadAmounts.every(a => a != null) ? Math.round(proofReadAmounts.reduce((s, a) => s + (a ?? 0), 0) * 100) / 100 : null;
      // Un pago por fila cubierta, todos con la misma foto y «En
      // revisión». proof_amount guarda el importe leído COMPLETO en cada
      // pago (es lo que dice el comprobante; no se parte ni se inventa un
      // reparto): la comparación contra el doble se hace en pantalla y
      // en el aviso al organizador.
      const paymentIds: number[] = [];
      const existingById = new Map<number, typeof rows[number]>();
      for (const cid of coveredIds) {
        const existing = rows.find(r=>r.participantId===cid && r.quincenaIndex===args.quincenaIndex);
        if (existing) existingById.set(cid, existing);
        let pid: number | undefined;
        if (existing) { await db.update(schema.tandaPayments).set({ status, paidDate: status==="paid"? (paidDateArg ?? existing.paidDate ?? todayStr) : null, ...(proofKeys.length>0?{ proofBlobKey: proofKeys[0], verified: 0 }:{}), ...(status==="pending"?{ verified: 0 }:{}) }).where(eq(schema.tandaPayments.id, existing.id)); pid = existing.id; }
        else { const [r] = await db.insert(schema.tandaPayments).values({ householdId: args.householdId, tandaId: args.tandaId, participantId: cid, quincenaIndex: args.quincenaIndex, status, paidDate: status==="paid"? (paidDateArg ?? todayStr) : null, proofBlobKey: proofKeys[0] ?? null, verified: 0 }).returning({ id: schema.tandaPayments.id }); pid = r?.id; }
        if (pid != null) paymentIds.push(pid);
      }
      const paymentId = paymentIds[0];
      if (proofKeys.length > 0) {
        // Guardar la suma leída para la comparación en la verificación
        // (igual que antes con el importe único) y el detalle por foto.
        // SQL directo y tolerante: la columna proof_amount existe solo si
        // ya se corrió supabase/add-tanda-proof-amount.sql y la tabla
        // tanda_payment_proofs solo si ya se corrió
        // supabase/add-tanda-payment-proofs.sql; sin ellas el pago sigue
        // y el aviso lleva la suma en el texto.
        for (const pid of paymentIds) {
          if (proofSum != null) { try { await db.execute(sql`UPDATE tanda_payments SET proof_amount = ${proofSum} WHERE id = ${pid}`); } catch { /* columna aún no creada */ } }
          try {
            await db.execute(sql`DELETE FROM tanda_payment_proofs WHERE tanda_payment_id = ${pid}`);
            for (let i = 0; i < proofKeys.length; i++) {
              await db.execute(sql`INSERT INTO tanda_payment_proofs (tanda_payment_id, blob_key, amount, position) VALUES (${pid}, ${proofKeys[i]!}, ${proofReadAmounts[i] ?? null}, ${i})`);
            }
          } catch { /* tabla aún no creada */ }
        }
        // Avisar solo al dueño de la tanda para que valide el pago. Nunca
        // bloquea el pago: cualquier fallo se traga para que el pago siga.
        try {
          const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
          const payerName = parts.find(p=>p.id===args.participantId)?.name ?? "Un participante";
          const [sy = 2026, sm = 1, sd = 1] = acc.tanda.startDate.split("-").map(Number);
          const dt = new Date(sy, (sm||1)-1, (sd||1) + args.quincenaIndex * (acc.tanda.cadenceDays || 15));
          const periodDate = `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`;
          await notifyTandaOrganizer(db, { householdId: args.householdId, organizerProfileId: acc.tanda.organizerProfileId ?? null, payerName: coveredIds.length > 1 ? `${payerName} (${coveredIds.length} números)` : payerName, tandaName: acc.tanda.name, quincenaIndex: args.quincenaIndex, quincenaDate: periodDate, readAmount: proofSum, tandaAmount: Math.round(acc.tanda.amountPerQuincena * coveredIds.length * 100) / 100, excludeUserId: ctx.user.id });
        } catch { /* el aviso nunca bloquea el pago */ }
      }
      // Descuento desde una cuenta elegida (2026-12-02): crea, actualiza o
      // elimina el movimiento ligado al pago, según el pago guardado. Sin
      // la columna movement_id no se crea nada (el pago se guarda como hoy).
      for (let i = 0; i < paymentIds.length; i++) {
        const cid = coveredIds[i]!;
        await syncTandaPaymentMovement(ctx, { tanda: acc.tanda, paymentId: paymentIds[i]!, status, paidDate: status === "paid" ? (paidDateArg ?? existingById.get(cid)?.paidDate ?? todayStr) : null, accountId: args.accountId, userId: ctx.user.id, userEmail: ctx.user.email, ...(coveredIds.length > 1 ? { amountOverride: acc.tanda.amountPerQuincena } : {}) });
      }
      ctx.invalidateQueries(); return { ok: true, id: paymentId };
    },
  }),
  // ---- Pago de tanda con Mercado Pago (Checkout Pro, API de Orders,
  // PRUEBA) ----
  // El integrante paga su turno en el checkout y el dinero cae en la
  // cuenta del organizador (la que posee el Access Token de prueba). La
  // orden se crea con el importe exacto del pago de la tanda; el pago
  // solo se marca pagado después de leer en Mercado Pago que está
  // aprobado (aquí o por el webhook). Sin la clave de prueba en el
  // despliegue, devuelve un error claro y la app sigue funcionando.
  createMercadoPagoOrder: defineAction({
    description: "Crea una orden de pago en Mercado Pago (Checkout Pro, API de Orders, PRUEBA) para un pago de tanda pendiente: el integrante paga su turno en el checkout y el dinero cae en la cuenta del organizador. Solo quien paga o el organizador pueden crearla. Sin la clave de prueba en el despliegue devuelve un error claro.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), quincenaIndex: z.number().int().min(0) }),
    response: z.object({ ok: z.literal(true), orderId: z.string(), checkoutUrl: z.string(), amount: z.number(), externalReference: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; orderId: string; checkoutUrl: string; amount: number; externalReference: string }> {
      await rateLimit("createMercadoPagoOrder", 10, 60_000);
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      // Su propio pago lo crea el participante; el de otro solo el
      // organizador o el administrador del hogar.
      if (!acc.isAdmin && acc.rank < 3 && !acc.participantIds.includes(args.participantId)) throw new Error("No tiene permiso para esta acción.");
      const td = acc.tanda;
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const part = parts.find((p) => p.id === args.participantId);
      if (!part) throw new Error("Participante no encontrado en esta tanda.");
      const pays = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId, args.tandaId));
      const mine = pays.find((r) => r.participantId === args.participantId && r.quincenaIndex === args.quincenaIndex);
      if (mine?.status === "paid") throw new Error("Ese pago ya está registrado como pagado.");
      // Regla «pagas 5, recibes 5» (2026-12-11): en su propio periodo el
      // receptor NO paga; tampoco por Mercado Pago.
      const mpExtras = await readParticipantExtras(db, args.householdId);
      if (receiverIdOfPeriod(parts, mpExtras, args.quincenaIndex) === args.participantId) throw new Error("En su turno no paga: en este periodo usted recibe.");
      const amount = td.amountPerQuincena;
      if (!(amount > 0)) throw new Error("La tanda no tiene un importe de pago válido.");
      const token = requireMpToken();
      const payerEmail = (part.email || "").trim() || ctx.user.email;
      const externalReference = mpExternalReference(args.tandaId, args.quincenaIndex, ctx.user.id);
      const { orderId, checkoutUrl } = await mpCreateOrder(token, { amount, externalReference, title: `Tanda ${td.name} ronda ${args.quincenaIndex + 1}`, payerEmail });
      // Guardar la orden en el pago (tolerante, como proof_amount): el
      // organizador la necesita para verificar el pago desde su propio
      // teléfono, donde no existe el localStorage del invitado que pagó.
      // Sin la columna (supabase/add-tanda-mp-order-id.sql aún no corrido)
      // se ignora y el flujo sigue con el localStorage del que paga.
      try {
        if (mine) {
          await db.execute(sql`UPDATE tanda_payments SET mp_order_id = ${orderId} WHERE id = ${mine.id}`);
        } else {
          await db.execute(sql`INSERT INTO tanda_payments (household_id, tanda_id, participant_id, quincena_index, status, mp_order_id) VALUES (${args.householdId}, ${args.tandaId}, ${args.participantId}, ${args.quincenaIndex}, 'pending', ${orderId})`);
        }
      } catch { /* columna aún no creada */ }
      return { ok: true, orderId, checkoutUrl, amount, externalReference };
    },
  }),
  checkMercadoPagoOrder: defineAction({
    description: "Consulta en Mercado Pago el estado de una orden creada para un pago de tanda y, solo si el pago está aprobado y el importe coincide con el de la tanda, marca ese pago como pagado (el organizador aún lo verifica). Es el respaldo cuando el webhook no llegó.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), quincenaIndex: z.number().int().min(0), orderId: z.string().min(1) }),
    response: z.object({ ok: z.literal(true), status: z.string(), paid: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; status: string; paid: boolean }> {
      await rateLimit("checkMercadoPagoOrder", 10, 60_000);
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      // Solo el lado del organizador verifica un pago en Mercado Pago
      // (mismo criterio que verifyTandaPayment): el invitado no debe ver
      // «Verificar pago» ni poder marcar su propio pago como aprobado
      // consultando Mercado Pago; el organizador verifica el pago.
      requireTandaRank(acc, 2);
      const token = requireMpToken();
      const order = await mpGetOrder(token, args.orderId);
      // La orden debe ser la de este pago de tanda (misma tanda y mismo
      // periodo); si no, no se marca nada.
      const ref = parseMpExternalReference(order.externalReference ?? "");
      if (!ref || ref.tandaId !== args.tandaId || ref.quincenaIndex !== args.quincenaIndex) throw new Error("Esa orden no corresponde a este pago.");
      if (!order.approved) return { ok: true, status: order.status, paid: false };
      const res = await mpMarkPaidFromReference({
        tandaId: args.tandaId,
        quincenaIndex: args.quincenaIndex,
        participantId: args.participantId,
        payerEmail: order.payerEmail ?? order.approved.payerEmail,
        payerUserId: ref.userId,
        paidDate: order.approved.paidDate,
        approvedAmount: order.approved.amount,
      });
      if (res.marked) await logActivity(ctx, args.householdId, "Pago de tanda por Mercado Pago", `Tanda ${args.tandaId} · periodo ${args.quincenaIndex + 1}`);
      return { ok: true, status: order.status, paid: res.marked || res.reason === "already_paid" };
    },
  }),
  verifyTandaPayment: defineAction({
    description: "Organizador or Tesorero verifies (or removes verification of) a tanda payment after reviewing its proof photo. CANDADO (2026-11-26): verifying requires an existing payment WITH proof — it never creates a payment out of nothing — and only Organizador and Tesorero verify; the Suplente cannot. verified=1 marks the payment as verified in the interface.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), alsoParticipantIds: z.array(z.number().int().positive()).max(3).optional(), quincenaIndex: z.number().int().min(0), verified: z.boolean() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      // Candado de pago (2026-11-26): solo Organizador y Tesorero por rol
      // resuelto — el Suplente tiene rango 2 pero no verifica.
      requireTandaVerifier(await callerTandaRole(ctx, acc));
      // Comprobante compartido (2026-12-15): la verificación agrupada
      // verifica (o retira) de una vez los pagos de los dos números que
      // comparten foto. Sin alsoParticipantIds, el comportamiento es el
      // de siempre, pago por pago.
      const coveredIds = [...new Set([args.participantId, ...(args.alsoParticipantIds ?? [])])];
      const rows = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId, args.tandaId));
      const today = new Date(); const todayStr = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
      const targets: { participantId: number; pay: typeof rows[number] }[] = [];
      for (const cid of coveredIds) {
        const mine = rows.find(r=>r.participantId===cid && r.quincenaIndex===args.quincenaIndex);
        // Candado de pago (2026-11-26): verificar exige un pago existente
        // CON comprobante. Sin fila no hay nada que verificar y sin foto no
        // se verifica: nunca se inventa un pago pagado+verificado.
        if (!mine) {
          if (!args.verified) throw new Error("Ese pago aún no ha sido registrado.");
          throw new Error("Ese pago no tiene comprobante para verificar.");
        }
        if (args.verified && !mine.proofBlobKey) throw new Error("Ese pago no tiene comprobante para verificar.");
        targets.push({ participantId: cid, pay: mine });
      }
      // Regla «pagas 5, recibes 5» (2026-12-11): no se verifica el pago del
      // receptor en su propio periodo, salvo historia ya cerrada (periodo
      // vencido, como el Periodo 1 de Tanda Saul). Retirar la verificación
      // siempre se permite.
      if (args.verified) {
        const vParts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
        const vExtras = await readParticipantExtras(db, args.householdId);
        const receiverId = receiverIdOfPeriod(vParts, vExtras, args.quincenaIndex);
        if (receiverId != null && coveredIds.includes(receiverId)) {
          const due = dueDateOf(acc.tanda.startDate, acc.tanda.cadenceDays || 15, args.quincenaIndex);
          if (due >= todayStr) throw new Error("En su turno no paga: ese pago no debió registrarse.");
        }
      }
      for (const { participantId: cid, pay: mine } of targets) {
        await db.update(schema.tandaPayments).set({ verified: args.verified?1:0, ...(args.verified?{ status: "paid" as const, paidDate: mine.paidDate || todayStr }:{}) }).where(eq(schema.tandaPayments.id, mine.id));
        // Quién verificó y cuándo (columnas verified_by_profile_id /
        // verified_at, supabase/add-tanda-payment-verified-by.sql): se
        // escribe con SQL directo, como las demás columnas de tandas
        // fuera del esquema Drizzle. Si las columnas aún no existen (el
        // SQL va antes del despliegue), la verificación sigue valiendo y
        // la tarjeta muestra «Verificado por: No registrado».
        try { await db.execute(sql`UPDATE tanda_payments SET verified_by_profile_id = ${args.verified ? acc.profileId : null}, verified_at = ${args.verified ? todayStr : null} WHERE id = ${mine.id}`); } catch { /* columnas aún no creadas */ }
        // Aviso de autorización sin lectura del comprobante (#134,
        // 2026-11-27): si el pago se verifica con foto pero el lector no
        // extrajo el importe (proof_amount null), se avisa a quien subió
        // el comprobante y al organizador, y queda como registro en la
        // tanda. Nunca bloquea la verificación. La columna proof_amount
        // existe solo si ya se corrió supabase/add-tanda-proof-amount.sql:
        // si no se puede leer, no se crea el aviso (sin falsos positivos).
        // En la verificación agrupada el aviso va una sola vez, por el
        // primer pago: los dos comparten foto e importe leído.
        if (args.verified && cid === coveredIds[0]) {
          try {
            let proofAmount: number | null = null;
            let proofAmountKnown = false;
            try {
              const pr = (await db.execute(sql`SELECT proof_amount FROM tanda_payments WHERE id = ${mine.id}`)) as unknown as { rows?: { proof_amount?: number | null }[] } | { proof_amount?: number | null }[];
              const prRows = Array.isArray(pr) ? pr : (pr.rows ?? []);
              const v = prRows[0]?.proof_amount;
              proofAmountKnown = true;
              if (typeof v === "number") proofAmount = v;
            } catch { /* columna aún no creada */ }
            if (mine.proofBlobKey && proofAmountKnown && proofAmount == null) {
              const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
              const payer = parts.find((p) => p.id === cid);
              const payerEmail = (payer?.email || "").trim().toLowerCase();
              const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, args.householdId));
              let payerUserId: string | null = null;
              if (payerEmail) payerUserId = profs.find((pr) => (pr.email || "").trim().toLowerCase() === payerEmail)?.userId ?? (await findUserIdByEmail(db, payerEmail));
              const verifier = profs.find((pr) => pr.id === acc.profileId);
              const verifierName = verifier ? `${verifier.name} ${verifier.lastName || ""}`.trim() : "El organizador o el tesorero";
              const [sy = 2026, sm = 1, sd = 1] = acc.tanda.startDate.split("-").map(Number);
              const pdt = new Date(sy, (sm || 1) - 1, (sd || 1) + args.quincenaIndex * (acc.tanda.cadenceDays || 15));
              const periodDate = `${pdt.getFullYear()}-${String(pdt.getMonth() + 1).padStart(2, "0")}-${String(pdt.getDate()).padStart(2, "0")}`;
              await notifyTandaNoReadAuthorization(db, { householdId: args.householdId, organizerProfileId: acc.tanda.organizerProfileId ?? null, payerUserId, payerName: payer?.name ?? "Un participante", tandaName: acc.tanda.name, quincenaIndex: args.quincenaIndex, quincenaDate: periodDate, verifierName });
            }
          } catch { /* el aviso nunca bloquea la verificación */ }
        }
      }
      await logActivity(ctx, args.householdId, args.verified?"Pago de tanda verificado":"Verificación de pago retirada", `Tanda ${args.tandaId} · periodo ${args.quincenaIndex+1}${coveredIds.length > 1 ? ` · ${coveredIds.length} números` : ""}`); ctx.invalidateQueries(); return { ok: true, id: targets[0]?.pay.id };
    },
  }),
  createTandaInvitation: defineAction({
    description: "Invites someone by email to a specific tanda and sends the invite email with a direct link (single-use token, 7 days). Invitees can view the tanda, its participants and its calendar in the application. Reuses an existing pending invitation instead of erroring.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), email: z.string().email(), invitedName: z.string().optional() }),
    response: z.object({ ok: z.literal(true), id: z.number().optional(), reused: z.boolean(), emailSent: z.boolean(), emailConfigured: z.boolean(), inviteUrl: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; id?: number; reused: boolean; emailSent: boolean; emailConfigured: boolean; inviteUrl: string }> {
      await rateLimit("createTandaInvitation", 30, 60_000);
      const db = ctx.db;
      const email = args.email.trim().toLowerCase();
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaRank(acc, 3);
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); if (!tdRows[0]) throw new Error("Tanda no encontrada");
      const tandaName = tdRows[0].name;
      const mail = {
        subject: `Invitación para participar en la tanda ${tandaName} en SyncFinanzas`,
        heading: `Usted fue invitado a participar en la tanda ${tandaName}`,
        bodyHtml: `<p>Usted recibió una invitación para participar en la tanda <b>${tandaName}</b> en SyncFinanzas.</p><p>Al aceptar, se incorporará como participante visible para todos, con el calendario de entregas, los comprobantes verificados y la calificación del organizador.</p>`,
        bodyText: `Usted recibió una invitación para participar en la tanda ${tandaName} en SyncFinanzas. Al aceptar, se incorporará como participante visible para todos.`,
      };
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      if (parts.some(p=>(p.email||"").toLowerCase()===email)) throw new Error("Esa persona ya participa en esta tanda.");
      const existing = await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.tandaId, args.tandaId));
      const pending = existing.find(i=>i.email.toLowerCase()===email && i.status==="pending");
      if (pending) {
        const sent = await sendInviteForToken(ctx, "tanda", { email, householdId: args.householdId, tandaId: args.tandaId, tandaInvitationId: pending.id, invitedName: pending.invitedName ?? args.invitedName }, mail);
        ctx.invalidateQueries(); return { ok: true, id: pending.id, reused: true, emailSent: sent.emailSent, emailConfigured: sent.emailConfigured, inviteUrl: sent.inviteUrl };
      }
      const [r] = await db.insert(schema.tandaInvitations).values({ householdId: args.householdId, tandaId: args.tandaId, email, invitedName: args.invitedName || null, status: "pending" }).returning({ id: schema.tandaInvitations.id });
      const sent = await sendInviteForToken(ctx, "tanda", { email, householdId: args.householdId, tandaId: args.tandaId, tandaInvitationId: r?.id ?? null, invitedName: args.invitedName }, mail);
      ctx.invalidateQueries(); return { ok: true, id: r?.id, reused: false, emailSent: sent.emailSent, emailConfigured: sent.emailConfigured, inviteUrl: sent.inviteUrl };
    },
  }),
  respondTandaInvitation: defineAction({
    description: "Accepts or rejects a tanda invitation. Accepting adds the person as a visible participant of that tanda with the name they choose (never taken from their email), and gives them a profile in the tanda's household so the organizer can see them and their rank can be resolved — but it does NOT make them a member of that household: they cannot read anything else of the inviter's household (overview, movements, accounts, budgets). The tanda is shown in their own Personal space. Since 2026-11-27, accepting requires the user to own at least a Personal household (an own Familiar household also counts); without one, acceptance is rejected and the client offers to create the Personal household first, then completes the acceptance. The invitation link (token) is the credential: the person may accept with any account email; when it differs from the invited email, the organizer is notified with both emails.",
    request: z.object({ id: z.number(), accept: z.boolean(), name: z.string().optional() }),
    response: z.object({ ok: z.literal(true), participantId: z.number().optional(), profileId: z.number().optional(), tandaId: z.number().optional(), householdId: z.number().optional() }),
    async handler(ctx, args): Promise<{ ok: true; participantId?: number; profileId?: number; tandaId?: number; householdId?: number }> {
      const db = ctx.db;
      const rows = await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.id, args.id));
      const inv = rows[0]; if (!inv) throw new Error("Invitación de tanda no encontrada.");
      if (inv.status !== "pending") throw new Error("Esta invitación ya fue respondida.");
      // El enlace (token) es la credencial: quien lo tiene puede aceptar
      // con el correo de su cuenta, aunque no sea el invitado. Si el
      // correo no coincide, el organizador recibe un aviso con los dos
      // correos; la aceptación no se bloquea.
      const realEmail = ctx.user.email;
      const emailMismatch = inv.email.toLowerCase() !== realEmail.toLowerCase();
      if (!args.accept) { await db.update(schema.tandaInvitations).set({ status: "rejected" }).where(eq(schema.tandaInvitations.id, args.id)); await markTokensForInvitation(db, null, inv.id, "rejected"); ctx.invalidateQueries(); return { ok: true, tandaId: inv.tandaId }; }
      // REGLA (2026-11-27): sin hogar propio no se entra a la tanda. El
      // rechazo (arriba) no necesita hogar; la aceptación sí.
      if (!(await userHasOwnHousehold(db, ctx.user.id))) throw new Error(TANDA_REQUIRES_PERSONAL_MSG);
      const name = (args.name || inv.invitedName || "").trim();
      if (!name) throw new Error("Escriba el nombre con el que participará en la tanda.");
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, inv.tandaId)); const td = tdRows[0]; if (!td) throw new Error("Tanda no encontrada");
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, inv.tandaId));
      // El participante se reconoce por el correo REAL de la cuenta (así
      // lo resuelve tandaAccess al buscar «mi participante»): si ya hay
      // una fila con el correo invitado (el organizador lo anotó antes),
      // se reutiliza y se actualiza al correo real.
      let participantId = parts.find(p=>(p.email||"").toLowerCase()===realEmail.toLowerCase())?.id;
      if (!participantId) {
        // Dos números por persona (2026-12-15): si el organizador ya
        // colocó el segundo número sobre el correo invitado, se actualizan
        // TODAS las filas de ese correo al correo real, no solo la primera.
        const byInvited = parts.filter(p=>(p.email||"").toLowerCase()===inv.email.toLowerCase());
        if (byInvited.length > 0) {
          participantId = byInvited[0]!.id;
          for (const row of byInvited) {
            await db.update(schema.tandaParticipants).set({ email: realEmail }).where(eq(schema.tandaParticipants.id, row.id));
          }
        }
      }
      if (!participantId) {
        if (parts.length >= td.participantCount) throw new Error("La tanda ya está llena.");
        const nowD = new Date(); const joined = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
        const [r] = await db.insert(schema.tandaParticipants).values({ householdId: inv.householdId, tandaId: inv.tandaId, name, email: realEmail, joinedDate: joined }).returning({ id: schema.tandaParticipants.id });
        participantId = r?.id;
      }
      // Si la tanda ya tiene sorteo (turnsLocked) y el aceptante aún no
      // tiene turno, se le asigna el número libre MÁS BAJO (decisión de
      // Heriberto 2026-12-11): los restantes entran con 1, 2, 4, 6… en
      // ese orden y el calendario ya sabe quién recibe en cada fecha. Si
      // su fila ya trae número (pre-agregado antes del sorteo), se
      // conserva. Sin sorteo aún, queda «Pendiente de sorteo» como hoy.
      // addTandaParticipant sigue bloqueado tras el sorteo; esta es la
      // única vía de entrada después del sorteo (la invitación).
      if ((td as unknown as { turnsLocked?: number }).turnsLocked === 1 && participantId != null) {
        // Cada fila propia sin turno (una, o dos con el segundo número)
        // recibe el número libre más bajo que quede.
        const allParts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, inv.tandaId));
        const used = new Set(allParts.map((p) => p.drawOrder).filter((n): n is number => n != null));
        const myRows = allParts.filter(p => (p.email || "").toLowerCase() === realEmail.toLowerCase() && p.drawOrder == null);
        for (const myRow of myRows) {
          for (let n = 1; n <= td.participantCount; n++) {
            if (!used.has(n)) { await db.update(schema.tandaParticipants).set({ drawOrder: n }).where(eq(schema.tandaParticipants.id, myRow.id)); used.add(n); break; }
          }
        }
      }
      await db.update(schema.tandaInvitations).set({ status: "accepted" }).where(eq(schema.tandaInvitations.id, args.id));
      await markTokensForInvitation(db, null, inv.id, "accepted");
      // Al aceptar, la persona queda como participante de LA tanda con un
      // perfil propio en el hogar del invitador (para que el organizador
      // lo vea y para resolver su rango), pero NO se hace miembro del
      // hogar: la membresía es lo que abriría el panel completo del
      // invitador (movimientos, cuentas, presupuestos). La tanda se le
      // muestra en su propio espacio Personal (listMyTandas), sin acceso
      // al hogar.
      const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, inv.householdId));
      // El perfil se reconoce por el correo REAL de la cuenta; si ya hay
      // uno con el correo invitado, se reutiliza y se actualiza.
      const already = profs.find(pr=>(pr.email||"").toLowerCase()===realEmail.toLowerCase())
        ?? profs.find(pr=>(pr.email||"").toLowerCase()===inv.email.toLowerCase());
      let profileId = already?.id;
      if (!already) {
        const [firstWord, ...rest] = name.split(/\s+/);
        const first = firstWord || name;
        const [r] = await db.insert(schema.profiles).values({ householdId: inv.householdId, userId: ctx.user.id, name: first, lastName: rest.join(" ") || null, role: "member", email: realEmail, kind: "adult", monthlyIncome: 0, fixedCommitments: 0 }).returning({ id: schema.profiles.id });
        profileId = r?.id;
      } else if ((already.email || "").toLowerCase() !== realEmail.toLowerCase()) {
        await db.update(schema.profiles).set({ email: realEmail }).where(eq(schema.profiles.id, already.id));
      }
      if (profileId) {
        await db.update(schema.profiles).set({ userId: ctx.user.id }).where(eq(schema.profiles.id, profileId));
      }
      // El registro deja constancia del correo con el que se aceptó
      // realmente, no solo del invitado.
      await logActivity(ctx, inv.householdId, "Nuevo participante en la tanda", emailMismatch ? `${name} · ${td.name} · aceptó con ${realEmail} (invitación a ${inv.email})` : `${name} · ${td.name}`);
      // El aviso va a los participantes de la tanda (miembros del hogar +
      // invitados solo de tanda), no solo a los miembros: un invitado no
      // se enteraba de que alguien nuevo se unió a SU tanda.
      await notifyTandaParticipants(ctx, inv.householdId, inv.tandaId, { type: "nuevo_integrante", title: "Nuevo participante en la tanda", body: `${name} se unió a la tanda ${td.name}.`, target: "tandas" }, ctx.user.id);
      // Si aceptó con otro correo, el organizador recibe un aviso con los
      // dos correos (el enlace es la credencial; la aceptación no se
      // bloquea). Nunca bloquea la aceptación si no hay a quién avisar.
      if (emailMismatch) {
        await notifyTandaOrganizerAcceptOtherEmail(db, { householdId: inv.householdId, organizerProfileId: td.organizerProfileId ?? null, acceptorName: name, tandaName: td.name, realEmail, invitedEmail: inv.email, excludeUserId: ctx.user.id });
      }
      ctx.invalidateQueries(); return { ok: true, participantId, profileId, tandaId: inv.tandaId, householdId: inv.householdId };
    },
  }),
  cancelTandaInvitation: defineAction({
    description: "Cancels a pending tanda invitation (organizer only). The invitation is marked cancelled and its tokens revoked, so the old link stops working and the invitation disappears from the organizer's pending list. Accepted or rejected invitations cannot be cancelled.",
    request: z.object({ id: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      await rateLimit(`cancelTandaInvitation:${ctx.user.id}`, 20, 60_000);
      const db = ctx.db;
      const rows = await db.select().from(schema.tandaInvitations).where(eq(schema.tandaInvitations.id, args.id));
      const inv = rows[0]; if (!inv) throw new Error("Invitación de tanda no encontrada.");
      const acc = await tandaAccess(ctx, inv.tandaId); requireTandaRank(acc, 3);
      if (inv.status !== "pending") throw new Error("Esta invitación ya fue respondida.");
      await db.update(schema.tandaInvitations).set({ status: "cancelled" }).where(eq(schema.tandaInvitations.id, args.id));
      await markTokensForInvitation(db, null, inv.id, "revoked");
      await logActivity(ctx, inv.householdId, "Invitación de tanda cancelada", inv.email);
      ctx.invalidateQueries(); return { ok: true, id: inv.id };
    },
  }),
  rateOrganizer: defineAction({
    description: "Rates a tanda organizer 1-5 stars for trust/administration. Ratings aggregate across all tandas of the same organizer in the space.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), raterName: z.string().min(1), stars: z.number().int().min(1).max(5), comment: z.string().optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaParticipant(acc);
      // La calificación queda a nombre del participante que califica.
      let raterName = args.raterName.trim();
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const myPart = acc.participantId != null ? parts.find(p=>p.id===acc.participantId) : null;
      // El organizador no se califica a sí mismo: desde que su fila de
      // participante existe (sorteo con 2 personas), el formulario ya no
      // se le muestra y el servidor rechaza el intento.
      if ((acc.profileId != null && acc.tanda.organizerProfileId != null && acc.profileId === acc.tanda.organizerProfileId) || (myPart && (myPart.role as string) === "organizador")) throw new Error("El organizador no puede calificarse a sí mismo.");
      // Solo quien participa en la tanda puede calificar: el administrador
      // del hogar sin fila de participante no califica (decisión 2026-11-27).
      if (!myPart) throw new Error("Solo los participantes de la tanda pueden calificar al organizador.");
      raterName = myPart.name;
      // Una sola calificación por participante y tanda: la segunda se
      // rechaza, no actualiza (decisión 2026-11-27). Se comprueba por
      // rater_participant_id (supabase/add-organizer-rating-rater.sql);
      // si la columna aún no existe, no se puede comprobar y se procede
      // como hoy. El índice UNIQUE es el candado de respaldo ante carreras.
      let alreadyRated = false;
      try {
        const res = await db.execute(sql`SELECT id FROM organizer_ratings WHERE tanda_id = ${args.tandaId} AND rater_participant_id = ${myPart.id} LIMIT 1`);
        const rows = (Array.isArray(res) ? res : (res as unknown as { rows?: unknown[] }).rows ?? []) as unknown[];
        alreadyRated = rows.length > 0;
      } catch { /* columna aún no creada: sin comprobación */ }
      if (alreadyRated) throw new Error("Ya calificaste a este organizador en esta tanda.");
      // Se guarda la identidad del que califica. Si la columna aún no
      // existe (SQL sin correr), se guarda sin ella, como hoy.
      let ratingId: number | undefined;
      try {
        const res = await db.execute(sql`INSERT INTO organizer_ratings (household_id, tanda_id, rater_name, stars, comment, rater_participant_id) VALUES (${args.householdId}, ${args.tandaId}, ${raterName}, ${args.stars}, ${args.comment?.trim() || null}, ${myPart.id}) RETURNING id`);
        const rows = (Array.isArray(res) ? res : (res as unknown as { rows?: { id: number }[] }).rows ?? []) as { id: number }[];
        ratingId = rows[0]?.id;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const code = (e as { code?: string }).code;
        if (code === "23505" || msg.includes("duplicate key")) throw new Error("Ya calificaste a este organizador en esta tanda.");
        const [r] = await db.insert(schema.organizerRatings).values({ householdId: args.householdId, tandaId: args.tandaId, raterName, stars: args.stars, comment: args.comment?.trim() || null }).returning({ id: schema.organizerRatings.id });
        ratingId = r?.id;
      }
      ctx.invalidateQueries(); return { ok: true, id: ratingId };
    },
  }),
  sendTandaReminder: defineAction({
    description: "Marks a payment reminder as sent for a pending tanda payment and notifies the participant in their bell (recordatorio_tanda, target tandas).",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), quincenaIndex: z.number().int().min(0) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaRank(acc, 2);
      const rows = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId, args.tandaId));
      const mine = rows.find(r=>r.participantId===args.participantId && r.quincenaIndex===args.quincenaIndex);
      let paymentId: number | undefined;
      let paid = false;
      if (mine) { await db.update(schema.tandaPayments).set({ reminderSent: 1 }).where(eq(schema.tandaPayments.id, mine.id)); paymentId = mine.id; paid = mine.status === "paid"; }
      else {
        const [r] = await db.insert(schema.tandaPayments).values({ householdId: args.householdId, tandaId: args.tandaId, participantId: args.participantId, quincenaIndex: args.quincenaIndex, status: "pending", reminderSent: 1 }).returning({ id: schema.tandaPayments.id });
        paymentId = r?.id;
      }
      // El recordatorio también es un aviso en la campanilla del
      // participante: antes solo quedaba la marca reminderSent y el aviso
      // no se creaba nunca, así que no llegaba a la campana de nadie. El
      // aviso va dirigido al participante (su userId se resuelve por el
      // perfil que tiene en el hogar de la tanda o por su cuenta); si no
      // tiene cuenta, solo queda la marca. Nunca bloquea el recordatorio.
      // No se duplica: si ya hay uno sin leer para esa tanda y periodo,
      // no se crea otro (volver a tocar el botón reenvía solo si el
      // anterior ya se leyó).
      if (!paid) {
        try {
          const part = (await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.id, args.participantId)).limit(1))[0];
          const email = (part?.email || "").trim().toLowerCase();
          if (part && part.tandaId === args.tandaId && (part as unknown as { excluded?: number }).excluded !== 1 && email) {
            const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, args.householdId));
            const targetUserId = profs.find(pr => (pr.email || "").trim().toLowerCase() === email)?.userId ?? await findUserIdByEmail(db, email);
            if (targetUserId && targetUserId !== ctx.user.id) {
              const td = acc.tanda;
              const periodDate = dueDateOf(td.startDate, td.cadenceDays, args.quincenaIndex);
              const marker = `tanda «${td.name}», periodo ${args.quincenaIndex + 1}`;
              const existing = await db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, args.householdId), eq(schema.notifications.userId, targetUserId), eq(schema.notifications.type, "recordatorio_tanda"), eq(schema.notifications.isRead, 0)));
              if (!existing.some(r => r.body.includes(marker))) {
                await db.insert(schema.notifications).values([{ householdId: args.householdId, userId: targetUserId, type: "recordatorio_tanda", title: "Recordatorio de pago de tanda", body: `Recordatorio de pago de la ${marker} (${fmtDateEs(periodDate)}): el monto es ${moneyShort(td.amountPerQuincena)}.`, amount: td.amountPerQuincena, target: "tandas", isRead: 0 }]);
              }
            }
          }
        } catch { /* el recordatorio ya quedó marcado; el aviso no lo bloquea */ }
      }
      ctx.invalidateQueries(); return { ok: true, id: paymentId };
    },
  }),

  // ---- Tandas v3 ("modo Compartamos"): roles, multas, votaciones,
  // confirmación doble de entrega y fondos separados. Sin intereses.
  setTandaRole: defineAction({
    description: "Assigns a group role to a tanda participant: organizador, tesorero, suplente or participante. Only one tesorero and one suplente per tanda.",
    request: z.object({ tandaId: z.number(), participantId: z.number(), role: z.enum(["organizador","tesorero","suplente","participante"]) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaRank(acc, 3);
      // Sincroniza los campos organizador/tesorero/suplente de la tanda con
      // los roles de las filas de participante, para que las dos fuentes no
      // se contradigan al resolver el rol de alguien.
      const profileIdFor = async (participantId: number): Promise<number | null> => {
        const prs = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.id, participantId));
        const email = (prs[0]?.email || "").trim().toLowerCase();
        if (!email) return null;
        const profs = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, acc.tanda.householdId));
        return profs.find(p => (p.email || "").trim().toLowerCase() === email)?.id ?? null;
      };
      const syncRoleField = async (participantId: number, role: TandaRole) => {
        const pid = await profileIdFor(participantId);
        if (pid == null) return;
        const td = acc.tanda;
        if (role === "organizador" && td.organizerProfileId !== pid) await db.update(schema.tandas).set({ organizerProfileId: pid }).where(eq(schema.tandas.id, args.tandaId));
        if (role === "tesorero" && td.treasurerProfileId !== pid) await db.update(schema.tandas).set({ treasurerProfileId: pid }).where(eq(schema.tandas.id, args.tandaId));
        if (role === "suplente" && td.substituteProfileId !== pid) await db.update(schema.tandas).set({ substituteProfileId: pid }).where(eq(schema.tandas.id, args.tandaId));
        if (role === "participante") {
          // Dos números por persona: degradar una fila no limpia la
          // designación si la otra fila de la misma persona conserva el
          // rol (el rol es de la persona, no de la fila).
          const rows = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
          const email = (rows.find(r => r.id === participantId)?.email || "").trim().toLowerCase();
          const siblingRoles = new Set(rows.filter(r => r.id !== participantId && email !== "" && (r.email || "").trim().toLowerCase() === email).map(r => r.role));
          if (td.organizerProfileId === pid && !siblingRoles.has("organizador")) await db.update(schema.tandas).set({ organizerProfileId: null }).where(eq(schema.tandas.id, args.tandaId));
          if (td.treasurerProfileId === pid && !siblingRoles.has("tesorero")) await db.update(schema.tandas).set({ treasurerProfileId: null }).where(eq(schema.tandas.id, args.tandaId));
          if (td.substituteProfileId === pid && !siblingRoles.has("suplente")) await db.update(schema.tandas).set({ substituteProfileId: null }).where(eq(schema.tandas.id, args.tandaId));
        }
      };
      if (args.role === "tesorero" || args.role === "suplente") {
        const others = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
        const targetEmail = (others.find(o => o.id === args.participantId)?.email || "").trim().toLowerCase();
        for (const o of others) {
          if (o.id === args.participantId || o.role !== args.role) continue;
          // Dos números por persona: la otra fila de la misma persona no
          // se degrada (el rol es de la persona; la segunda fila nace
          // «participante» y se resuelve por el perfil designado).
          if (targetEmail && (o.email || "").trim().toLowerCase() === targetEmail) continue;
          await db.update(schema.tandaParticipants).set({ role: "participante" }).where(eq(schema.tandaParticipants.id, o.id)); await syncRoleField(o.id, "participante"); try { await writeFixedDrawOrder(db, o.id, null); } catch { /* columna aún no creada */ }
        }
      }
      await db.update(schema.tandaParticipants).set({ role: args.role }).where(eq(schema.tandaParticipants.id, args.participantId));
      await syncRoleField(args.participantId, args.role);
      // Al degradar a participante o suplente el número fijo deja de
      // aplicar (solo Organizador y Tesorero pueden tenerlo): se limpia
      // para que el sorteo no lo respete. Tolerante si la columna aún no
      // existe.
      if (args.role === "participante" || args.role === "suplente") { try { await writeFixedDrawOrder(db, args.participantId, null); } catch { /* columna aún no creada */ } }
      ctx.invalidateQueries(); return { ok: true, id: args.participantId };
    },
  }),

  // Importancia 1–5 de una tanda (decisión de Heriberto 2026-12-02: «Con
  // importancia como las metas»): la mueven los roles activos de la tanda
  // (organizador, tesorero, suplente: rango >= 2; decisión de Heriberto
  // 2026-12-10). El administrador del hogar pasa siempre en
  // requireTandaRank. El participante común la ve en la vista pero no la
  // cambia. «Eliminar» sigue en rango 3.
  setTandaImportance: defineAction({
    request: z.object({ id: z.number().int(), importance: z.number().int().min(1).max(5) }),
    response: z.object({ ok: z.literal(true), saved: z.boolean() }),
    handler: async (ctx, args) => {
      const acc = await tandaAccess(ctx, args.id);
      requireTandaRank(acc, 2);
      // Sin la columna tandas.importance (supabase/add-tanda-importance.sql),
      // se devuelve saved:false sin romper nada: la tanda queda en 3 y no
      // se fija arriba de Inicio. El cliente avisa del SQL pendiente.
      try {
        await ctx.db.execute(sql`UPDATE tandas SET importance = ${args.importance} WHERE id = ${args.id}`);
      } catch { return { ok: true, saved: false } as const; }
      ctx.invalidateQueries(); return { ok: true, saved: true } as const;
    },
  }),

  // Números fijos elegibles para el sorteo (decisión de Heriberto
  // 2026-11-26): el Organizador elige, antes del sorteo, un número fijo
  // para el Organizador y otro para el Tesorero — cualquiera del 1 al N,
  // no solo 1 o 10. El sorteo asigna primero esos números y revuelve
  // solo a los demás entre los libres. Solo rango 3 y solo antes de que
  // los turnos queden fijados. Pasa por la rama genérica del despachador
  // (householdId → membresía real del hogar): el Organizador es admin
  // del hogar.
  setTandaFixedNumber: defineAction({
    description: "Sets or clears a fixed draw number for the Organizador or Tesorero of a tanda, chosen by the Organizador before the draw. The draw then assigns that number to them and shuffles only the rest.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), number: z.number().int().min(1).nullable() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaRank(acc, 3);
      const td = acc.tanda;
      if ((td as unknown as { turnsLocked?: number }).turnsLocked === 1) throw new Error("Los turnos ya están fijados. El número fijo ya no se puede cambiar.");
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const part = parts.find(p => p.id === args.participantId);
      if (!part) throw new Error("Participante no encontrado en esta tanda.");
      if ((part as unknown as { excluded?: number }).excluded === 1) throw new Error("El participante está excluido de la tanda.");
      const role = await resolvedParticipantRole(db, td, part);
      if (role !== "organizador" && role !== "tesorero") throw new Error("Solo el Organizador y el Tesorero pueden tener número fijo.");
      if (args.number != null) {
        if (args.number > td.participantCount) throw new Error(`El número fijo debe estar entre 1 y ${td.participantCount}.`);
        const fixed = await readFixedDrawOrders(db, args.householdId, args.tandaId);
        for (const [pid, n] of fixed) {
          if (pid !== args.participantId && n === args.number) {
            const other = parts.find(p => p.id === pid);
            throw new Error(`El n.º ${args.number} ya está fijo para ${other ? other.name : "otro participante"}.`);
          }
        }
      }
      await writeFixedDrawOrder(db, args.participantId, args.number);
      ctx.invalidateQueries(); return { ok: true, id: args.participantId };
    },
  }),
  addTandaFine: defineAction({
    description: "Applies a fine to a participant for one period (retardo or falta). Only in Compartamos tandas: ordinary tandas have no fines. The amount defaults to the tanda's configured fine.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number(), quincenaIndex: z.number().int().min(0), amount: z.number().positive().optional(), reason: z.enum(["retardo","falta"]).default("retardo") }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      // Quién puede multar (D7, propuesta del diseño 2026-11-26): la falta
      // solo la aplica el Organizador; el retardo, el Organizador o el
      // Tesorero (el Suplente, con rango 2, no multa por falta).
      requireTandaRank(acc, args.reason === "falta" ? 3 : 2);
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0]; if (!td) throw new Error("Tanda no encontrada");
      // Multas solo en tandas Compartamos (2026-11-26): en las ordinarias
      // no hay multas. El tipo vive fuera del esquema Drizzle (SQL directo).
      const kinds = await readTandaKinds(db, args.householdId);
      if ((kinds.get(args.tandaId) ?? "ordinaria") !== "compartamos") throw new Error("Esta tanda es ordinaria y no tiene multas. Las multas solo existen en las tandas Compartamos.");
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const target = parts.find(p=>p.id===args.participantId); if (!target) throw new Error("Participante no encontrado");
      if ((target as unknown as { excluded?: number }).excluded === 1) throw new Error("Ese participante ya salió de la tanda; no se le pueden aplicar multas nuevas.");
      const amount = args.amount ?? td.fineAmount ?? 0;
      if (amount <= 0) throw new Error("Esta tanda no tiene multa configurada. Escriba el monto de la multa.");
      // Unicidad: una sola multa pendiente por participante, periodo y
      // motivo. Una multa ya pagada no bloquea una nueva del mismo motivo.
      const existingFines = await db.select().from(schema.tandaFines).where(eq(schema.tandaFines.tandaId, args.tandaId));
      if (existingFines.some(f=>f.participantId===args.participantId && f.quincenaIndex===args.quincenaIndex && f.reason===args.reason && f.status==="pendiente")) throw new Error("Ese participante ya tiene una multa pendiente por ese periodo y motivo.");
      // El hecho debe ser real: el retardo exige que el pago de ese
      // periodo esté vencido y sin pagar. La falta se registra tal cual.
      if (args.reason === "retardo") {
        const nowD = new Date(); const todayS = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
        const dueDate = addDays(td.startDate, (td.cadenceDays || 15) * args.quincenaIndex);
        if (dueDate >= todayS) throw new Error("Ese periodo aún no vence; no se puede multar por retardo.");
        const pays = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId, args.tandaId));
        if (pays.some(p=>p.participantId===args.participantId && p.quincenaIndex===args.quincenaIndex && p.status==="paid")) throw new Error("Ese participante ya pagó ese periodo; no hay retardo que multar.");
      }
      const [r] = await db.insert(schema.tandaFines).values({ householdId: args.householdId, tandaId: args.tandaId, participantId: args.participantId, quincenaIndex: args.quincenaIndex, amount, reason: args.reason, status: "pendiente" }).returning({ id: schema.tandaFines.id });
      await logActivity(ctx, args.householdId, "Multa de tanda aplicada", `Tanda ${args.tandaId} · periodo ${args.quincenaIndex+1} · $${amount.toLocaleString("es-MX")}`);
      ctx.invalidateQueries(); return { ok: true, id: r?.id };
    },
  }),
  payTandaFine: defineAction({
    description: "Pays a tanda fine WITH a photo receipt (mirror of the payment lock). Without proof the fine cannot be paid. The proof goes to review; the fund entry is only created when the Organizer or Treasurer verifies it.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), fineId: z.number(), proof: z.object({ dataBase64: z.string(), mimeType: z.string() }).optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const rows = await db.select().from(schema.tandaFines).where(eq(schema.tandaFines.id, args.fineId)); const f = rows[0]; if (!f) throw new Error("Multa no encontrada");
      if (f.tandaId !== args.tandaId) throw new Error("Esa multa no pertenece a esta tanda.");
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      // La multa la paga el propio multado, o la cobra el tesorero, el
      // suplente, el organizador o el administrador (en nombre del multado).
      if (!acc.isAdmin && acc.rank < 2 && !acc.participantIds.includes(f.participantId)) throw new Error("No tiene permiso para esta acción.");
      const extra = await readFineExtra(db, f.id);
      const verified = extra?.verified ?? 0;
      const hasProof = (extra?.proofBlobKey ?? null) != null;
      if (f.status === "pagada" && verified === 1) return { ok: true, id: f.id };
      if (f.status === "pagada" && hasProof && !args.proof) throw new Error("La multa ya está pagada y su comprobante está en revisión. Para reemplazarlo, suba uno nuevo.");
      if (!args.proof) throw new Error("La multa se paga con comprobante.");
      const key = await storeTandaProof(ctx, args.householdId, args.proof);
      await db.execute(sql`UPDATE tanda_fines SET status = 'pagada', proof_blob_key = ${key}, verified = 0 WHERE id = ${f.id}`);
      // Aviso al Organizador para que revise el comprobante (igual que el
      // comprobante de pago). Nunca bloquea: si no hay organizador, nada.
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0];
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const fined = parts.find(p=>p.id===f.participantId);
      if (td) await notifyTandaOrganizerFine(db, { householdId: args.householdId, organizerProfileId: td.organizerProfileId ?? null, finedName: fined?.name ?? "Un participante", tandaName: td.name, quincenaIndex: f.quincenaIndex, fineAmount: f.amount, excludeUserId: ctx.user.id });
      ctx.invalidateQueries(); return { ok: true, id: f.id };
    },
  }),
  verifyTandaFine: defineAction({
    description: "Verifies (or un-verifies) a tanda fine proof. Only the Organizer or Treasurer, by resolved role. On verify, the fund entry kind 'multa' is created once; on un-verify it is removed and the fine returns to pending.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), fineId: z.number(), verified: z.boolean() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const rows = await db.select().from(schema.tandaFines).where(eq(schema.tandaFines.id, args.fineId)); const f = rows[0]; if (!f) throw new Error("Multa no encontrada");
      if (f.tandaId !== args.tandaId) throw new Error("Esa multa no pertenece a esta tanda.");
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      const role = await callerTandaRole(ctx, acc);
      if (role !== "organizador" && role !== "tesorero") throw new Error("Solo el Organizador y el Tesorero pueden verificar multas.");
      const extra = await readFineExtra(db, f.id);
      if (args.verified) {
        if ((extra?.proofBlobKey ?? null) == null) throw new Error("Esa multa no tiene comprobante para verificar.");
        if ((extra?.verified ?? 0) === 1) return { ok: true, id: f.id };
        // Una sola vez: si el apunte ya existe (por una verificación
        // anterior), no se crea otro.
        let entryId = extra?.fundEntryId ?? null;
        if (entryId == null) {
          const [r] = await db.insert(schema.tandaFundEntries).values({ householdId: args.householdId, tandaId: args.tandaId, participantId: f.participantId, kind: "multa", amount: f.amount, note: `Pago de multa verificada · periodo ${f.quincenaIndex+1}` }).returning({ id: schema.tandaFundEntries.id });
          entryId = r?.id ?? null;
        }
        await db.execute(sql`UPDATE tanda_fines SET status = 'pagada', verified = 1, fund_entry_id = ${entryId} WHERE id = ${f.id}`);
      } else {
        // Retirar la verificación: una multa vieja sin verificación
        // (verified 0, pagada antes del candado) no baja a pendiente —
        // su apunte de fondo queda como está.
        if ((extra?.verified ?? 0) === 0) return { ok: true, id: f.id };
        if (extra?.fundEntryId != null) await db.delete(schema.tandaFundEntries).where(eq(schema.tandaFundEntries.id, extra.fundEntryId));
        await db.execute(sql`UPDATE tanda_fines SET status = 'pendiente', verified = 0, fund_entry_id = NULL WHERE id = ${f.id}`);
      }
      ctx.invalidateQueries(); return { ok: true, id: f.id };
    },
  }),
  voteExcludeParticipant: defineAction({
    description: "Votes to exclude a participant from a tanda. One vote per voter, identified by participant id (two people with the same name vote separately). When more than half of the active participants vote to exclude, the participant is excluded, the turn is left to be assigned, and every participant is notified.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), targetParticipantId: z.number(), voterName: z.string().min(1).optional(), vote: z.enum(["excluir","no"]).default("excluir"), reason: z.string().optional() }),
    response: z.object({ ok: z.literal(true), excluded: z.boolean(), votesFor: z.number(), votesTotal: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; excluded: boolean; votesFor: number; votesTotal: number }> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaParticipant(acc);
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const target = parts.find(p=>p.id===args.targetParticipantId); if (!target) throw new Error("Participante no encontrado");
      // Nadie vota sobre su propia exclusión (con dos números, sobre
      // ninguna de sus dos filas; excluir una fila no excluye la otra).
      if (acc.participantIds.includes(args.targetParticipantId)) throw new Error("No puede votar sobre su propia exclusión.");
      // El voto queda a nombre del participante que vota (no del texto libre
      // del cliente), para que nadie vote haciéndose pasar por otro.
      let voterName = (args.voterName ?? "").trim();
      const myPart = acc.participantId != null ? parts.find(p=>p.id===acc.participantId) : null;
      if (myPart) voterName = myPart.name;
      else if (acc.profileId != null) { const pr = await db.select().from(schema.profiles).where(eq(schema.profiles.id, acc.profileId)); if (pr[0]) voterName = `${pr[0].name} ${pr[0].lastName || ""}`.trim(); }
      if (!voterName) voterName = "Participante";
      const identities = await readVoteIdentities(db, args.tandaId);
      const existing = await db.select().from(schema.tandaVotes).where(eq(schema.tandaVotes.tandaId, args.tandaId));
      // Un voto por votante, por id: primero por participantId, luego por
      // userId; los votos viejos sin id se reconocen por el nombre.
      const mine = existing.find(v=>v.targetParticipantId===args.targetParticipantId && (((identities.get(v.id)?.voterParticipantId ?? null) != null && acc.participantIds.includes(identities.get(v.id)!.voterParticipantId!)) || ((identities.get(v.id)?.voterUserId ?? null) != null && identities.get(v.id)?.voterUserId === ctx.user.id) || (((identities.get(v.id)?.voterParticipantId ?? null) == null && (identities.get(v.id)?.voterUserId ?? null) == null) && v.voterName.trim().toLowerCase()===voterName.toLowerCase())));
      if (mine) { await db.update(schema.tandaVotes).set({ vote: args.vote, reason: args.reason?.trim() || null }).where(eq(schema.tandaVotes.id, mine.id)); }
      else { const [r] = await db.insert(schema.tandaVotes).values({ householdId: args.householdId, tandaId: args.tandaId, targetParticipantId: args.targetParticipantId, voterName, vote: args.vote, reason: args.reason?.trim() || null }).returning({ id: schema.tandaVotes.id }); if (r?.id) await db.execute(sql`UPDATE tanda_votes SET voter_participant_id = ${acc.participantId}, voter_user_id = ${ctx.user.id} WHERE id = ${r.id}`); }
      const votes = await db.select().from(schema.tandaVotes).where(eq(schema.tandaVotes.tandaId, args.tandaId));
      const forVotes = votes.filter(v=>v.targetParticipantId===args.targetParticipantId && v.vote==="excluir").length;
      const active = parts.filter(p=>!p.excluded).length;
      const excluded = forVotes > Math.floor(active / 2);
      if (excluded && !target.excluded) {
        const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0];
        const nowD = new Date(); const todayS = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
        const drawOrder = (target as unknown as { drawOrder?: number | null }).drawOrder ?? null;
        // D3 (propuesta del diseño 2026-11-26): quien ya recibió su turno
        // ya no puede ser excluido — el dinero ya se entregó. El voto
        // queda registrado; lo que se rechaza es la exclusión.
        let alreadyReceived = false;
        if (td && drawOrder != null) {
          const dueDate = addDays(td.startDate, (td.cadenceDays || 15) * (drawOrder - 1));
          if (dueDate < todayS) alreadyReceived = true;
          const dels = await db.select().from(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.tandaId, args.tandaId));
          if (dels.some(d=>d.quincenaIndex===drawOrder-1 && d.receiverId===target.id && (d.organizerConfirmed===1 || d.receiverConfirmed===1))) alreadyReceived = true;
        }
        if (alreadyReceived) throw new Error("Ese participante ya recibió su turno; la exclusión ya no aplica.");
        await db.update(schema.tandaParticipants).set({ excluded: 1 }).where(eq(schema.tandaParticipants.id, args.targetParticipantId));
        await logActivity(ctx, args.householdId, "Participante excluido de la tanda por votación", `Tanda ${args.tandaId} · ${target.name}`);
        // Aviso a todos (2026-11-26): quién salió y qué pasa con su turno.
        // El turno queda por asignar hasta que el Organizador elija un
        // reemplazo o lo reasigne a un participante activo.
        const turnText = td && drawOrder != null ? `Su turno era el n.º ${drawOrder} (${addDays(td.startDate, (td.cadenceDays || 15) * (drawOrder - 1))}) y queda por asignar: el Organizador elegirá un reemplazo o reasignará el turno a un participante activo.` : "Su turno queda por asignar: el Organizador elegirá un reemplazo o reasignará el turno a un participante activo.";
        await notifyTandaParticipants(ctx, args.householdId, args.tandaId, { type: "exclusion_tanda", title: `${target.name} salió de la tanda`, body: `${target.name} salió de la tanda ${td?.name ?? ""} por votación de los participantes. ${turnText}`, target: "tandas" });
      }
      ctx.invalidateQueries(); return { ok: true, excluded, votesFor: forVotes, votesTotal: active };
    },
  }),
  reassignExcludedTurn: defineAction({
    description: "Reassigns an excluded participant's turn to an active participant (D1b): the chosen participant receives that turn in addition to their own. Organizer only.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), excludedParticipantId: z.number(), newParticipantId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaRank(acc, 3);
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const excluded = parts.find(p=>p.id===args.excludedParticipantId); if (!excluded) throw new Error("Participante no encontrado");
      if ((excluded as unknown as { excluded?: number }).excluded !== 1) throw new Error("Ese participante no está excluido.");
      const drawOrder = (excluded as unknown as { drawOrder?: number | null }).drawOrder ?? null;
      if (drawOrder == null) throw new Error("Ese participante no tiene turno asignado.");
      const target = parts.find(p=>p.id===args.newParticipantId); if (!target) throw new Error("Participante no encontrado");
      if (target.id === excluded.id) throw new Error("El turno no se puede reasignar al mismo participante excluido.");
      if ((target as unknown as { excluded?: number }).excluded === 1) throw new Error("Ese participante también está excluido.");
      const extras = await readParticipantExtras(db, args.householdId);
      if ([...extras.values()].some(e=>e.extraDrawOrder === drawOrder)) throw new Error("Ese turno ya está cubierto.");
      if ([...extras.values()].some(e=>e.replacesParticipantId === excluded.id)) throw new Error("Ese turno ya lo cubre un reemplazo.");
      if ((extras.get(target.id)?.extraDrawOrder ?? null) != null) throw new Error("Ese participante ya tiene un turno extra.");
      await db.execute(sql`UPDATE tanda_participants SET extra_draw_order = ${drawOrder} WHERE id = ${target.id}`);
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0];
      await logActivity(ctx, args.householdId, "Turno de excluido reasignado", `Tanda ${args.tandaId} · turno n.º ${drawOrder} de ${excluded.name} → ${target.name}`);
      await notifyTandaParticipants(ctx, args.householdId, args.tandaId, { type: "exclusion_tanda", title: `Turno de ${excluded.name} reasignado`, body: `El turno n.º ${drawOrder} de ${excluded.name} en la tanda ${td?.name ?? ""} lo recibe ${target.name}, además de su propio turno.`, target: "tandas" });
      ctx.invalidateQueries(); return { ok: true, id: target.id };
    },
  }),
  addReplacementParticipant: defineAction({
    description: "Adds a new participant as a replacement for an excluded one (D1a): the replacement takes the excluded participant's draw number, with the Organizer's approval, and must cover the pending amount before receiving the pot. Organizer only.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), excludedParticipantId: z.number(), name: z.string().min(1), email: z.string().email().optional(), cardLast4: z.string().regex(/^\d{4}$/, "Deben ser exactamente los últimos 4 dígitos").optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaRank(acc, 3);
      const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0]; if (!td) throw new Error("Tanda no encontrada");
      const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
      const excluded = parts.find(p=>p.id===args.excludedParticipantId); if (!excluded) throw new Error("Participante no encontrado");
      if ((excluded as unknown as { excluded?: number }).excluded !== 1) throw new Error("Ese participante no está excluido.");
      const drawOrder = (excluded as unknown as { drawOrder?: number | null }).drawOrder ?? null;
      if (drawOrder == null) throw new Error("Ese participante no tiene turno asignado.");
      const extras = await readParticipantExtras(db, args.householdId);
      if ([...extras.values()].some(e=>e.replacesParticipantId === excluded.id)) throw new Error("Ese participante ya tiene un reemplazo.");
      if ([...extras.values()].some(e=>e.extraDrawOrder === drawOrder)) throw new Error("Ese turno ya está cubierto por una reasignación.");
      const email = args.email?.trim().toLowerCase() || null;
      // Dos números por persona (2026-12-15): el reemplazo puede ser una
      // persona que ya participa — su segundo número hereda el turno y el
      // pendiente, cobrando la cuota, en vez del turno extra cuya
      // economía queda corta. Máximo 2 números por persona, como en
      // addSecondNumber.
      if (email && parts.filter(p=>(p.email||"").trim().toLowerCase()===email && (p as unknown as { excluded?: number }).excluded !== 1).length >= 2) throw new Error("Esa persona ya tiene dos números en esta tanda.");
      const activeCount = parts.filter(p=>(p as unknown as { excluded?: number }).excluded !== 1).length;
      if (activeCount >= td.participantCount) throw new Error("La tanda ya está completa.");
      const nowD = new Date(); const todayS = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
      const [r] = await db.insert(schema.tandaParticipants).values({ householdId: args.householdId, tandaId: args.tandaId, name: args.name.trim(), email, cardLast4: args.cardLast4 || null, role: "participante", drawOrder, joinedDate: todayS }).returning({ id: schema.tandaParticipants.id });
      const newId = r?.id; if (newId == null) throw new Error("No se pudo agregar al participante.");
      await db.execute(sql`UPDATE tanda_participants SET replaces_participant_id = ${excluded.id} WHERE id = ${newId}`);
      await db.update(schema.tandaParticipants).set({ drawOrder: null }).where(eq(schema.tandaParticipants.id, excluded.id));
      // Pendiente que debe cubrir el reemplazo: $1,000 por cada periodo
      // vencido que el excluido no pagó (las multas del excluido no entran:
      // D4, siguen siendo deuda del excluido). Regla «pagas 5, recibes 5»
      // (2026-12-11): el periodo del turno heredado no se cobra — el
      // reemplazo hereda la exención de ese periodo.
      const pays = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId, args.tandaId));
      let pending = 0;
      for (let i = 0; i < td.participantCount; i++) {
        if (i + 1 === drawOrder) continue;
        if (addDays(td.startDate, (td.cadenceDays || 15) * i) >= todayS) continue;
        if (!pays.some(p=>p.participantId===excluded.id && p.quincenaIndex===i && p.status==="paid")) pending += td.amountPerQuincena;
      }
      pending = Math.round(pending * 100) / 100;
      await logActivity(ctx, args.householdId, "Reemplazo agregado a la tanda", `Tanda ${args.tandaId} · ${args.name.trim()} reemplaza a ${excluded.name} (turno n.º ${drawOrder})`);
      await notifyTandaParticipants(ctx, args.householdId, args.tandaId, { type: "exclusion_tanda", title: `${args.name.trim()} se incorpora a la tanda`, body: `${args.name.trim()} se incorpora a la tanda ${td.name} en lugar de ${excluded.name} y toma su turno n.º ${drawOrder}.${pending > 0 ? ` Debe cubrir $${pending.toLocaleString("es-MX")} pendiente antes de recibir el fondo.` : ""}`, target: "tandas" });
      ctx.invalidateQueries(); return { ok: true, id: newId };
    },
  }),
  confirmTandaDelivery: defineAction({
    description: "Double confirmation that a tanda pot was delivered for one period: the organizer confirms delivery and the receiver confirms receipt. Both confirmations are recorded separately.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), quincenaIndex: z.number().int().min(0), receiverId: z.number().nullable().optional(), by: z.enum(["organizador","receptor"]) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId);
      if (args.by === "organizador") requireTandaRank(acc, 2);
      // Recepción: solo quien recibe ese periodo (o el administrador).
      else if (!acc.isAdmin && (args.receiverId == null || !acc.participantIds.includes(args.receiverId))) throw new Error("No tiene permiso para esta acción.");
      // Reemplazo con pendiente (D1a): no recibe el fondo hasta cubrir lo
      // que el excluido dejó pendiente. Vale para los dos lados de la
      // confirmación (organizador y receptor).
      if (args.receiverId != null) {
        const tdRows = await db.select().from(schema.tandas).where(eq(schema.tandas.id, args.tandaId)); const td = tdRows[0];
        if (td) {
          const parts = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.tandaId, args.tandaId));
          const receiver = parts.find(p=>p.id===args.receiverId);
          const extras = await readParticipantExtras(db, args.householdId);
          if (receiver && (extras.get(receiver.id)?.replacesParticipantId ?? null) != null) {
            const pays = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.tandaId, args.tandaId));
            const nowD = new Date(); const todayS = `${nowD.getFullYear()}-${String(nowD.getMonth()+1).padStart(2,"0")}-${String(nowD.getDate()).padStart(2,"0")}`;
            const pendingById = replacementPendingMap(td, parts, pays, extras, todayS);
            const pending = pendingById.get(receiver.id) ?? 0;
            if (pending > 0) throw new Error(`El reemplazo aún debe cubrir $${pending.toLocaleString("es-MX")} pendiente.`);
          }
        }
      }
      const now = new Date();
      const rows = await db.select().from(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.tandaId, args.tandaId));
      const mine = rows.find(r=>r.quincenaIndex===args.quincenaIndex);
      if (mine) {
        await db.update(schema.tandaDeliveries).set(args.by==="organizador" ? { organizerConfirmed: 1, organizerConfirmedAt: now } : { receiverConfirmed: 1, receiverConfirmedAt: now }).where(eq(schema.tandaDeliveries.id, mine.id));
        ctx.invalidateQueries(); return { ok: true, id: mine.id };
      }
      const [r] = await db.insert(schema.tandaDeliveries).values({ householdId: args.householdId, tandaId: args.tandaId, quincenaIndex: args.quincenaIndex, receiverId: args.receiverId ?? null, organizerConfirmed: args.by==="organizador" ? 1 : 0, receiverConfirmed: args.by==="receptor" ? 1 : 0, organizerConfirmedAt: args.by==="organizador" ? now : null, receiverConfirmedAt: args.by==="receptor" ? now : null }).returning({ id: schema.tandaDeliveries.id });
      ctx.invalidateQueries(); return { ok: true, id: r?.id };
    },
  }),
  addTandaFundEntry: defineAction({
    description: "Records a separate-balance movement for a tanda: fondo solidario only (the manual «Aportación» type was removed 2026-11-27, #134 option C: turn payments are the contributions, and a manual entry never moved any visible balance). Balances are shown separately in the tanda view.",
    request: z.object({ householdId: z.number(), tandaId: z.number(), participantId: z.number().nullable().optional(), kind: z.enum(["aportacion","fondo","multa"]), amount: z.number().positive(), note: z.string().optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const acc = await tandaAccess(ctx, args.tandaId); requireTandaHousehold(acc, args.householdId); requireTandaRank(acc, 2);
      // Los pagos de multa se registran desde la multa (al verificarla),
      // nunca a mano desde aquí (2026-11-26).
      if (args.kind === "multa") throw new Error("Los pagos de multa se registran desde la multa, no desde aquí.");
      // El tipo «Aportación» ya no se ofrece (decisión de Heriberto
      // 2026-11-27, #134 opción C): las aportaciones son los pagos de turno
      // de cada periodo y un apunte manual no se sumaba a ningún saldo
      // visible. Se rechaza aquí para que ningún cliente viejo lo siga
      // registrando.
      if (args.kind === "aportacion") throw new Error("El tipo «Aportación» ya no está disponible. Las aportaciones son los pagos de turno de cada periodo; en los fondos solo se registra el fondo solidario.");
      const [r] = await db.insert(schema.tandaFundEntries).values({ householdId: args.householdId, tandaId: args.tandaId, participantId: args.participantId ?? null, kind: args.kind, amount: args.amount, note: args.note?.trim() || null }).returning({ id: schema.tandaFundEntries.id });
      ctx.invalidateQueries(); return { ok: true, id: r?.id };
    },
  }),

  resetAllData: defineAction({
    description: "Deletes the household completely and returns the user to the very beginning: permanently deletes every record of the household (movements and their reversals, accounts, budgets, funds and their movements, goals, agreements and their votes, patrimony, tandas with their participants, payments, invitations and organizer ratings, household invitations, all profiles, all categories, the activity log and the in-app notifications), the stored receipt and tanda-proof photo files, the household memberships and the household itself. The user keeps only their login session and lands again on the onboarding screen to choose Personal or Familiar mode. Irreversible.",
    request: z.object({ householdId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      await rateLimit("resetAllData", 5, 60_000);
      const db = ctx.db;
      const hid = args.householdId;
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, hid));
      if (!hhRows[0]) throw new Error("No se encontró el hogar indicado.");
      await deleteHouseholdCompletely(db, ctx.blobs, hid);

      ctx.invalidateQueries();
      return { ok: true, id: hid };
    },
  }),

  // Borrado de cuenta de usuario (Apple 5.1.1(v), 2026-12-05): la opción
  // «Eliminar mi cuenta» de Configuración → Seguridad. Exige la
  // contraseña actual (mismo re-chequeo que el alta de passkey, con el
  // mismo bloqueo de 5 fallos / 15 minutos) y borra, en este orden:
  //  1. Por cada hogar del usuario: si es el único miembro, el hogar
  //     completo (deleteHouseholdCompletely, igual que «Reiniciar la
  //     aplicación»); si hay más miembros, solo sale del hogar
  //     (leaveHousehold) sin tocar los datos compartidos.
  //  2. Sus filas personales sin hogar: aceptaciones legales, eventos de
  //     uso, llaves y retos de passkey, y su bloqueo de contraseña.
  //  3. Su cuenta de acceso en Supabase Auth (admin.deleteUser).
  // El orden es deliberado: si el borrado de Auth falla, los datos ya
  // están borrados pero la cuenta sigue existiendo y el usuario puede
  // reintentarlo (la segunda vez ya no hay hogares que borrar); al
  // revés, un fallo en la base dejaría datos huérfanos sin cuenta que
  // los reclame. El cliente cierra la sesión y vuelve al inicio tras
  // el borrado; entrar después con ese correo falla. Sin SQL nuevo: las
  // tablas ya existen (las de SQL directo se borran con try/catch, como
  // el resto del archivo).
  deleteMyAccount: defineAction({
    description: "Deletes the signed-in user's account and all their personal data: their households (completely if they are the only member, or just their membership and private data if the household has other members), their legal acceptances, usage events, passkeys and password lockout, and their Supabase Auth account. Requires the current password. Irreversible.",
    request: z.object({ password: z.string().min(1) }),
    response: z.object({ ok: z.literal(true), householdsDeleted: z.number(), householdsLeft: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; householdsDeleted: number; householdsLeft: number }> {
      await rateLimitDb(`delete-my-account:${ctx.user.id}`, 10, 60_000);
      await checkCurrentPassword(ctx.db, ctx.user.email, args.password);
      const db = ctx.db;
      const userId = ctx.user.id;
      const memberships = await db.select().from(schema.householdMembers).where(eq(schema.householdMembers.userId, userId));
      let householdsDeleted = 0;
      let householdsLeft = 0;
      for (const m of memberships) {
        const others = await db.select().from(schema.householdMembers).where(and(eq(schema.householdMembers.householdId, m.householdId), ne(schema.householdMembers.userId, userId)));
        if (others.length === 0) {
          await deleteHouseholdCompletely(db, ctx.blobs, m.householdId);
          householdsDeleted++;
        } else {
          await leaveHousehold(db, m.householdId, userId, m.role as "admin" | "member");
          householdsLeft++;
        }
      }
      // Filas personales sin hogar (tablas de SQL directo: si alguna aún
      // no existe, se ignora como en el resto del archivo).
      try { await db.execute(sql`DELETE FROM legal_acceptances WHERE user_id = ${userId}`); } catch { /* tabla aún no creada */ }
      try { await db.execute(sql`DELETE FROM usage_events WHERE user_id = ${userId}`); } catch { /* tabla aún no creada */ }
      try { await db.execute(sql`DELETE FROM webauthn_credentials WHERE user_id = ${userId}`); } catch { /* tabla aún no creada */ }
      try { await db.execute(sql`DELETE FROM webauthn_challenges WHERE user_id = ${userId}`); } catch { /* tabla aún no creada */ }
      await db.delete(schema.authLockouts).where(eq(schema.authLockouts.email, ctx.user.email));
      const admin = supabaseAdmin();
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw new Error("No se pudo borrar su cuenta. Inténtelo de nuevo.");
      ctx.invalidateQueries();
      return { ok: true as const, householdsDeleted, householdsLeft };
    },
  }),

  loadDemo: defineAction({
    description: "Loads clearly-labeled demo data into an empty household so the user can see the app full. Deletable by creating real data.",
    request: z.object({ householdId: z.number() }),
    response: okRes,
    async handler(ctx,args): Promise<Ok>{ const db=ctx.db; const movs=await db.select().from(schema.movements).where(eq(schema.movements.householdId,args.householdId)); if(movs.length>0) throw new Error("La demo solo se carga en un hogar sin movimientos.");
      const profs=await db.select().from(schema.profiles).where(eq(schema.profiles.householdId,args.householdId)); const p0=profs[0]; if(!p0) throw new Error("Primero cree un perfil.");
      let p1Id=p0.id; const adults=profs.filter(p=>p.kind==="adult"); if(adults.length<2){ const [np]=await db.insert(schema.profiles).values({householdId:args.householdId,name:"Pareja (demo)",kind:"adult",monthlyIncome:28000,fixedCommitments:6000}).returning({id:schema.profiles.id}); if(np) p1Id=np.id; await db.update(schema.profiles).set({monthlyIncome:35000,fixedCommitments:8000}).where(eq(schema.profiles.id,p0.id)); } else { p1Id=adults[1]!.id; }
      void p1Id;
      const [acc]=await db.insert(schema.accounts).values({householdId:args.householdId,name:"Cuenta conjunta (demo)",type:"bank",visibility:"shared",initialBalance:18500}).returning({id:schema.accounts.id});
      const [acc2]=await db.insert(schema.accounts).values({householdId:args.householdId,name:"Efectivo (demo)",type:"cash",visibility:"shared",initialBalance:1200}).returning({id:schema.accounts.id});
      if(!acc||!acc2) throw new Error("Demo: cuentas");
      const cats=await db.select().from(schema.categories).where(eq(schema.categories.householdId,args.householdId));
      const cat=(n:string)=>cats.find(c=>c.name===n)?.id??null;
      const today=new Date(); const ym=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}`; const d=(day:number)=>`${ym}-${String(Math.min(day,28)).padStart(2,"0")}`;
      const demoMovs=[
        {type:"income" as const,amount:35000,concept:"Nómina (demo)",accountId:acc.id,categoryId:cat("Salario"),subcategory:"Nómina",date:d(1),visibility:"shared" as const,profileId:p0.id,householdId:args.householdId,toAccountId:null},
        {type:"income" as const,amount:28000,concept:"Nómina pareja (demo)",accountId:acc.id,categoryId:cat("Salario"),subcategory:"Nómina",date:d(1),visibility:"shared" as const,profileId:p1Id,householdId:args.householdId,toAccountId:null},
        {type:"expense" as const,amount:8500,concept:"Renta (demo)",accountId:acc.id,categoryId:cat("Vivienda"),subcategory:"Renta/Hipoteca",date:d(3),visibility:"shared" as const,profileId:p0.id,householdId:args.householdId,toAccountId:null},
        {type:"expense" as const,amount:4200,concept:"Súper (demo)",accountId:acc.id,categoryId:cat("Alimentación"),subcategory:"Súper",date:d(5),visibility:"shared" as const,profileId:p0.id,householdId:args.householdId,toAccountId:null},
        {type:"expense" as const,amount:950,concept:"Luz + internet (demo)",accountId:acc.id,categoryId:cat("Servicios"),subcategory:"Luz",date:d(6),visibility:"shared" as const,profileId:p0.id,householdId:args.householdId,toAccountId:null},
        {type:"expense" as const,amount:600,concept:"Gasolina (demo)",accountId:acc2.id,categoryId:cat("Transporte"),subcategory:"Gasolina",date:d(7),visibility:"private" as const,profileId:p0.id,householdId:args.householdId,toAccountId:null},
      ];
      for(const m of demoMovs) await db.insert(schema.movements).values(m);
      const alim=cat("Alimentación"); if(alim) await db.insert(schema.budgets).values({householdId:args.householdId,categoryId:alim,month:ym,amount:6000,visibility:"shared"});
      const viv=cat("Vivienda"); if(viv) await db.insert(schema.budgets).values({householdId:args.householdId,categoryId:viv,month:ym,amount:9000,visibility:"shared"});
      const [fund]=await db.insert(schema.funds).values({householdId:args.householdId,name:"Fondo de emergencia (demo)",targetAmount:50000,visibility:"shared"}).returning({id:schema.funds.id});
      if(fund) await db.insert(schema.fundMovements).values({householdId:args.householdId,fundId:fund.id,type:"contribution",amount:8000,date:d(2),note:"Apartado demo"} as never);
      // La meta demo nace CON su plan (regla 2026-11-20): fondo propio,
      // saldo inicial con su cuenta (la conjunta demo) y plan de $3,000
      // al mes durante 8 meses, día 15. El saldo inicial no cuenta como
      // apartado del mes (ver contributedThisMonth en getOverview).
      const [demoGoal]=await db.insert(schema.goals).values({householdId:args.householdId,name:"Vacaciones (demo)",targetAmount:30000,savedAmount:7500,targetDate:`${today.getFullYear()+1}-06-15`,visibility:"shared"}).returning({id:schema.goals.id});
      if(!demoGoal) throw new Error("Demo: meta");
      const [demoFund]=await db.insert(schema.funds).values({householdId:args.householdId,name:"Meta: Vacaciones (demo)",targetAmount:30000,visibility:"shared"}).returning({id:schema.funds.id});
      if(!demoFund) throw new Error("Demo: fondo de la meta");
      await db.insert(schema.fundMovements).values({householdId:args.householdId,fundId:demoFund.id,type:"contribution",amount:7500,date:d(2),note:"Saldo inicial de la meta",accountId:acc.id} as never);
      try {
        await db.insert(schema.goalPlans).values({householdId:args.householdId,goalId:demoGoal.id,monthlyAmount:3000,months:8,startMonth:ym,dueDay:15,fundId:demoFund.id,status:"aceptado"});
      } catch { throw new Error("Para cargar la demo, primero ejecute supabase/goal-plans.sql en el SQL Editor de Supabase."); }
      await db.insert(schema.patrimonyItems).values({householdId:args.householdId,name:"Departamento (demo)",kind:"asset",category:"Inmueble",value:850000,owner:"Compartido"});
      await db.insert(schema.patrimonyItems).values({householdId:args.householdId,name:"Auto (demo)",kind:"asset",category:"Vehículo",value:180000,owner:"Compartido"});
      await db.insert(schema.patrimonyItems).values({householdId:args.householdId,name:"Hipoteca (demo)",kind:"liability",category:"Crédito",value:420000,owner:"Compartido"});
      await db.insert(schema.agreements).values({householdId:args.householdId,title:"Gastos mayores a $1,500 se aprueban entre los dos (demo)",description:"Regla de ejemplo de la versión demo.",status:"proposal"});
      ctx.invalidateQueries(); return {ok:true};
    },
  }),

  // Opiniones de los testers (segunda etapa + canal de dudas y mejoras):
  // solo el administrador del hogar las revisa, en la pestaña Hogar. Lee la
  // tabla tester_feedback (creada con supabase/feedback.sql; las columnas
  // del canal —tipo, descripción, estado, respuesta— con
  // supabase/feedback-canal.sql). Si esas columnas aún no existen, la lista
  // sale con los campos viejos y estado «Por revisar», sin romperse.
  // El despachador (api/actions.ts) ya exige membresía por householdId y
  // rol de administrador.
  listTesterFeedback: defineAction({
    description: "Lists the testers' feedback for the app owner, newest first, with the evaluation state and the owner's reply.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ feedback: z.array(z.object({ id: z.number(), createdAt: z.string(), nombre: z.string().nullable(), correo: z.string().nullable(), calificacionGeneral: z.number().nullable(), facilidadUso: z.number().nullable(), queFunciono: z.string().nullable(), queFallo: z.string().nullable(), sugerencia: z.string().nullable(), modulo: z.string().nullable(), dispositivo: z.string().nullable(), tipo: z.string().nullable(), descripcion: z.string().nullable(), estado: z.string(), respuesta: z.string().nullable() })) }),
    async handler(ctx) {
      if (!isAppOwner(ctx)) throw new Error("Solo el dueño de la app puede revisar las opiniones de los testers.");
      try {
        const rows = await ctx.db.select().from(schema.testerFeedback).orderBy(desc(schema.testerFeedback.createdAt)).limit(100);
        return { feedback: rows.map(r => ({ id: r.id, createdAt: r.createdAt.toISOString(), nombre: r.nombre, correo: r.correo, calificacionGeneral: r.calificacionGeneral, facilidadUso: r.facilidadUso, queFunciono: r.queFunciono, queFallo: r.queFallo, sugerencia: r.sugerencia, modulo: r.modulo, dispositivo: r.dispositivo, tipo: r.tipo, descripcion: r.descripcion, estado: r.estado ?? "por_revisar", respuesta: r.respuesta })) };
      } catch {
        // Columnas del canal aún no creadas (falta feedback-canal.sql):
        // se leen solo los campos viejos; el estado nace «Por revisar».
        const rows = await ctx.db.select({ id: schema.testerFeedback.id, createdAt: schema.testerFeedback.createdAt, nombre: schema.testerFeedback.nombre, correo: schema.testerFeedback.correo, calificacionGeneral: schema.testerFeedback.calificacionGeneral, facilidadUso: schema.testerFeedback.facilidadUso, queFunciono: schema.testerFeedback.queFunciono, queFallo: schema.testerFeedback.queFallo, sugerencia: schema.testerFeedback.sugerencia, modulo: schema.testerFeedback.modulo, dispositivo: schema.testerFeedback.dispositivo }).from(schema.testerFeedback).orderBy(desc(schema.testerFeedback.createdAt)).limit(100);
        return { feedback: rows.map(r => ({ id: r.id, createdAt: r.createdAt.toISOString(), nombre: r.nombre, correo: r.correo, calificacionGeneral: r.calificacionGeneral, facilidadUso: r.facilidadUso, queFunciono: r.queFunciono, queFallo: r.queFallo, sugerencia: r.sugerencia, modulo: r.modulo, dispositivo: r.dispositivo, tipo: null, descripcion: null, estado: "por_revisar", respuesta: null })) };
      }
    },
  }),

  // Evaluación de una opinión de tester (canal de dudas y mejoras): solo
  // el dueño de la app cambia el estado y escribe la respuesta que ve el
  // tester al consultar con su correo. Nada se construye desde aquí: el
  // estado es solo la evaluación; la decisión de construir se toma aparte.
  // Si las columnas del canal aún no existen (falta
  // supabase/feedback-canal.sql), se responde con el mensaje claro en vez
  // de fallar.
  setFeedbackStatus: defineAction({
    description: "Sets the evaluation state and the owner's reply for one tester feedback entry. App owner only.",
    request: z.object({ id: z.number(), householdId: z.number(), estado: z.enum(["por_revisar", "ya_existe", "error_confirmado", "mejora_aprobada", "descartado"]), respuesta: z.string().trim().max(2000).optional().nullable() }),
    response: okRes,
    async handler(ctx, args) {
      if (!isAppOwner(ctx)) throw new Error("Solo el dueño de la app puede evaluar las opiniones de los testers.");
      let updated: { id: number }[];
      try {
        updated = await ctx.db.update(schema.testerFeedback).set({ estado: args.estado, respuesta: args.respuesta?.trim() || null }).where(eq(schema.testerFeedback.id, args.id)).returning({ id: schema.testerFeedback.id });
      } catch {
        throw new Error("Para evaluar opiniones, ejecute supabase/feedback-canal.sql en Supabase.");
      }
      if (updated.length === 0) throw new Error("Opinión no encontrada.");
      // Al evaluar una opinión, su aviso en la campanilla ya no debe
      // aparecer: se marcan como leídas las notificaciones de opiniones
      // del dueño. La tabla notifications no guarda el id de la opinión,
      // así que se marcan las de tipo nueva_opinion (al abrir la cola ya
      // se marcaron todas; esto cubre el guardado directo). Nunca rompe
      // la evaluación: si la tabla aún no existe, se ignora.
      try { await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(and(eq(schema.notifications.userId, ctx.user.id), eq(schema.notifications.type, "nueva_opinion"))); } catch { /* tabla aún no creada */ }
      // Aviso al tester cuando se le responde: hasta hoy el tester solo
      // veía la respuesta si consultaba con su correo, así que una
      // respuesta guardada no le llegaba a nadie. Ahora su campanilla le
      // avisa en cada guardado con respuesta (también al re-guardar la
      // misma). Nunca rompe la evaluación: cualquier fallo se ignora.
      try {
        const respuesta = args.respuesta?.trim();
        if (respuesta) {
          const fb = (await ctx.db.select().from(schema.testerFeedback).where(eq(schema.testerFeedback.id, args.id)).limit(1))[0];
          const correo = (fb?.correo ?? "").trim().toLowerCase();
          if (correo) {
            const admin = supabaseAdmin();
            let testerId: string | null = null;
            let page = 1;
            for (;;) {
              const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 });
              if (error || !data) break;
              const users = data.users ?? [];
              const found = users.find((u) => (u.email ?? "").trim().toLowerCase() === correo);
              if (found) { testerId = found.id; break; }
              if (users.length < 100) break;
              page++;
            }
            if (testerId && testerId !== ctx.user.id) {
              const members = await ctx.db.select().from(schema.householdMembers).where(eq(schema.householdMembers.userId, testerId));
              const householdIds = Array.from(new Set(members.map((m) => m.householdId)));
              if (householdIds.length > 0) {
                await ctx.db.insert(schema.notifications).values(householdIds.map((householdId) => ({ householdId, userId: testerId as string, type: "respuesta_opinion" as const, title: "Respuesta a tu comentario", body: respuesta, amount: null, target: "inicio", isRead: 0 })));
              }
            }
          }
        }
      } catch { /* el aviso nunca rompe la evaluación */ }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  // Registro de usuarios de la app (para revisar cuántos usuarios hay):
  // consulta los usuarios de Supabase Auth desde el servidor (clave de
  // servicio, paginado) y los combina con los perfiles de la app para el
  // nombre. Solo el dueño de la app puede consultarlo. Un usuario sin perfil
  // aparece igual, con su correo y sus fechas: lo que se cuenta es quién ha
  // entrado a la app, no solo quién está en un hogar.
  listAppUsers: defineAction({
    description: "Lists the app users from Supabase Auth, newest first, with registration date and last sign-in.",
    request: z.object({ householdId: z.number().optional() }),
    response: z.object({ total: z.number(), users: z.array(z.object({ id: z.string(), name: z.string().nullable(), email: z.string().nullable(), createdAt: z.string(), lastSignInAt: z.string().nullable() })) }),
    async handler(ctx) {
      if (!isAppOwner(ctx)) throw new Error("Solo el dueño de la app puede revisar los usuarios de la app.");
      const admin = supabaseAdmin();
      const all: { id: string; email?: string | null; created_at: string; last_sign_in_at?: string | null; user_metadata?: Record<string, unknown> }[] = [];
      let page = 1;
      for (;;) {
        const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 });
        if (error) throw new Error("No se pudo consultar los usuarios de la app.");
        const users = data.users ?? [];
        all.push(...users);
        if (users.length < 100 || page >= 100) break;
        page++;
      }
      const ids = all.map(u => u.id);
      const names = new Map<string, string>();
      if (ids.length > 0) {
        const rows = await ctx.db.select().from(schema.profiles).where(inArray(schema.profiles.userId, ids));
        for (const r of rows) if (r.userId && r.name) names.set(r.userId, r.name);
      }
      const users = all.map(u => ({
        id: u.id,
        name: names.get(u.id) ?? (typeof u.user_metadata?.name === "string" ? (u.user_metadata.name as string) : null),
        email: u.email ?? null,
        createdAt: u.created_at,
        lastSignInAt: u.last_sign_in_at ?? null,
      })).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return { total: users.length, users };
    },
  }),
  // Analítica de uso de la prueba (2026-11-24, aprobada por Heriberto):
  // solo se registran el módulo (pantalla) y el botón (nombre de la
  // acción), con fecha y hora. NUNCA importes, conceptos, cuentas, fotos
  // ni ningún contenido de lo que el usuario guarda: estas dos listas son
  // el límite que el servidor impone, no solo una promesa. La tabla
  // usage_events vive en supabase/add-usage-events.sql (RLS denegación
  // total; solo el servidor con service_role). Sin la tabla, logUsage
  // devuelve saved:false en silencio: la analítica nunca interrumpe el
  // uso de la app. listUsage solo la ve el dueño de la app.
  logUsage: defineAction({
    description: "Registra un evento de uso de la prueba: solo el módulo y el botón (nombre de la acción). Nunca importes ni contenido.",
    request: z.object({ householdId: z.number(), module: z.string().max(40), action: z.string().max(40) }),
    response: z.object({ ok: z.boolean(), saved: z.boolean() }),
    async handler(ctx, args) {
      if (!USAGE_MODULES.includes(args.module) || !USAGE_ACTIONS.includes(args.action)) throw new Error("Módulo o acción no permitidos en la analítica de uso.");
      try {
        await ctx.db.execute(sql`INSERT INTO usage_events (household_id, user_id, module, action) VALUES (${args.householdId}, ${ctx.user.id}, ${args.module}, ${args.action})`);
        return { ok: true, saved: true };
      } catch { return { ok: true, saved: false }; }
    },
  }),
  listUsage: defineAction({
    description: "Analítica de uso de la prueba para el dueño: botones más usados de todos, por usuario (módulos y botones con conteos) y el detalle de cada acción.",
    request: z.object({ householdId: z.number().optional() }),
    response: z.object({
      tableMissing: z.boolean(),
      totals: z.array(z.object({ action: z.string(), count: z.number() })),
      users: z.array(z.object({ userId: z.string(), householdId: z.number(), total: z.number(), lastAt: z.string().nullable(), modules: z.array(z.object({ module: z.string(), count: z.number() })), actions: z.array(z.object({ action: z.string(), count: z.number() })) })),
      events: z.array(z.object({ userId: z.string(), householdId: z.number(), module: z.string(), action: z.string(), createdAt: z.string() })),
    }),
    async handler(ctx) {
      if (!isAppOwner(ctx)) throw new Error("Solo el dueño de la app puede revisar la analítica de uso.");
      try {
        const rowsOf = (res: unknown): Record<string, unknown>[] => {
          const r = res as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
          return Array.isArray(r) ? r : (r.rows ?? []);
        };
        const agg = rowsOf(await ctx.db.execute(sql`SELECT user_id, household_id, module, action, COUNT(*) AS n FROM usage_events GROUP BY user_id, household_id, module, action`));
        const recent = rowsOf(await ctx.db.execute(sql`SELECT user_id, household_id, module, action, created_at FROM usage_events ORDER BY created_at DESC LIMIT 200`));
        const byAction = new Map<string, number>();
        const byUser = new Map<string, { userId: string; householdId: number; total: number; lastAt: string | null; modules: Map<string, number>; actions: Map<string, number> }>();
        for (const row of agg) {
          const userId = String(row.user_id);
          const householdId = Number(row.household_id);
          const module = String(row.module);
          const action = String(row.action);
          const n = Number(row.n);
          byAction.set(action, (byAction.get(action) ?? 0) + n);
          let u = byUser.get(userId);
          if (!u) { u = { userId, householdId, total: 0, lastAt: null, modules: new Map(), actions: new Map() }; byUser.set(userId, u); }
          u.total += n;
          u.modules.set(module, (u.modules.get(module) ?? 0) + n);
          u.actions.set(action, (u.actions.get(action) ?? 0) + n);
        }
        const events = recent.map((row) => ({ userId: String(row.user_id), householdId: Number(row.household_id), module: String(row.module), action: String(row.action), createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at) }));
        for (const u of byUser.values()) {
          const last = events.find((e) => e.userId === u.userId);
          u.lastAt = last ? last.createdAt : null;
        }
        const sorted = (m: Map<string, number>, key: string): { [k: string]: string | number }[] =>
          [...m.entries()].sort((a, b) => b[1] - a[1]).map(([v, count]) => ({ [key]: v, count }));
        return {
          tableMissing: false,
          totals: sorted(byAction, "action") as { action: string; count: number }[],
          users: [...byUser.values()].sort((a, b) => b.total - a.total).map((u) => ({
            userId: u.userId, householdId: u.householdId, total: u.total, lastAt: u.lastAt,
            modules: sorted(u.modules, "module") as { module: string; count: number }[],
            actions: sorted(u.actions, "action") as { action: string; count: number }[],
          })),
          events,
        };
      } catch { return { tableMissing: true, totals: [], users: [], events: [] }; }
    },
  }),
  // Arqueo de cuentas (auditoría): recuento de lo que dice la app contra
  // lo contado en físico, por cada cuenta y en efectivo. El arqueo solo
  // muestra la diferencia; nunca cambia los saldos. Las líneas se guardan
  // con el saldo que decía la app al momento del arqueo. Solo el
  // administrador hace el arqueo en modo Familiar (lo verifica también el
  // despachador por membresía). Si falta correr supabase/cash-counts.sql,
  // guardar avisa y la lista sale vacía, sin romper la app.
  saveCashCount: defineAction({
    description: "Guarda un arqueo de cuentas: compara lo contado en físico con el saldo que dice la app, por cada cuenta y en efectivo, y guarda la diferencia sin cambiar los saldos. El renglón de efectivo compara el restante del sueldo (ingreso registrado menos lo gastado en el mes) con lo contado en físico; si no hay ingreso registrado, se compara contra el saldo en efectivo según la app.",
    request: z.object({ householdId: z.number(), lines: z.array(z.object({ accountId: z.number().nullable(), counted: z.number().min(0).max(999999999) })).min(1).max(100), note: z.string().max(200).default("") }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      await rateLimit("saveCashCount", 10, 60_000);
      const db = ctx.db;
      await requireCashCountAdmin(ctx, args.householdId);
      const balances = await appBalancesForHousehold(db, args.householdId);
      const byId = new Map(balances.rows.map(r => [r.accountId, r]));
      const seen = new Set<string>();
      const lines = args.lines.map(l => {
        const key = l.accountId == null ? "cash" : `acc-${l.accountId}`;
        if (seen.has(key)) throw new Error("Una cuenta aparece dos veces en el arqueo.");
        seen.add(key);
        const appBalance = l.accountId == null ? (balances.hasSalaryIncome ? balances.salaryRemaining : balances.cashApp) : byId.get(l.accountId)?.appBalance;
        if (appBalance == null) throw new Error("Una de las cuentas no pertenece a este hogar.");
        const counted = Math.round(l.counted * 100) / 100;
        return { accountId: l.accountId, accountName: l.accountId == null ? (balances.hasSalaryIncome ? "Efectivo (restante del sueldo)" : "Efectivo") : byId.get(l.accountId)!.accountName, appBalance, countedAmount: counted, difference: Math.round((counted - appBalance) * 100) / 100 };
      });
      const totalApp = Math.round(lines.reduce((s, l) => s + l.appBalance, 0) * 100) / 100;
      const totalCounted = Math.round(lines.reduce((s, l) => s + l.countedAmount, 0) * 100) / 100;
      const totalDiff = Math.round((totalCounted - totalApp) * 100) / 100;
      let countId: number;
      try {
        const [row] = await db.insert(schema.cashCounts).values({ householdId: args.householdId, createdByName: await inviterDisplayName(ctx, args.householdId), note: args.note || "", totalApp, totalCounted, totalDiff }).returning({ id: schema.cashCounts.id });
        if (!row) throw new Error("No se pudo guardar el arqueo.");
        countId = row.id;
        await db.insert(schema.cashCountLines).values(lines.map(l => ({ countId, accountId: l.accountId, accountName: l.accountName, appBalance: l.appBalance, countedAmount: l.countedAmount, difference: l.difference })));
      } catch (e) {
        if (e instanceof Error && /does not exist/i.test(e.message)) throw new Error("Para guardar el arqueo, primero ejecute supabase/cash-counts.sql en el SQL Editor de Supabase.");
        throw e;
      }
      await logActivity(ctx, args.householdId, "Arqueo de cuentas", `Diferencia total ${moneyShort(totalDiff)}`);
      ctx.invalidateQueries();
      return { ok: true, id: countId };
    },
  }),
  listCashCounts: defineAction({
    description: "Lists the saved cash counts (arqueos de efectivo) for the household, newest first, with their lines.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ counts: z.array(z.object({ id: z.number(), createdAt: z.string(), createdByName: z.string(), note: z.string(), totalApp: z.number(), totalCounted: z.number(), totalDiff: z.number(), lines: z.array(z.object({ accountId: z.number().nullable(), accountName: z.string(), appBalance: z.number(), countedAmount: z.number(), difference: z.number() })) })) }),
    async handler(ctx, args) {
      await requireCashCountAdmin(ctx, args.householdId);
      try {
        const counts = await ctx.db.select().from(schema.cashCounts).where(eq(schema.cashCounts.householdId, args.householdId)).orderBy(desc(schema.cashCounts.createdAt)).limit(50);
        if (counts.length === 0) return { counts: [] };
        const lines = await ctx.db.select().from(schema.cashCountLines).where(inArray(schema.cashCountLines.countId, counts.map(c => c.id)));
        return { counts: counts.map(c => ({ id: c.id, createdAt: c.createdAt.toISOString(), createdByName: c.createdByName, note: c.note, totalApp: c.totalApp, totalCounted: c.totalCounted, totalDiff: c.totalDiff, lines: lines.filter(l => l.countId === c.id).map(l => ({ accountId: l.accountId, accountName: l.accountName, appBalance: l.appBalance, countedAmount: l.countedAmount, difference: l.difference })) })) };
      } catch { return { counts: [] }; }
    },
  }),
  // Avisos dentro de la app (campanita + insignia del icono): cada usuario
  // ve solo sus propios avisos. Si la tabla aún no existe (falta correr
  // supabase/notifications.sql), la lista sale vacía y nada se rompe.
  listNotifications: defineAction({
    description: "Lists the current user's notifications for the household, newest first, with the unread count. It also includes the user's notifications from guest tandas (tandas they participate in without belonging to that household), so a tanda invitee sees their tanda notices in their own Personal bell even though their active household is their own.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ notifications: z.array(z.object({ id: z.number(), type: z.string(), title: z.string(), body: z.string(), amount: z.number().nullable(), target: z.string(), isRead: z.number(), createdAt: z.string() })), unreadCount: z.number() }),
    async handler(ctx, args) {
      try {
        // Reparación al abrir la campanilla: crea el aviso
        // `presupuesto_sugerido` para las categorías sin presupuesto que
        // ya estaban arriba del umbral antes de que existiera la regla
        // (ver ensureBudgetSuggestions). Va antes de leer las filas para
        // que los avisos creados salgan en esta misma respuesta.
        await ensureBudgetSuggestions(ctx, args.householdId);
        const hids = [...new Set([args.householdId, ...(await guestTandaHouseholdIds(ctx.db, ctx.user.id, ctx.user.email))])];
        const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.userId, ctx.user.id), inArray(schema.notifications.householdId, hids))).orderBy(desc(schema.notifications.createdAt)).limit(100);
        return { notifications: rows.map(r => ({ id: r.id, type: r.type, title: r.title, body: r.body, amount: r.amount ?? null, target: r.target, isRead: r.isRead, createdAt: r.createdAt.toISOString() })), unreadCount: rows.filter(r => !r.isRead).length };
      } catch { return { notifications: [], unreadCount: 0 }; }
    },
  }),
  markNotificationRead: defineAction({
    description: "Marks one of the current user's notifications as read. A budget-suggestion notice (presupuesto_sugerido) is NOT marked: it stays until the budget is created or the snooze is saved.",
    request: z.object({ id: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      try {
        // El aviso `presupuesto_sugerido` no se quita hasta actuar: ni
        // abrirlo ni marcarlo leído lo saca del panel; solo se resuelve
        // al crear el presupuesto o guardar la posposición
        // (resolveBudgetSuggestion).
        const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.id, args.id), eq(schema.notifications.userId, ctx.user.id))).limit(1);
        if (rows[0]?.type === "presupuesto_sugerido") { ctx.invalidateQueries(); return { ok: true }; }
        await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(and(eq(schema.notifications.id, args.id), eq(schema.notifications.userId, ctx.user.id)));
      } catch { /* tabla aún no creada */ }
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  markAllNotificationsRead: defineAction({
    description: "Marks all of the current user's notifications in the household as read (including their guest-tanda notifications, which are listed in their bell even when their active household is their own). Budget-suggestion notices (presupuesto_sugerido) are NOT marked: they stay until the budget is created or the snooze is saved.",
    request: z.object({ householdId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      try {
        const hids = [...new Set([args.householdId, ...(await guestTandaHouseholdIds(ctx.db, ctx.user.id, ctx.user.email))])];
        await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(and(eq(schema.notifications.userId, ctx.user.id), inArray(schema.notifications.householdId, hids), ne(schema.notifications.type, "presupuesto_sugerido")));
      } catch { /* tabla aún no creada */ }
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  // Avisos de opiniones de testers (campanita): cuando el dueño entra a
  // revisar las opiniones en Desarrollador → Opiniones de testers, las
  // notificaciones «Nueva opinión de tester» ya no deben aparecer en la
  // campanilla (ni distintivo ni entrada en el panel). Solo las de ese
  // tipo (nueva_opinion); los demás avisos (pago de tanda, actualización,
  // etc.) no se tocan. Solo el dueño de la app; la marca es persistente
  // en el servidor (isRead en la tabla notifications).
  markOpinionNotificationsRead: defineAction({
    description: "Marks the current user's tester-opinion notifications (nueva_opinion) as read. App owner only.",
    request: z.object({ householdId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      if (!isAppOwner(ctx)) throw new Error("Solo el dueño de la app puede revisar las opiniones de los testers.");
      try { await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(and(eq(schema.notifications.householdId, args.householdId), eq(schema.notifications.userId, ctx.user.id), eq(schema.notifications.type, "nueva_opinion"))); } catch { /* tabla aún no creada */ }
      ctx.invalidateQueries(); return { ok: true };
    },
  }),

  // Avisos de una tanda (campanita): cuando alguien abre el detalle de la
  // tanda, los avisos «Nuevo participante en la tanda» y los recordatorios
  // de pago de ESA tanda se marcan como leídos en el servidor y ya no
  // aparecen en la campanilla (ver client/src/lib/notifications.ts). Solo
  // esos tipos, ese destino (tandas) y esa tanda: los avisos de otra
  // tanda, de nuevo integrante en el hogar (destino hogar) y de pagos
  // quedan sin tocar. La tanda se busca por id dentro del hogar; si no
  // está (se borró), no hace nada y responde ok. Sin SQL nuevo. Vale
  // también para el invitado solo de tanda: sus avisos de esa tanda viven
  // en el hogar del invitador y se marcan aquí (el despachador permite la
  // acción a participantes de la tanda, no solo a miembros).
  markTandaParticipantNotificationsRead: defineAction({
    description: "Marks the current user's unread 'new tanda participant' notifications (nuevo_integrante, target tandas) and payment reminders (recordatorio_tanda) for one tanda as read.",
    request: z.object({ householdId: z.number(), tandaId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      try {
        const td = (await ctx.db.select().from(schema.tandas).where(and(eq(schema.tandas.id, args.tandaId), eq(schema.tandas.householdId, args.householdId))).limit(1))[0];
        if (!td) return { ok: true };
        const rows = await ctx.db.select().from(schema.notifications).where(and(eq(schema.notifications.householdId, args.householdId), eq(schema.notifications.userId, ctx.user.id), eq(schema.notifications.isRead, 0)));
        // El aviso no guarda el id de la tanda; el cuerpo lleva su
        // nombre con la frase fija que pone el servidor al aceptar
        // («{nombre} se unió a la tanda {tanda}.») o al recordar
        // («Recordatorio de pago de la tanda «{tanda}», periodo N»).
        const joinMarker = `se unió a la tanda ${td.name}.`;
        const reminderMarker = `tanda «${td.name}»`;
        const ids = rows.filter((r) => (r.type === "nuevo_integrante" && r.target === "tandas" && r.body.includes(joinMarker)) || (r.type === "recordatorio_tanda" && r.body.includes(reminderMarker))).map((r) => r.id);
        if (ids.length > 0) await ctx.db.update(schema.notifications).set({ isRead: 1 }).where(inArray(schema.notifications.id, ids));
      } catch { /* tabla aún no creada */ }
      ctx.invalidateQueries(); return { ok: true };
    },
  }),

  // ---- Reglas de auto-categorización y avisos periódicos ----
  listCategoryRules: defineAction({
    description: "Lists the household's auto-categorisation rules (if the concept contains the word, the category is filled automatically). Returns an empty list if the table has not been created yet.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ rules: z.array(z.object({ id: z.number(), keyword: z.string(), categoryId: z.number(), categoryName: z.string(), isActive: z.number(), createdByProfileId: z.number().nullable() })) }),
    async handler(ctx, args) {
      try {
        const rows = await ctx.db.select().from(schema.categoryRules).where(eq(schema.categoryRules.householdId, args.householdId)).orderBy(schema.categoryRules.id);
        const cats = await ctx.db.select().from(schema.categories).where(eq(schema.categories.householdId, args.householdId));
        const creators = await readRuleCreators(ctx.db, args.householdId);
        return { rules: rows.map(r => ({ id: r.id, keyword: r.keyword, categoryId: r.categoryId, categoryName: cats.find(c => c.id === r.categoryId)?.name ?? "Sin categoría", isActive: r.isActive, createdByProfileId: creators.get(r.id) ?? null })) };
      } catch { return { rules: [] }; }
    },
  }),
  saveCategoryRule: defineAction({
    description: "Creates or updates an auto-categorisation rule (keyword → category). If the table has not been created, it explains that supabase/category-rules.sql must be run first.",
    request: z.object({ id: z.number().optional(), householdId: z.number(), keyword: z.string().min(1).max(60), categoryId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const keyword = args.keyword.trim();
      if (!keyword) throw new Error("Escriba la palabra o frase de la regla.");
      const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, args.householdId));
      if (!cats.some(c => c.id === args.categoryId)) throw new Error("La categoría no pertenece a este hogar.");
      // M28: una regla no debe apuntar a una categoría archivada.
      if (cats.some(c => c.id === args.categoryId && c.isActive === 0)) throw new Error("La categoría de esta regla se archivó. Elija otra categoría.");
      try {
        if (args.id) {
          const rows = await db.select().from(schema.categoryRules).where(eq(schema.categoryRules.id, args.id)).limit(1);
          if (!rows[0] || rows[0].householdId !== args.householdId) throw new Error("Regla no encontrada.");
          await db.update(schema.categoryRules).set({ keyword, categoryId: args.categoryId }).where(eq(schema.categoryRules.id, args.id));
          ctx.invalidateQueries(); return { ok: true, id: args.id };
        }
        const [row] = await db.insert(schema.categoryRules).values({ householdId: args.householdId, keyword, categoryId: args.categoryId, isActive: 1 }).returning({ id: schema.categoryRules.id });
        if (!row) throw new Error("No se pudo guardar la regla.");
        try { const profs = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(and(eq(schema.profiles.householdId, args.householdId), eq(schema.profiles.userId, ctx.user.id))); const creatorId = profs[0]?.id ?? null; if (creatorId != null) await db.execute(sql`UPDATE category_rules SET created_by_profile_id = ${creatorId} WHERE id = ${row.id}`); } catch { /* columna aún no creada */ }
        ctx.invalidateQueries(); return { ok: true, id: row.id };
      } catch (e) {
        if (String(e).includes("does not exist")) throw new Error("Para guardar reglas, primero ejecute supabase/category-rules.sql en el SQL Editor de Supabase.");
        throw e;
      }
    },
  }),
  deleteCategoryRule: defineAction({
    description: "Deletes an auto-categorisation rule of the household. Only the household admin or the profile that created the rule can delete it.",
    request: z.object({ id: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const rows = await db.select().from(schema.categoryRules).where(eq(schema.categoryRules.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("Registro no encontrado.");
      const hid = ctx.householdId;
      if (hid == null) throw new Error("No se pudo determinar el hogar de esta acción.");
      await requireRowHousehold(db, schema.categoryRules, args.id, hid, "La regla indicada");
      if (ctx.userRole !== "admin") {
        let creator: number | null = null;
        try {
          const res = (await db.execute(sql`SELECT created_by_profile_id FROM category_rules WHERE id = ${args.id}`)) as unknown as { rows?: { created_by_profile_id: number | null }[] } | { created_by_profile_id: number | null }[];
          const list = Array.isArray(res) ? res : (res.rows ?? []);
          creator = list[0]?.created_by_profile_id ?? null;
        } catch { creator = null; }
        if (creator == null) throw new Error("Solo el administrador del hogar o quien creó esta regla puede borrarla.");
        const profs = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(and(eq(schema.profiles.householdId, row.householdId), eq(schema.profiles.userId, ctx.user.id)));
        if (!profs.some(p => p.id === creator)) throw new Error("Solo el administrador del hogar o quien creó esta regla puede borrarla.");
      }
      try { await db.delete(schema.categoryRules).where(eq(schema.categoryRules.id, args.id)); } catch { /* tabla aún no creada: no había reglas */ }
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  // ---- Gastos recurrentes (primera mejora del benchmark v2) ----
  listRecurringRules: defineAction({
    description: "Lists the household's recurring-expense rules with their next due date and needsReview flag, and the pending occurrences waiting for confirmation. Returns empty lists if the tables have not been created yet.",
    request: z.object({ householdId: z.number() }),
    response: z.object({
      rules: z.array(z.object({ id: z.number(), concept: z.string(), amount: z.number(), accountId: z.number(), accountName: z.string().nullable(), categoryId: z.number().nullable(), categoryName: z.string().nullable(), frequency: z.enum(["weekly", "biweekly", "monthly"]), dayOfMonth: z.number().nullable(), weekday: z.number().nullable(), startDate: z.string(), endDate: z.string().nullable(), lastPromptedDate: z.string().nullable(), isActive: z.number(), needsReview: z.boolean(), nextDueDate: z.string().nullable(), visibility: z.enum(["private", "shared"]) })),
      pending: z.array(z.object({ id: z.number(), ruleId: z.number(), dueDate: z.string(), concept: z.string(), amount: z.number(), accountId: z.number(), accountName: z.string().nullable(), categoryId: z.number().nullable(), categoryName: z.string().nullable() })),
    }),
    async handler(ctx, args) {
      try {
        const db = ctx.db;
        const todayUtc = new Date().toISOString().slice(0, 10);
        const rules = await db.select().from(schema.recurringRules).where(eq(schema.recurringRules.householdId, args.householdId)).orderBy(schema.recurringRules.id);
        const accs = await db.select().from(schema.accounts).where(eq(schema.accounts.householdId, args.householdId));
        const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, args.householdId));
        const ruleIds = rules.map((r) => r.id);
        const occs = ruleIds.length > 0
          ? await db.select().from(schema.recurringOccurrences).where(and(inArray(schema.recurringOccurrences.ruleId, ruleIds), eq(schema.recurringOccurrences.status, "pending"))).orderBy(schema.recurringOccurrences.dueDate)
          : [];
        const ruleById = new Map(rules.map((r) => [r.id, r]));
        return {
          rules: rules.map((r) => {
            const account = accs.find((a) => a.id === r.accountId);
            const category = r.categoryId != null ? cats.find((c) => c.id === r.categoryId) : undefined;
            // M28: una categoría archivada cuenta como ausente: la regla
            // queda en «revisar» hasta elegir otra categoría o restaurar.
            const categoryActive = category != null && category.isActive !== 0;
            return {
              id: r.id, concept: r.concept, amount: r.amount, accountId: r.accountId,
              accountName: account?.name ?? null,
              categoryId: r.categoryId ?? null, categoryName: categoryActive ? category.name : null,
              frequency: r.frequency, dayOfMonth: r.dayOfMonth ?? null, weekday: r.weekday ?? null,
              startDate: r.startDate, endDate: r.endDate ?? null, lastPromptedDate: r.lastPromptedDate ?? null,
              isActive: r.isActive,
              needsReview: !account || (r.categoryId != null && !categoryActive),
              nextDueDate: recurringDueDates(r, todayUtc, ymdAddDays(todayUtc, 366))[0] ?? null,
              visibility: r.visibility,
            };
          }),
          pending: occs.map((o) => {
            const r = ruleById.get(o.ruleId)!;
            const account = accs.find((a) => a.id === r.accountId);
            const category = r.categoryId != null ? cats.find((c) => c.id === r.categoryId) : undefined;
            return { id: o.id, ruleId: o.ruleId, dueDate: o.dueDate, concept: r.concept, amount: r.amount, accountId: r.accountId, accountName: account?.name ?? null, categoryId: r.categoryId ?? null, categoryName: category != null && category.isActive !== 0 ? category.name : null };
          }),
        };
      } catch { return { rules: [], pending: [] }; }
    },
  }),
  saveRecurringRule: defineAction({
    description: "Creates or updates a recurring-expense rule (weekly, biweekly or monthly). If the table has not been created, it explains that supabase/recurring-rules.sql must be run first.",
    request: z.object({ id: z.number().optional(), householdId: z.number(), concept: z.string().min(1).max(200), amount: z.number().positive().max(100_000_000), accountId: z.number(), categoryId: z.number().nullable().optional(), frequency: z.enum(["weekly", "biweekly", "monthly"]), dayOfMonth: z.number().int().min(1).max(31).nullable().optional(), weekday: z.number().int().min(0).max(6).nullable().optional(), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), visibility: vis.optional(), lastPromptedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const concept = args.concept.trim();
      if (!concept) throw new Error("Escriba el concepto del gasto recurrente.");
      if (!ymdParts(args.startDate)) throw new Error("La fecha de inicio no es válida.");
      if (args.endDate && args.endDate < args.startDate) throw new Error("La fecha de término no puede ser anterior a la de inicio.");
      if (args.frequency === "monthly" && (args.dayOfMonth == null || args.dayOfMonth < 1 || args.dayOfMonth > 31)) throw new Error("Elija el día del mes (1 a 31).");
      if (args.frequency === "weekly" && (args.weekday == null || args.weekday < 0 || args.weekday > 6)) throw new Error("Elija el día de la semana.");
      const acc = (await db.select().from(schema.accounts).where(eq(schema.accounts.id, args.accountId)).limit(1))[0];
      if (!acc || acc.householdId !== args.householdId) throw new Error("La cuenta indicada no pertenece a este hogar.");
      if (args.categoryId != null) {
        const cat = (await db.select().from(schema.categories).where(eq(schema.categories.id, args.categoryId)).limit(1))[0];
        if (!cat || cat.householdId !== args.householdId) throw new Error("La categoría indicada no pertenece a este hogar.");
        if (cat.isActive === 0) throw new Error("La categoría de esta regla se archivó. Elija otra categoría.");
      }
      const values = {
        householdId: args.householdId, concept, amount: Math.round(args.amount * 100) / 100,
        accountId: args.accountId, categoryId: args.categoryId ?? null,
        frequency: args.frequency,
        dayOfMonth: args.frequency === "monthly" ? (args.dayOfMonth ?? null) : null,
        weekday: args.frequency === "weekly" ? (args.weekday ?? null) : null,
        startDate: args.startDate, endDate: args.endDate ?? null,
        visibility: args.visibility ?? "shared",
      };
      try {
        if (args.id) {
          await requireRowHousehold(db, schema.recurringRules, args.id, args.householdId, "La regla indicada");
          await db.update(schema.recurringRules).set(values).where(eq(schema.recurringRules.id, args.id));
          ctx.invalidateQueries(); return { ok: true, id: args.id };
        }
        const [row] = await db.insert(schema.recurringRules).values({ ...values, lastPromptedDate: args.lastPromptedDate ?? null, isActive: 1, createdBy: ctx.user.id }).returning({ id: schema.recurringRules.id });
        if (!row) throw new Error("No se pudo guardar la regla.");
        ctx.invalidateQueries(); return { ok: true, id: row.id };
      } catch (e) {
        if (String(e).includes("does not exist")) throw new Error("Para crear gastos recurrentes, primero ejecute supabase/recurring-rules.sql en el SQL Editor de Supabase.");
        throw e;
      }
    },
  }),
  deleteRecurringRule: defineAction({
    description: "Deletes a recurring-expense rule and its pending occurrences. Movements already created from it stay.",
    request: z.object({ id: z.number(), householdId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      try {
        await requireRowHousehold(db, schema.recurringRules, args.id, args.householdId, "La regla indicada");
        await db.delete(schema.recurringOccurrences).where(and(eq(schema.recurringOccurrences.ruleId, args.id), eq(schema.recurringOccurrences.status, "pending")));
        await db.delete(schema.recurringRules).where(eq(schema.recurringRules.id, args.id));
      } catch (e) {
        if (String(e).includes("does not exist")) { ctx.invalidateQueries(); return { ok: true }; }
        throw e;
      }
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  setRecurringRuleActive: defineAction({
    description: "Pauses or resumes a recurring-expense rule. A paused rule creates no new notices; pending occurrences stay until confirmed or skipped.",
    request: z.object({ id: z.number(), householdId: z.number(), isActive: z.number().int().min(0).max(1) }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      try {
        await requireRowHousehold(db, schema.recurringRules, args.id, args.householdId, "La regla indicada");
        await db.update(schema.recurringRules).set({ isActive: args.isActive }).where(eq(schema.recurringRules.id, args.id));
      } catch (e) {
        if (String(e).includes("does not exist")) throw new Error("Para usar gastos recurrentes, primero ejecute supabase/recurring-rules.sql en el SQL Editor de Supabase.");
        throw e;
      }
      ctx.invalidateQueries(); return { ok: true };
    },
  }),
  checkDueRecurring: defineAction({
    description: "Creates one pending occurrence (and one bell notice) per overdue due date of the household's active recurring rules, up to today. Idempotent: a second call creates nothing. Never blocks the app.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ created: z.number() }),
    async handler(ctx, args) {
      return checkDueRecurringInternal(ctx, args.householdId);
    },
  }),
  confirmRecurringOccurrence: defineAction({
    description: "Confirms a pending recurring occurrence: creates the normal expense movement (same amount, account, category and concept; date = due date) and marks the occurrence confirmed with its movement id. Confirming twice returns the same movement, never a second one.",
    request: z.object({ householdId: z.number(), occurrenceId: z.number() }),
    response: z.object({ ok: z.literal(true), movementId: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; movementId: number }> {
      const db = ctx.db;
      const occ = (await db.select().from(schema.recurringOccurrences).where(eq(schema.recurringOccurrences.id, args.occurrenceId)).limit(1))[0];
      if (!occ) throw new Error("Aviso no encontrado.");
      if (occ.status === "confirmed") {
        if (occ.movementId != null) return { ok: true as const, movementId: occ.movementId };
        throw new Error("Este aviso ya se confirmó.");
      }
      if (occ.status === "skipped") throw new Error("Esta fecha ya se omitió; la regla sigue viva para las siguientes fechas.");
      const rule = (await db.select().from(schema.recurringRules).where(eq(schema.recurringRules.id, occ.ruleId)).limit(1))[0];
      if (!rule || rule.householdId !== args.householdId) throw new Error("Regla no encontrada.");
      const acc = (await db.select().from(schema.accounts).where(eq(schema.accounts.id, rule.accountId)).limit(1))[0];
      if (!acc || acc.householdId !== args.householdId) throw new Error("La cuenta de esta regla ya no existe. Corrija la regla en Gastos recurrentes.");
      if (rule.categoryId != null) {
        const cat = (await db.select().from(schema.categories).where(eq(schema.categories.id, rule.categoryId)).limit(1))[0];
        if (!cat || cat.householdId !== args.householdId) throw new Error("La categoría de esta regla ya no existe. Corrija la regla en Gastos recurrentes.");
        // M28: no se crean gastos con una categoría archivada; la regla
        // queda en «revisar» hasta elegir otra categoría o restaurar.
        if (cat.isActive === 0) throw new Error("La categoría de esta regla se archivó. Corrija la regla en Gastos recurrentes.");
      }
      const profs = await db.select().from(schema.profiles).where(and(eq(schema.profiles.householdId, args.householdId), eq(schema.profiles.userId, ctx.user.id)));
      // El importe de la regla va en la moneda de su cuenta (alcance B):
      // al confirmar se convierte al momento con la tasa del día y se
      // guarda el equivalente en moneda del hogar con su original.
      const convRec = await convertAccountAmount(db, args.householdId, rule.accountId, rule.amount);
      const [mv] = await db.insert(schema.movements).values({ householdId: args.householdId, type: "expense", amount: convRec.equivalent, concept: rule.concept, accountId: rule.accountId, toAccountId: null, categoryId: rule.categoryId ?? null, subcategory: null, date: occ.dueDate, visibility: rule.visibility, profileId: profs[0]?.id ?? null, receiptBlobKey: null, reversalOfId: null }).returning({ id: schema.movements.id });
      if (!mv) throw new Error("No se pudo registrar el gasto.");
      if (convRec.accountCurrency !== convRec.householdCurrency && convRec.rate != null) await writeMovementFx(db, mv.id, { originalAmount: rule.amount, originalCurrency: convRec.accountCurrency, exchangeRate: convRec.rate, exchangeRateDate: convRec.rateDate, transferToAmount: null });
      await db.update(schema.recurringOccurrences).set({ status: "confirmed", movementId: mv.id, resolvedAt: new Date() }).where(eq(schema.recurringOccurrences.id, occ.id));
      await markRecurringNotifRead(ctx, args.householdId, rule, occ.dueDate);
      await logActivity(ctx, args.householdId, "Gasto recurrente confirmado", `${rule.concept} · $${rule.amount}`);
      await checkMovementAlerts(ctx, { householdId: args.householdId, movementId: mv.id, type: "expense", amount: convRec.equivalent, categoryId: rule.categoryId ?? null, visibility: rule.visibility, date: occ.dueDate });
      ctx.invalidateQueries();
      return { ok: true as const, movementId: mv.id };
    },
  }),
  skipRecurringOccurrence: defineAction({
    description: "Skips one pending recurring occurrence: only that date is skipped, the rule stays alive for the next dates. Skipping twice is fine.",
    request: z.object({ householdId: z.number(), occurrenceId: z.number() }),
    response: okRes,
    async handler(ctx, args): Promise<Ok> {
      const db = ctx.db;
      const occ = (await db.select().from(schema.recurringOccurrences).where(eq(schema.recurringOccurrences.id, args.occurrenceId)).limit(1))[0];
      if (!occ) throw new Error("Aviso no encontrado.");
      if (occ.status === "skipped") { ctx.invalidateQueries(); return { ok: true }; }
      if (occ.status === "confirmed") throw new Error("Esta fecha ya se registró como gasto.");
      const rule = (await db.select().from(schema.recurringRules).where(eq(schema.recurringRules.id, occ.ruleId)).limit(1))[0];
      if (!rule || rule.householdId !== args.householdId) throw new Error("Regla no encontrada.");
      await db.update(schema.recurringOccurrences).set({ status: "skipped", resolvedAt: new Date() }).where(eq(schema.recurringOccurrences.id, occ.id));
      await markRecurringNotifRead(ctx, args.householdId, rule, occ.dueDate);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
  importMovements: defineAction({
    description: "Imports movements from a CSV file (already reviewed on screen). Duplicates (same date, concept, amount and type as an existing active movement) are skipped. No alerts are created on import.",
    request: z.object({ householdId: z.number(), movements: z.array(z.object({ type: z.enum(["income", "expense", "transfer", "debt_payment"]), amount: z.number().positive().max(100000000), concept: z.string().min(1).max(200), categoryId: z.number().nullable().optional(), subcategory: z.string().max(60).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), visibility: z.enum(["shared", "private"]).default("shared"), accountId: z.number().nullable().optional() })).min(1).max(500) }),
    response: z.object({ ok: z.boolean(), imported: z.number(), skipped: z.number(), total: z.number() }),
    async handler(ctx, args) {
      await rateLimit("importMovements", 5, 60_000);
      const db = ctx.db;
      const cats = await db.select().from(schema.categories).where(eq(schema.categories.householdId, args.householdId));
      const accs = await db.select().from(schema.accounts).where(eq(schema.accounts.householdId, args.householdId));
      const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
      const existing = await db.select().from(schema.movements).where(eq(schema.movements.householdId, args.householdId));
      const reversedIds = new Set(existing.filter(m => m.reversalOfId != null).map(m => m.reversalOfId as number));
      const keys = new Set(existing.filter(m => m.reversalOfId == null && !reversedIds.has(m.id)).map(m => `${m.date}|${norm(m.concept)}|${m.amount}|${m.type}`));
      let imported = 0, skipped = 0;
      const values: { householdId: number; type: string; amount: number; concept: string; accountId: number | null; toAccountId: number | null; categoryId: number | null; subcategory: string | null; date: string; visibility: string; profileId: string | null }[] = [];
      for (const mv of args.movements) {
        const key = `${mv.date}|${norm(mv.concept)}|${Math.round(mv.amount * 100) / 100}|${mv.type}`;
        if (keys.has(key)) { skipped++; continue; }
        keys.add(key);
        values.push({ householdId: args.householdId, type: mv.type, amount: Math.round(mv.amount * 100) / 100, concept: mv.concept.trim(), accountId: mv.accountId != null && accs.some(a => a.id === mv.accountId) ? mv.accountId : null, toAccountId: null, categoryId: mv.categoryId != null && cats.some(c => c.id === mv.categoryId && c.isActive !== 0) ? mv.categoryId : null, subcategory: mv.subcategory || null, date: mv.date, visibility: mv.visibility, profileId: null });
        imported++;
      }
      if (values.length > 0) {
        await db.insert(schema.movements).values(values as never);
        await logActivity(ctx, args.householdId, "Movimientos importados", `${values.length} movimiento(s) desde CSV`);
      }
      ctx.invalidateQueries();
      return { ok: true, imported, skipped, total: args.movements.length };
    },
  }),
  // ---- Respaldo del hogar (seguro 2, paso 5: guardar respaldo;
  // paso 6: versión 2 con facturas, validaciones SAT, DIOT, arqueos,
  // reglas y propuestas) ----
  // Junta TODO el hogar en un JSON versionado (versión 2) para que el
  // administrador lo guarde en su dispositivo y lo restablezca si los
  // datos se borran o se dañan (paso 6). Solo el administrador puede
  // exportar: el archivo trae los datos de TODOS los integrantes,
  // incluidos los movimientos privados ajenos, que un integrante no ve.
  // El despachador exige membresía (rama genérica de householdId) y el
  // conjunto ADMIN_ONLY exige el rol; el handler vuelve a comprobarlo.
  // El JSON NUNCA trae credenciales, tokens ni datos de otros hogares:
  // sin invitation_tokens, sin invitations pendientes, sin membresías
  // (se reconstruyen desde profiles.userId + profiles.role), sin
  // activity_log, sin notificaciones, sin tester_feedback y sin las
  // tablas de seguridad (rate_limits, auth_lockouts). Las fotos de los
  // comprobantes NO van en el archivo: movements.receiptBlobKey y
  // tandaPayments.proofBlobKey son solo la clave en el almacén; si el
  // almacén se borra, las fotos se pierden aunque el JSON se conserve.
  // Desde la versión 2 SÍ van las facturas (invoices con su estado SAT),
  // las corridas de validación SAT (sat_validations con sus renglones de
  // metadata), los ajustes DIOT por proveedor (diot_providers), los
  // arqueos (cash_counts con sus líneas), las reglas de
  // auto-categorización (category_rules) y las propuestas de ajuste
  // (spending_adjustments). Las tres primeras viven fuera del esquema
  // Drizzle: se leen con SQL directo tolerante, igual que las demás
  // columnas fuera del esquema; sin el SQL, la sección llega vacía y el
  // restablecimiento lo avisa como datos que faltan por asignar.
  // Lo que vive solo en el dispositivo
  // (localStorage: tema, PIN, Face ID/huella, recordatorio de IVA,
  // orden del cajón) tampoco va: es por dispositivo, no del hogar.
  // Las columnas que viven fuera del esquema Drizzle (fecha límite e
  // importancia de fondos y metas, conversión de moneda, IVA y marca
  // deducible de movimientos, extras de presupuestos, moneda de
  // cuentas, régimen y premium del hogar) se leen con SQL directo
  // tolerante, igual que getOverview: sin el SQL, quedan en nulo o en
  // su valor por defecto y el respaldo no se rompe.
  exportHouseholdBackup: defineAction({
    description: "Exports the whole household as a versioned JSON backup (version 2): household, accounts, movements, funds, fund movements, goals, goal plans, budgets, categories, profiles, tandas (with participants, payments, fines, votes, deliveries, fund entries and organizer ratings), agreements (with votes), patrimony, recurring rules (with occurrences), invoices (with SAT status), SAT validation runs (with metadata rows), DIOT provider settings, cash counts (with lines), auto-categorization rules, spending adjustment proposals and household settings. Admin only: the backup contains every member's data, including private rows. It never includes credentials, tokens or data from other households.",
    request: z.object({ householdId: z.number().int().positive() }),
    response: z.object({
      version: z.literal(2),
      exportedAt: z.string(),
      household: z.object({ id: z.number(), ownerUserId: z.string().nullable(), name: z.string(), currency: z.string(), cutoffDay: z.number(), contributionRule: z.string(), approvalRule: z.string(), approvalThreshold: z.number(), mode: z.string(), createdAt: z.string() }),
      accounts: z.array(z.object({ id: z.number(), name: z.string(), type: z.string(), visibility: z.string(), initialBalance: z.number(), ownerProfileId: z.number().nullable(), currency: z.string().nullable(), initialBalanceOriginal: z.number().nullable(), createdAt: z.string() })),
      movements: z.array(z.object({ id: z.number(), type: z.string(), amount: z.number(), concept: z.string(), accountId: z.number().nullable(), toAccountId: z.number().nullable(), categoryId: z.number().nullable(), subcategory: z.string().nullable(), date: z.string(), visibility: z.string(), profileId: z.number().nullable(), receiptBlobKey: z.string().nullable(), reversalOfId: z.number().nullable(), createdAt: z.string(), budgetId: z.number().nullable(), splitGroupId: z.string().nullable(), originalAmount: z.number().nullable(), originalCurrency: z.string().nullable(), exchangeRate: z.number().nullable(), exchangeRateDate: z.string().nullable(), transferToAmount: z.number().nullable(), taxRate: z.number().nullable(), taxAmount: z.number().nullable(), isDeductible: z.boolean().nullable() })),
      funds: z.array(z.object({ id: z.number(), name: z.string(), targetAmount: z.number().nullable(), targetDate: z.string().nullable(), importance: z.number(), visibility: z.string(), createdAt: z.string() })),
      fundMovements: z.array(z.object({ id: z.number(), fundId: z.number(), type: z.string(), amount: z.number(), date: z.string(), note: z.string().nullable(), accountId: z.number().nullable(), originalAmount: z.number().nullable() })),
      goals: z.array(z.object({ id: z.number(), name: z.string(), targetAmount: z.number(), savedAmount: z.number(), targetDate: z.string().nullable(), visibility: z.string(), importance: z.number(), createdAt: z.string() })),
      goalPlans: z.array(z.object({ id: z.number(), goalId: z.number(), monthlyAmount: z.number(), months: z.number(), startMonth: z.string(), dueDay: z.number(), fundId: z.number().nullable(), status: z.string(), createdAt: z.string() })),
      budgets: z.array(z.object({ id: z.number(), categoryId: z.number(), month: z.string(), amount: z.number(), visibility: z.string(), subcategory: z.string().nullable(), includePriorExpenses: z.boolean(), startDate: z.string().nullable(), createdAt: z.string().nullable() })),
      categories: z.array(z.object({ id: z.number(), name: z.string(), kind: z.string(), isSystem: z.number(), isActive: z.number(), subcategories: z.array(z.string()), apartado: z.string().nullable(), apartadoSubs: z.record(z.string(), z.string()).nullable() })),
      profiles: z.array(z.object({ id: z.number(), userId: z.string().nullable(), name: z.string(), email: z.string().nullable(), kind: z.string(), dependentType: z.string().nullable(), lastName: z.string().nullable(), role: z.string(), monthlyIncome: z.number(), fixedCommitments: z.number(), createdAt: z.string() })),
      tandas: z.array(z.object({
        id: z.number(), name: z.string(), participantCount: z.number(), amountPerQuincena: z.number(), startDate: z.string(), organizerProfileId: z.number().nullable(), organizerName: z.string().nullable(), frequency: z.string(), cadenceDays: z.number(), drawMode: z.string(), coverageRule: z.string(), fineAmount: z.number(), turnsLocked: z.number(), treasurerProfileId: z.number().nullable(), substituteProfileId: z.number().nullable(), meetingDay: z.string(), createdAt: z.string(),
        participants: z.array(z.object({ id: z.number(), name: z.string(), email: z.string().nullable(), drawOrder: z.number().nullable(), cardLast4: z.string().nullable(), joinedDate: z.string().nullable(), role: z.string(), excluded: z.number(), fixedDrawOrder: z.number().nullable() })),
        payments: z.array(z.object({ id: z.number(), participantId: z.number(), quincenaIndex: z.number(), status: z.string(), reminderSent: z.number(), paidDate: z.string().nullable(), proofBlobKey: z.string().nullable(), verified: z.number(), fineAmount: z.number(), proofAmount: z.number().nullable(), mpOrderId: z.string().nullable() })),
        fines: z.array(z.object({ id: z.number(), participantId: z.number(), quincenaIndex: z.number(), amount: z.number(), reason: z.string(), status: z.string(), createdAt: z.string() })),
        votes: z.array(z.object({ id: z.number(), targetParticipantId: z.number(), voterName: z.string(), vote: z.string(), reason: z.string().nullable(), createdAt: z.string() })),
        deliveries: z.array(z.object({ id: z.number(), quincenaIndex: z.number(), receiverId: z.number().nullable(), organizerConfirmed: z.number(), receiverConfirmed: z.number(), organizerConfirmedAt: z.string().nullable(), receiverConfirmedAt: z.string().nullable() })),
        fundEntries: z.array(z.object({ id: z.number(), participantId: z.number().nullable(), kind: z.string(), amount: z.number(), note: z.string().nullable(), createdAt: z.string() })),
        ratings: z.array(z.object({ id: z.number(), raterName: z.string(), stars: z.number(), comment: z.string().nullable(), createdAt: z.string() })),
      })),
      agreements: z.array(z.object({ id: z.number(), title: z.string(), description: z.string(), status: z.string(), createdAt: z.string(), votes: z.array(z.object({ id: z.number(), profileId: z.number(), vote: z.string() })) })),
      patrimony: z.array(z.object({ id: z.number(), name: z.string(), kind: z.string(), category: z.string(), value: z.number(), owner: z.string().nullable(), createdAt: z.string(), createdByProfileId: z.number().nullable() })),
      recurrents: z.array(z.object({ id: z.number(), concept: z.string(), amount: z.number(), accountId: z.number(), categoryId: z.number().nullable(), frequency: z.string(), dayOfMonth: z.number().nullable(), weekday: z.number().nullable(), startDate: z.string(), endDate: z.string().nullable(), lastPromptedDate: z.string().nullable(), visibility: z.string(), isActive: z.number(), createdBy: z.string().nullable(), createdAt: z.string(), occurrences: z.array(z.object({ id: z.number(), dueDate: z.string(), status: z.string(), movementId: z.number().nullable(), resolvedAt: z.string().nullable(), createdAt: z.string() })) })),
      invoices: z.array(z.object({ id: z.number(), uuid: z.string(), issuedDate: z.string(), issuerRfc: z.string(), issuerName: z.string().nullable(), receiverRfc: z.string(), receiverName: z.string().nullable(), cfdiType: z.string(), serie: z.string().nullable(), folio: z.string().nullable(), subtotal: z.number(), discount: z.number(), total: z.number(), currency: z.string(), vatAmount: z.number(), vatWithheld: z.number(), iepsAmount: z.number(), taxRate: z.number().nullable(), cfdiUse: z.string().nullable(), paymentForm: z.string().nullable(), paymentMethod: z.string().nullable(), conceptsCount: z.number(), firstConcept: z.string().nullable(), movementId: z.number().nullable(), linkedAt: z.string().nullable(), createdByProfileId: z.number().nullable(), createdAt: z.string().nullable(), satStatus: z.string().nullable(), satVerifiedAt: z.string().nullable(), satCancelledAt: z.string().nullable(), satTotal: z.number().nullable() })),
      satValidations: z.array(z.object({ id: z.number(), month: z.string(), fileName: z.string(), uploadedAt: z.string(), uploadedByProfileId: z.number().nullable(), status: z.string(), confirmedAt: z.string().nullable(), confirmedByProfileId: z.number().nullable(), rowsCount: z.number(), matchedCount: z.number(), vigenteCount: z.number(), canceladaCount: z.number(), noCoincideCount: z.number(), sinMetadataCount: z.number(), soloSatCount: z.number(), analysis: z.unknown().nullable(), metadataRows: z.array(z.object({ id: z.number(), uuid: z.string(), issuerRfc: z.string(), issuerName: z.string().nullable(), total: z.number(), issuedDate: z.string(), status: z.string(), cancelledAt: z.string().nullable(), efecto: z.string().nullable(), matchedInvoiceId: z.number().nullable() })) })),
      diotProviders: z.array(z.object({ issuerRfc: z.string(), operationType: z.string(), thirdPartyType: z.string(), borderRegion: z.string().nullable() })),
      cashCounts: z.array(z.object({ id: z.number(), createdByName: z.string(), note: z.string(), totalApp: z.number(), totalCounted: z.number(), totalDiff: z.number(), createdAt: z.string(), lines: z.array(z.object({ id: z.number(), accountId: z.number().nullable(), accountName: z.string(), appBalance: z.number(), countedAmount: z.number(), difference: z.number() })) })),
      categoryRules: z.array(z.object({ id: z.number(), keyword: z.string(), categoryId: z.number(), isActive: z.number(), createdAt: z.string() })),
      spendingAdjustments: z.array(z.object({ id: z.number(), goalId: z.number(), month: z.string(), kind: z.string(), status: z.string(), overCategoryId: z.number().nullable(), overCategoryName: z.string(), overAmount: z.number(), cuts: z.array(z.object({ categoryId: z.number(), name: z.string(), amount: z.number(), newBudget: z.number().nullable() }).passthrough()), newMonthlyAmount: z.number().nullable(), newMonths: z.number().nullable(), extendedMonths: z.number(), coversAll: z.number(), note: z.string(), createdAt: z.string() })),
      settings: z.object({ mode: z.string(), currency: z.string(), cutoffDay: z.number(), contributionRule: z.string(), approvalRule: z.string(), approvalThreshold: z.number(), taxRegime: z.enum(["resico", "actividad_empresarial"]).nullable(), taxRegimeSetAt: z.string().nullable(), isPremium: z.boolean(), premiumUntil: z.string().nullable() }),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      const hid = ctx.householdId ?? args.householdId;
      if (hid == null) throw new Error("No pertenece a este hogar.");
      if (ctx.userRole !== "admin") throw new Error("Solo el administrador del hogar puede guardar el respaldo.");
      await rateLimit(`export-backup:${ctx.user.id}`, 10, 60_000);
      const hhRows = await db.select().from(schema.households).where(eq(schema.households.id, hid)).limit(1);
      const hh = hhRows[0];
      if (!hh) throw new Error("Hogar no encontrado.");
      const iso = (v: unknown): string => toIsoString(v) ?? "";
      const isoOrNull = (v: unknown): string | null => toIsoString(v);
      // Filas del hogar, en orden de id para que el archivo sea estable.
      const accountsR = await db.select().from(schema.accounts).where(eq(schema.accounts.householdId, hid)).orderBy(schema.accounts.id);
      const categoriesR = await db.select().from(schema.categories).where(eq(schema.categories.householdId, hid)).orderBy(schema.categories.id);
      // Apartados 50/30/20: se respalda solo la etiqueta GUARDADA (sin
      // SQL, null y el defecto por nombre se re-deriva al restaurar).
      const catApartadosBackup = await readCategoryApartados(db, hid);
      const movementsR = await db.select().from(schema.movements).where(eq(schema.movements.householdId, hid)).orderBy(schema.movements.id);
      const budgetsR = await db.select().from(schema.budgets).where(eq(schema.budgets.householdId, hid)).orderBy(schema.budgets.id);
      const fundsR = await db.select({ id: schema.funds.id, householdId: schema.funds.householdId, name: schema.funds.name, targetAmount: schema.funds.targetAmount, visibility: schema.funds.visibility, createdAt: schema.funds.createdAt }).from(schema.funds).where(eq(schema.funds.householdId, hid)).orderBy(schema.funds.id);
      const fundMovementsR = await db.select().from(schema.fundMovements).where(eq(schema.fundMovements.householdId, hid)).orderBy(schema.fundMovements.id);
      const goalsR = await db.select().from(schema.goals).where(eq(schema.goals.householdId, hid)).orderBy(schema.goals.id);
      const goalPlansR = await db.select().from(schema.goalPlans).where(eq(schema.goalPlans.householdId, hid)).orderBy(schema.goalPlans.id);
      const profilesR = await db.select().from(schema.profiles).where(eq(schema.profiles.householdId, hid)).orderBy(schema.profiles.id);
      const tandasR = await db.select().from(schema.tandas).where(eq(schema.tandas.householdId, hid)).orderBy(schema.tandas.id);
      const agreementsR = await db.select().from(schema.agreements).where(eq(schema.agreements.householdId, hid)).orderBy(schema.agreements.id);
      const patrimonyR = await db.select().from(schema.patrimonyItems).where(eq(schema.patrimonyItems.householdId, hid)).orderBy(schema.patrimonyItems.id);
      const recurringRulesR = await db.select().from(schema.recurringRules).where(eq(schema.recurringRules.householdId, hid)).orderBy(schema.recurringRules.id);
      // Detalle de tandas y acuerdos (tablas sin householdId propio se
      // resuelven por sus llaves: agreementId, ruleId).
      const tandaParticipantsR = await db.select().from(schema.tandaParticipants).where(eq(schema.tandaParticipants.householdId, hid)).orderBy(schema.tandaParticipants.id);
      const tandaPaymentsR = await db.select().from(schema.tandaPayments).where(eq(schema.tandaPayments.householdId, hid)).orderBy(schema.tandaPayments.id);
      const tandaFinesR = await db.select().from(schema.tandaFines).where(eq(schema.tandaFines.householdId, hid)).orderBy(schema.tandaFines.id);
      const tandaVotesR = await db.select().from(schema.tandaVotes).where(eq(schema.tandaVotes.householdId, hid)).orderBy(schema.tandaVotes.id);
      const tandaDeliveriesR = await db.select().from(schema.tandaDeliveries).where(eq(schema.tandaDeliveries.householdId, hid)).orderBy(schema.tandaDeliveries.id);
      const tandaFundEntriesR = await db.select().from(schema.tandaFundEntries).where(eq(schema.tandaFundEntries.householdId, hid)).orderBy(schema.tandaFundEntries.id);
      const organizerRatingsR = await db.select().from(schema.organizerRatings).where(eq(schema.organizerRatings.householdId, hid)).orderBy(schema.organizerRatings.id);
      const agreementIds = agreementsR.map(a => a.id);
      const agreementVotesR = agreementIds.length > 0 ? await db.select().from(schema.agreementVotes).where(inArray(schema.agreementVotes.agreementId, agreementIds)).orderBy(schema.agreementVotes.id) : [];
      const ruleIds = recurringRulesR.map(r => r.id);
      const occurrencesR = ruleIds.length > 0 ? await db.select().from(schema.recurringOccurrences).where(inArray(schema.recurringOccurrences.ruleId, ruleIds)).orderBy(schema.recurringOccurrences.id) : [];
      // Columnas fuera del esquema Drizzle: lectura tolerante, igual que
      // getOverview (mismos ayudantes donde existen).
      const accFx = accountsR.length > 0 ? await readAccountFx(db, hid) : new Map<number, AccountFx>();
      const fundMvFx = fundMovementsR.length > 0 ? await readFundMovementFx(db, hid) : new Map<number, number>();
      const mvFx = movementsR.length > 0 ? await readMovementFx(db, hid) : new Map<number, MovementFx>();
      const mvTax = movementsR.length > 0 ? await readMovementTax(db, hid) : new Map<number, MovementTax>();
      const mvDed = movementsR.length > 0 ? await readMovementDeductible(db, hid) : new Map<number, boolean | null>();
      const patrimonyCreators = patrimonyR.length > 0 ? await readPatrimonyCreators(db, hid) : new Map<number, number>();
      const taxSettings = await readHouseholdTaxSettings(db, hid);
      const fundDates = new Map<number, string>();
      const fundImportances = new Map<number, number>();
      if (fundsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, target_date, importance FROM funds WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; target_date: string | null; importance: number | null }[] } | { id: number; target_date: string | null; importance: number | null }[];
          for (const row of rowsOfSql<{ id: number; target_date: string | null; importance: number | null }>(res)) {
            if (row.target_date != null) fundDates.set(row.id, row.target_date);
            if (row.importance != null) fundImportances.set(row.id, row.importance);
          }
        } catch { /* columnas aún no creadas */ }
      }
      const goalImportances = new Map<number, number>();
      if (goalsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, importance FROM goals WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; importance: number | null }[] } | { id: number; importance: number | null }[];
          for (const row of rowsOfSql<{ id: number; importance: number | null }>(res)) if (row.importance != null) goalImportances.set(row.id, row.importance);
        } catch { /* columna aún no creada */ }
      }
      const mvBudgetIds = new Map<number, number>();
      const mvSplitGroups = new Map<number, string>();
      if (movementsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, budget_id, split_group_id FROM movements WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; budget_id: number | null; split_group_id: string | null }[] } | { id: number; budget_id: number | null; split_group_id: string | null }[];
          for (const row of rowsOfSql<{ id: number; budget_id: number | null; split_group_id: string | null }>(res)) {
            if (row.budget_id != null) mvBudgetIds.set(row.id, row.budget_id);
            if (row.split_group_id != null) mvSplitGroups.set(row.id, row.split_group_id);
          }
        } catch { /* columnas aún no creadas */ }
      }
      const budgetExtras = new Map<number, { subcategory: string | null; includePriorExpenses: boolean; startDate: string | null; createdAt: string | null }>();
      if (budgetsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, subcategory, include_prior_expenses, created_at, start_date FROM budgets WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; subcategory: string | null; include_prior_expenses: boolean | null; created_at: string | Date | null; start_date: string | Date | null }[] } | { id: number; subcategory: string | null; include_prior_expenses: boolean | null; created_at: string | Date | null; start_date: string | Date | null }[];
          for (const row of rowsOfSql<{ id: number; subcategory: string | null; include_prior_expenses: boolean | null; created_at: string | Date | null; start_date: string | Date | null }>(res)) {
            budgetExtras.set(row.id, { subcategory: row.subcategory ?? null, includePriorExpenses: row.include_prior_expenses ?? true, startDate: toDateStr(row.start_date), createdAt: toIsoString(row.created_at) });
          }
        } catch { /* columnas aún no creadas */ }
      }
      const participantDrawOrder = new Map<number, number>();
      if (tandaParticipantsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, fixed_draw_order FROM tanda_participants WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; fixed_draw_order: number | null }[] } | { id: number; fixed_draw_order: number | null }[];
          for (const row of rowsOfSql<{ id: number; fixed_draw_order: number | null }>(res)) if (row.fixed_draw_order != null) participantDrawOrder.set(row.id, row.fixed_draw_order);
        } catch { /* columna aún no creada */ }
      }
      const paymentExtras = new Map<number, { proofAmount: number | null; mpOrderId: string | null }>();
      if (tandaPaymentsR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, proof_amount, mp_order_id FROM tanda_payments WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number; proof_amount: number | null; mp_order_id: string | null }[] } | { id: number; proof_amount: number | null; mp_order_id: string | null }[];
          for (const row of rowsOfSql<{ id: number; proof_amount: number | null; mp_order_id: string | null }>(res)) paymentExtras.set(row.id, { proofAmount: row.proof_amount ?? null, mpOrderId: row.mp_order_id ?? null });
        } catch { /* columnas aún no creadas */ }
      }
      const byTanda = <T extends { tandaId: number }>(rows: T[]) => {
        const m = new Map<number, T[]>();
        for (const r of rows) { const list = m.get(r.tandaId) ?? []; list.push(r); m.set(r.tandaId, list); }
        return m;
      };
      const participantsByTanda = byTanda(tandaParticipantsR);
      const paymentsByTanda = byTanda(tandaPaymentsR);
      const finesByTanda = byTanda(tandaFinesR);
      const votesByTanda = byTanda(tandaVotesR);
      const deliveriesByTanda = byTanda(tandaDeliveriesR);
      const fundEntriesByTanda = byTanda(tandaFundEntriesR);
      const ratingsByTanda = byTanda(organizerRatingsR);
      const agreementVotesByAgreement = new Map<number, typeof agreementVotesR>();
      for (const v of agreementVotesR) { const list = agreementVotesByAgreement.get(v.agreementId) ?? []; list.push(v); agreementVotesByAgreement.set(v.agreementId, list); }
      const occurrencesByRule = new Map<number, typeof occurrencesR>();
      for (const o of occurrencesR) { const list = occurrencesByRule.get(o.ruleId) ?? []; list.push(o); occurrencesByRule.set(o.ruleId, list); }
      // ---- Secciones nuevas de la versión 2 (paso 6) ----
      // Facturas con su estado SAT (lectura tolerante: readInvoices ya
      // devuelve [] sin la tabla; el estado SAT va aparte, también
      // tolerante: sin esas columnas, satStatus llega nulo).
      const invoicesR = await readInvoices(db, hid);
      const invoiceSat = new Map<number, { satStatus: string | null; satVerifiedAt: string | null; satCancelledAt: string | null; satTotal: number | null }>();
      if (invoicesR.length > 0) {
        try {
          const res = (await db.execute(sql`SELECT id, sat_status, sat_verified_at, sat_cancelled_at, sat_total FROM invoices WHERE household_id = ${hid}`)) as unknown as { rows?: { id: number | string; sat_status: string | null; sat_verified_at: string | Date | null; sat_cancelled_at: string | Date | null; sat_total: number | null }[] } | { id: number | string; sat_status: string | null; sat_verified_at: string | Date | null; sat_cancelled_at: string | Date | null; sat_total: number | null }[];
          for (const row of rowsOfSql<{ id: number | string; sat_status: string | null; sat_verified_at: string | Date | null; sat_cancelled_at: string | Date | null; sat_total: number | null }>(res)) {
            invoiceSat.set(Number(row.id), { satStatus: row.sat_status ?? null, satVerifiedAt: toIsoString(row.sat_verified_at), satCancelledAt: row.sat_cancelled_at == null ? null : String(row.sat_cancelled_at).slice(0, 10), satTotal: row.sat_total ?? null });
          }
        } catch { /* columnas aún no creadas */ }
      }
      // Corridas de validación SAT con sus renglones de metadata
      // (tablas fuera del esquema Drizzle: SQL directo tolerante).
      const satValidationsR: SatValidationDbRow[] = [];
      const satMetadataByValidation = new Map<number, SatMetadataDbRow[]>();
      try {
        const res = (await db.execute(sql`SELECT * FROM sat_validations WHERE household_id = ${hid} ORDER BY id`)) as unknown as { rows?: SatValidationDbRow[] } | SatValidationDbRow[];
        for (const row of rowsOfSql<SatValidationDbRow>(res)) satValidationsR.push(row);
        for (const v of satValidationsR) {
          try { satMetadataByValidation.set(Number(v.id), await readSatMetadataRows(db, Number(v.id))); } catch { satMetadataByValidation.set(Number(v.id), []); }
        }
      } catch { /* tablas aún no creadas */ }
      // Ajustes DIOT por proveedor (tabla fuera del esquema Drizzle).
      const diotProvidersR: { issuerRfc: string; operationType: string; thirdPartyType: string; borderRegion: string | null }[] = [];
      try {
        const res = (await db.execute(sql`SELECT issuer_rfc, operation_type, third_party_type, border_region FROM diot_providers WHERE household_id = ${hid} ORDER BY issuer_rfc`)) as unknown as { rows?: { issuer_rfc: string; operation_type: string; third_party_type: string; border_region: string | null }[] } | { issuer_rfc: string; operation_type: string; third_party_type: string; border_region: string | null }[];
        for (const row of rowsOfSql<{ issuer_rfc: string; operation_type: string; third_party_type: string; border_region: string | null }>(res)) {
          diotProvidersR.push({ issuerRfc: row.issuer_rfc, operationType: row.operation_type, thirdPartyType: row.third_party_type, borderRegion: row.border_region ?? null });
        }
      } catch { /* tabla aún no creada */ }
      // Arqueos con sus líneas, reglas de auto-categorización y
      // propuestas de ajuste (tablas en el esquema Drizzle, pero con
      // lectura tolerante: sin la migración, la sección llega vacía).
      let cashCountsR: typeof schema.cashCounts.$inferSelect[] = [];
      let cashCountLinesR: typeof schema.cashCountLines.$inferSelect[] = [];
      try {
        cashCountsR = await db.select().from(schema.cashCounts).where(eq(schema.cashCounts.householdId, hid)).orderBy(schema.cashCounts.id);
        const countIds = cashCountsR.map(c => c.id);
        cashCountLinesR = countIds.length > 0 ? await db.select().from(schema.cashCountLines).where(inArray(schema.cashCountLines.countId, countIds)).orderBy(schema.cashCountLines.id) : [];
      } catch { cashCountsR = []; cashCountLinesR = []; }
      let categoryRulesR: typeof schema.categoryRules.$inferSelect[] = [];
      try { categoryRulesR = await db.select().from(schema.categoryRules).where(eq(schema.categoryRules.householdId, hid)).orderBy(schema.categoryRules.id); } catch { categoryRulesR = []; }
      let spendingAdjustmentsR: typeof schema.spendingAdjustments.$inferSelect[] = [];
      try { spendingAdjustmentsR = await db.select().from(schema.spendingAdjustments).where(eq(schema.spendingAdjustments.householdId, hid)).orderBy(schema.spendingAdjustments.id); } catch { spendingAdjustmentsR = []; }
      const cashCountLinesByCount = new Map<number, typeof cashCountLinesR>();
      for (const l of cashCountLinesR) { const list = cashCountLinesByCount.get(l.countId) ?? []; list.push(l); cashCountLinesByCount.set(l.countId, list); }
      const parseCuts = (raw: string): { categoryId: number; name: string; amount: number; newBudget: number | null }[] => {
        try {
          const v: unknown = JSON.parse(raw);
          if (!Array.isArray(v)) return [];
          return v.filter((c): c is { categoryId: number; name: string; amount: number; newBudget?: number | null } => typeof c === "object" && c !== null && typeof (c as { categoryId?: unknown }).categoryId === "number").map(c => ({ categoryId: c.categoryId, name: typeof c.name === "string" ? c.name : "", amount: typeof c.amount === "number" ? c.amount : 0, newBudget: typeof c.newBudget === "number" ? c.newBudget : null }));
        } catch { return []; }
      };
      const satAnalysisOf = (raw: SatValidationDbRow["analysis_json"]): unknown => {
        if (raw == null) return null;
        if (typeof raw !== "string") return raw;
        try { return JSON.parse(raw) as unknown; } catch { return raw; }
      };
      const satDate = (v: string | Date | null): string | null => (v == null ? null : (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)));
      const parseSubcategories = (raw: string): string[] => {
        try { const v: unknown = JSON.parse(raw); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
      };
      const backup = {
        version: 2 as const,
        exportedAt: new Date().toISOString(),
        household: { id: hh.id, ownerUserId: hh.ownerUserId ?? null, name: hh.name, currency: hh.currency, cutoffDay: hh.cutoffDay, contributionRule: hh.contributionRule, approvalRule: hh.approvalRule, approvalThreshold: hh.approvalThreshold, mode: hh.mode, createdAt: iso(hh.createdAt) },
        accounts: accountsR.map(a => { const fx = accFx.get(a.id); return { id: a.id, name: a.name, type: a.type, visibility: a.visibility, initialBalance: a.initialBalance, ownerProfileId: a.ownerProfileId ?? null, currency: fx?.currency ?? null, initialBalanceOriginal: fx?.initialBalanceOriginal ?? null, createdAt: iso(a.createdAt) }; }),
        movements: movementsR.map(m => { const fx = mvFx.get(m.id); const tax = mvTax.get(m.id); return { id: m.id, type: m.type, amount: m.amount, concept: m.concept, accountId: m.accountId ?? null, toAccountId: m.toAccountId ?? null, categoryId: m.categoryId ?? null, subcategory: m.subcategory ?? null, date: m.date, visibility: m.visibility, profileId: m.profileId ?? null, receiptBlobKey: m.receiptBlobKey ?? null, reversalOfId: m.reversalOfId ?? null, createdAt: iso(m.createdAt), budgetId: mvBudgetIds.get(m.id) ?? null, splitGroupId: mvSplitGroups.get(m.id) ?? null, originalAmount: fx?.originalAmount ?? null, originalCurrency: fx?.originalCurrency ?? null, exchangeRate: fx?.exchangeRate ?? null, exchangeRateDate: fx?.exchangeRateDate ?? null, transferToAmount: fx?.transferToAmount ?? null, taxRate: tax?.taxRate ?? null, taxAmount: tax?.taxAmount ?? null, isDeductible: mvDed.get(m.id) ?? null }; }),
        funds: fundsR.map(f => ({ id: f.id, name: f.name, targetAmount: f.targetAmount ?? null, targetDate: fundDates.get(f.id) ?? null, importance: fundImportances.get(f.id) ?? 3, visibility: f.visibility, createdAt: iso(f.createdAt) })),
        fundMovements: fundMovementsR.map(fm => ({ id: fm.id, fundId: fm.fundId, type: fm.type, amount: fm.amount, date: fm.date, note: fm.note ?? null, accountId: fm.accountId ?? null, originalAmount: fundMvFx.get(fm.id) ?? null })),
        goals: goalsR.map(g => ({ id: g.id, name: g.name, targetAmount: g.targetAmount, savedAmount: g.savedAmount, targetDate: g.targetDate ?? null, visibility: g.visibility, importance: goalImportances.get(g.id) ?? 3, createdAt: iso(g.createdAt) })),
        goalPlans: goalPlansR.map(p => ({ id: p.id, goalId: p.goalId, monthlyAmount: p.monthlyAmount, months: p.months, startMonth: p.startMonth, dueDay: p.dueDay, fundId: p.fundId ?? null, status: p.status, createdAt: iso(p.createdAt) })),
        budgets: budgetsR.map(b => { const extra = budgetExtras.get(b.id); return { id: b.id, categoryId: b.categoryId, month: b.month, amount: b.amount, visibility: b.visibility, subcategory: extra?.subcategory ?? null, includePriorExpenses: extra?.includePriorExpenses ?? true, startDate: extra?.startDate ?? null, createdAt: extra?.createdAt ?? null }; }),
        categories: categoriesR.map(c => { const storedAp = catApartadosBackup.byId.get(c.id); return { id: c.id, name: c.name, kind: c.kind, isSystem: c.isSystem, isActive: c.isActive, subcategories: parseSubcategories(c.subcategories), apartado: storedAp?.apartado ?? null, apartadoSubs: storedAp?.apartadoSubs ? parseApartadoSubs(storedAp.apartadoSubs) : null }; }),
        profiles: profilesR.map(p => ({ id: p.id, userId: p.userId ?? null, name: p.name, email: p.email ?? null, kind: p.kind, dependentType: p.dependentType ?? null, lastName: p.lastName ?? null, role: p.role, monthlyIncome: p.monthlyIncome, fixedCommitments: p.fixedCommitments, createdAt: iso(p.createdAt) })),
        tandas: tandasR.map(t => ({
          id: t.id, name: t.name, participantCount: t.participantCount, amountPerQuincena: t.amountPerQuincena, startDate: t.startDate, organizerProfileId: t.organizerProfileId ?? null, organizerName: t.organizerName ?? null, frequency: t.frequency, cadenceDays: t.cadenceDays, drawMode: t.drawMode, coverageRule: t.coverageRule, fineAmount: t.fineAmount, turnsLocked: t.turnsLocked, treasurerProfileId: t.treasurerProfileId ?? null, substituteProfileId: t.substituteProfileId ?? null, meetingDay: t.meetingDay, createdAt: iso(t.createdAt),
          participants: (participantsByTanda.get(t.id) ?? []).map(p => ({ id: p.id, name: p.name, email: p.email ?? null, drawOrder: p.drawOrder ?? null, cardLast4: p.cardLast4 ?? null, joinedDate: p.joinedDate ?? null, role: p.role, excluded: p.excluded, fixedDrawOrder: participantDrawOrder.get(p.id) ?? null })),
          payments: (paymentsByTanda.get(t.id) ?? []).map(p => { const extra = paymentExtras.get(p.id); return { id: p.id, participantId: p.participantId, quincenaIndex: p.quincenaIndex, status: p.status, reminderSent: p.reminderSent, paidDate: p.paidDate ?? null, proofBlobKey: p.proofBlobKey ?? null, verified: p.verified, fineAmount: p.fineAmount, proofAmount: extra?.proofAmount ?? null, mpOrderId: extra?.mpOrderId ?? null }; }),
          fines: (finesByTanda.get(t.id) ?? []).map(f => ({ id: f.id, participantId: f.participantId, quincenaIndex: f.quincenaIndex, amount: f.amount, reason: f.reason, status: f.status, createdAt: iso(f.createdAt) })),
          votes: (votesByTanda.get(t.id) ?? []).map(v => ({ id: v.id, targetParticipantId: v.targetParticipantId, voterName: v.voterName, vote: v.vote, reason: v.reason ?? null, createdAt: iso(v.createdAt) })),
          deliveries: (deliveriesByTanda.get(t.id) ?? []).map(d => ({ id: d.id, quincenaIndex: d.quincenaIndex, receiverId: d.receiverId ?? null, organizerConfirmed: d.organizerConfirmed, receiverConfirmed: d.receiverConfirmed, organizerConfirmedAt: isoOrNull(d.organizerConfirmedAt), receiverConfirmedAt: isoOrNull(d.receiverConfirmedAt) })),
          fundEntries: (fundEntriesByTanda.get(t.id) ?? []).map(e => ({ id: e.id, participantId: e.participantId ?? null, kind: e.kind, amount: e.amount, note: e.note ?? null, createdAt: iso(e.createdAt) })),
          ratings: (ratingsByTanda.get(t.id) ?? []).map(r => ({ id: r.id, raterName: r.raterName, stars: r.stars, comment: r.comment ?? null, createdAt: iso(r.createdAt) })),
        })),
        agreements: agreementsR.map(a => ({ id: a.id, title: a.title, description: a.description, status: a.status, createdAt: iso(a.createdAt), votes: (agreementVotesByAgreement.get(a.id) ?? []).map(v => ({ id: v.id, profileId: v.profileId, vote: v.vote })) })),
        patrimony: patrimonyR.map(p => ({ id: p.id, name: p.name, kind: p.kind, category: p.category, value: p.value, owner: p.owner ?? null, createdAt: iso(p.createdAt), createdByProfileId: patrimonyCreators.get(p.id) ?? null })),
        recurrents: recurringRulesR.map(r => ({ id: r.id, concept: r.concept, amount: r.amount, accountId: r.accountId, categoryId: r.categoryId ?? null, frequency: r.frequency, dayOfMonth: r.dayOfMonth ?? null, weekday: r.weekday ?? null, startDate: r.startDate, endDate: r.endDate ?? null, lastPromptedDate: r.lastPromptedDate ?? null, visibility: r.visibility, isActive: r.isActive, createdBy: r.createdBy ?? null, createdAt: iso(r.createdAt), occurrences: (occurrencesByRule.get(r.id) ?? []).map(o => ({ id: o.id, dueDate: o.dueDate, status: o.status, movementId: o.movementId ?? null, resolvedAt: isoOrNull(o.resolvedAt), createdAt: iso(o.createdAt) })) })),
        invoices: invoicesR.map(inv => { const sat = invoiceSat.get(inv.id); return { id: inv.id, uuid: inv.uuid, issuedDate: inv.issuedDate, issuerRfc: inv.issuerRfc, issuerName: inv.issuerName, receiverRfc: inv.receiverRfc, receiverName: inv.receiverName, cfdiType: inv.cfdiType, serie: inv.serie, folio: inv.folio, subtotal: inv.subtotal, discount: inv.discount, total: inv.total, currency: inv.currency, vatAmount: inv.vatAmount, vatWithheld: inv.vatWithheld, iepsAmount: inv.iepsAmount, taxRate: inv.taxRate, cfdiUse: inv.cfdiUse, paymentForm: inv.paymentForm, paymentMethod: inv.paymentMethod, conceptsCount: inv.conceptsCount, firstConcept: inv.firstConcept, movementId: inv.movementId, linkedAt: inv.linkedAt, createdByProfileId: inv.createdByProfileId, createdAt: inv.createdAt, satStatus: sat?.satStatus ?? null, satVerifiedAt: sat?.satVerifiedAt ?? null, satCancelledAt: sat?.satCancelledAt ?? null, satTotal: sat?.satTotal ?? null }; }),
        satValidations: satValidationsR.map(v => ({ id: Number(v.id), month: v.month, fileName: v.file_name, uploadedAt: toIsoString(v.uploaded_at) ?? "", uploadedByProfileId: v.uploaded_by_profile_id == null ? null : Number(v.uploaded_by_profile_id), status: v.status, confirmedAt: toIsoString(v.confirmed_at), confirmedByProfileId: v.confirmed_by_profile_id == null ? null : Number(v.confirmed_by_profile_id), rowsCount: v.rows_count, matchedCount: v.matched_count, vigenteCount: v.vigente_count, canceladaCount: v.cancelada_count, noCoincideCount: v.no_coincide_count, sinMetadataCount: v.sin_metadata_count, soloSatCount: v.solo_sat_count, analysis: satAnalysisOf(v.analysis_json), metadataRows: (satMetadataByValidation.get(Number(v.id)) ?? []).map(m => ({ id: Number(m.id), uuid: m.uuid, issuerRfc: m.issuer_rfc, issuerName: m.issuer_name ?? null, total: m.total, issuedDate: satDate(m.issued_date) ?? "", status: m.status, cancelledAt: satDate(m.cancelled_at), efecto: m.efecto ?? null, matchedInvoiceId: m.matched_invoice_id == null ? null : Number(m.matched_invoice_id) })) })),
        diotProviders: diotProvidersR,
        cashCounts: cashCountsR.map(c => ({ id: c.id, createdByName: c.createdByName, note: c.note, totalApp: c.totalApp, totalCounted: c.totalCounted, totalDiff: c.totalDiff, createdAt: iso(c.createdAt), lines: (cashCountLinesByCount.get(c.id) ?? []).map(l => ({ id: l.id, accountId: l.accountId ?? null, accountName: l.accountName, appBalance: l.appBalance, countedAmount: l.countedAmount, difference: l.difference })) })),
        categoryRules: categoryRulesR.map(r => ({ id: r.id, keyword: r.keyword, categoryId: r.categoryId, isActive: r.isActive, createdAt: iso(r.createdAt) })),
        spendingAdjustments: spendingAdjustmentsR.map(a => ({ id: a.id, goalId: a.goalId, month: a.month, kind: a.kind, status: a.status, overCategoryId: a.overCategoryId ?? null, overCategoryName: a.overCategoryName, overAmount: a.overAmount, cuts: parseCuts(a.cuts), newMonthlyAmount: a.newMonthlyAmount ?? null, newMonths: a.newMonths ?? null, extendedMonths: a.extendedMonths, coversAll: a.coversAll, note: a.note, createdAt: iso(a.createdAt) })),
        settings: { mode: hh.mode, currency: hh.currency, cutoffDay: hh.cutoffDay, contributionRule: hh.contributionRule, approvalRule: hh.approvalRule, approvalThreshold: hh.approvalThreshold, taxRegime: taxSettings.taxRegime, taxRegimeSetAt: taxSettings.taxRegimeSetAt, isPremium: isPremiumHousehold(taxSettings), premiumUntil: taxSettings.premiumUntil },
      };
      await logActivity(ctx, hid, "Respaldo guardado", `Respaldo v2: ${accountsR.length} cuentas, ${movementsR.length} movimientos, ${tandasR.length} tandas.`);
      // Paso 7: al guardar un respaldo, el aviso de recordatorio se
      // cierra (sin leer → leído). Nunca bloquea el exporte.
      await markBackupReminderNotifsRead(ctx, hid);
      return backup;
    },
  }),
  // ---- Restablecer desde respaldo (seguro 2, paso 6) ----
  // Crea un hogar NUEVO con los datos de un respaldo (versión 1 o 2).
  // Nunca sobrescribe el hogar actual: cada restablecimiento crea su
  // propio hogar, así que restablecer dos veces el mismo archivo da dos
  // hogares. El archivo debe ser de quien restablece (household.
  // ownerUserId === usuario que llama); si es de otra cuenta, se
  // rechaza. El hogar nuevo nace SIN premium aunque el archivo lo
  // traiga: el premium se verifica aparte, nunca por el archivo.
  // Miembros (decisión 5, mecanismo): se restablecen TODOS los perfiles
  // con sus datos (el userId queda como dato, para que la atribución de
  // sus movimientos sobreviva), pero la membresía (householdMembers, la
  // única que da acceso) solo se crea para quien restablece, como
  // administrador. Los demás perfiles no tienen acceso hasta que se les
  // vuelva a invitar; al aceptar la invitación, respondInvitation los
  // vincula por correo con el perfil ya restablecido, sin duplicarlo.
  // Versiones (decisión 7): la versión 1 se actualiza y se sobrecarga —
  // las secciones que no trae se listan como «datos que faltan por
  // asignar» en la vista previa y en el resultado; la versión 2 es la
  // completa. Versiones más nuevas que la app, desconocidas o archivos
  // mal formados se rechazan con mensaje claro.
  // Fotos (decisión 1): el archivo nunca trae las fotos, solo la clave.
  // Al restablecer se comprueba qué claves siguen en el almacén (una
  // lista por carpeta); las que ya no están quedan sin comprobante y se
  // listan en el resultado. Si la comprobación no es viable, todos los
  // comprobantes del archivo se listan como perdidos.
  // Si algo falla a mitad de la escritura, el hogar parcial se borra
  // (deleteHouseholdCompletely + las tablas que esa función no cubre:
  // reglas, recurrentes, facturas, validaciones SAT y DIOT) y se
  // devuelve el error: nunca queda un hogar a medias. Las fotos del
  // hogar viejo no se tocan: el borrado solo lista las carpetas del
  // hogar nuevo, y las claves restablecidas apuntan a las carpetas del
  // hogar viejo.
  // La acción NO pasa por la rama genérica del despachador (el hogar aún
  // no existe): el despachador solo exige estar autenticado, como
  // createGeneralInvitation; la propiedad del archivo la comprueba el
  // handler. Límite: 3 restablecimientos por minuto por usuario y
  // archivo de 4 MB como máximo.
  importHouseholdBackup: defineAction({
    description: "Restores a household from a versioned JSON backup (version 1 or 2) into a NEW household that the caller owns. Never overwrites the current household. The backup must belong to the caller (household.ownerUserId must match); files from another account are rejected. The new household is created without premium even if the backup had it. Only the caller becomes a member (admin); the other profiles are restored as data so their movements keep their attribution, and they regain access only when re-invited. Version 1 backups are upgraded: the sections they lack are reported as missing data. Receipt photos are never in the file: their keys are checked against storage and the missing ones are reported.",
    request: z.object({ backup: z.string().min(1).max(MAX_BACKUP_BYTES) }),
    response: z.object({
      ok: z.literal(true),
      householdId: z.number(),
      householdName: z.string(),
      restoredVersion: z.literal(2),
      migratedFromVersion: z.number().nullable(),
      counts: z.object({ accounts: z.number(), movements: z.number(), funds: z.number(), fundMovements: z.number(), goals: z.number(), goalPlans: z.number(), budgets: z.number(), categories: z.number(), profiles: z.number(), tandas: z.number(), agreements: z.number(), patrimony: z.number(), recurrents: z.number(), invoices: z.number(), satValidations: z.number(), diotProviders: z.number(), cashCounts: z.number(), categoryRules: z.number(), spendingAdjustments: z.number() }),
      missingSections: z.array(z.string()),
      lostReceipts: z.array(z.object({ kind: z.string(), concept: z.string(), amount: z.number(), date: z.string().nullable() })),
      reinviteNames: z.array(z.string()),
      warnings: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db;
      await rateLimit(`import-backup:${ctx.user.id}`, 3, 60_000);
      let parsed: unknown;
      try { parsed = JSON.parse(args.backup); } catch { throw new Error("El archivo no es un respaldo válido."); }
      const file = backupFileSchema.safeParse(parsed);
      if (!file.success) throw new Error("El archivo no es un respaldo válido.");
      const b = file.data;
      if (b.version !== 1 && b.version !== 2) {
        if (b.version > 2) throw new Error("Este respaldo es de una versión más reciente de la app. Actualice la app e inténtelo de nuevo.");
        throw new Error("El archivo no es un respaldo válido.");
      }
      const migratedFromVersion = b.version === 1 ? 1 : null;
      const missingSections = NEW_V2_SECTIONS.filter(s => (b as unknown as Record<string, unknown>)[s.key] === undefined).map(s => s.label);
      const ownerId = b.household.ownerUserId ?? null;
      if (ownerId == null) throw new Error("No se pudo comprobar que este respaldo sea de su cuenta.");
      if (ownerId !== ctx.user.id) throw new Error("Este respaldo pertenece a otra cuenta. Solo puede restablecer respaldos de su propia cuenta.");
      const hhName = rbStr(b.household.name, "").trim() || "Hogar restablecido";
      const hhMode = rbEnum(b.household.mode, ["personal", "familiar"] as const, "familiar");
      const hhCurrency = rbEnum(b.household.currency, ["MXN", "USD", "EUR"] as const, "MXN");
      const cutoffDay = Math.min(28, Math.max(1, rbInt(b.household.cutoffDay, 1) ?? 1));
      const contributionRule = rbEnum(b.household.contributionRule, ["equal", "proportional"] as const, "equal");
      const approvalRule = rbEnum(b.household.approvalRule, ["unanimous", "majority"] as const, "unanimous");
      const approvalThreshold = Math.max(0, rbNum(b.household.approvalThreshold, 1500));
      const taxRegime = b.settings?.taxRegime === "resico" || b.settings?.taxRegime === "actividad_empresarial" ? b.settings.taxRegime : null;
      const taxRegimeSetAt = rbDateTime(b.settings?.taxRegimeSetAt);
      const today = new Date().toISOString().slice(0, 10);
      const thisMonth = new Date().toISOString().slice(0, 7);

      // Comprobantes: qué claves siguen en el almacén. Una lista por
      // carpeta (receipts/<hogar viejo>/ y tanda-proofs/<hogar viejo>/);
      // las claves restablecidas apuntan a esas carpetas, así que la foto
      // sobrevive mientras el hogar viejo no se haya borrado. Si la
      // comprobación no es viable, todos los comprobantes se listan como
      // perdidos.
      const oldHid = b.household.id ?? null;
      const receiptKeys = new Map<string, { concept: string; amount: number; date: string | null }>();
      for (const m of b.movements ?? []) {
        const r = m as unknown as Record<string, unknown>;
        const key = rbStrNull(r.receiptBlobKey);
        if (key) receiptKeys.set(key, { concept: rbStr(r.concept, "Movimiento"), amount: rbNum(r.amount, 0), date: rbDate(r.date) });
      }
      const proofKeys = new Map<string, { concept: string; amount: number; date: string | null }>();
      for (const t of b.tandas ?? []) {
        const tr = t as unknown as Record<string, unknown>;
        const payments = Array.isArray(tr.payments) ? tr.payments : [];
        for (const p of payments) {
          const pr = p as unknown as Record<string, unknown>;
          const key = rbStrNull(pr.proofBlobKey);
          if (key) proofKeys.set(key, { concept: `Pago de tanda «${rbStr(tr.name, "Tanda")}» · turno ${(rbInt(pr.quincenaIndex, 0) ?? 0) + 1}`, amount: rbNum(pr.proofAmount, rbNum(tr.amountPerQuincena, 0)), date: rbDate(pr.paidDate) });
        }
      }
      const lostKeys = new Set<string>();
      const lostReceipts: { kind: string; concept: string; amount: number; date: string | null }[] = [];
      if (receiptKeys.size > 0 || proofKeys.size > 0) {
        let checkable = false;
        const stored = new Set<string>();
        try {
          if (oldHid != null) {
            for (const prefix of [`receipts/${oldHid}/`, `tanda-proofs/${oldHid}/`]) {
              for (const meta of await ctx.blobs.list(prefix)) stored.add(meta.key);
            }
            checkable = true;
          }
        } catch { checkable = false; }
        for (const [key, info] of receiptKeys) if (!checkable || !stored.has(key)) { lostKeys.add(key); lostReceipts.push({ kind: "movimiento", ...info }); }
        for (const [key, info] of proofKeys) if (!checkable || !stored.has(key)) { lostKeys.add(key); lostReceipts.push({ kind: "pago de tanda", ...info }); }
      }

      // ---- Escritura (con limpieza si algo falla a mitad) ----
      let newHid: number | null = null;
      const warnings: string[] = [];
      if (migratedFromVersion === 1) warnings.push(`Este respaldo es de la versión 1. Se restablecieron los datos disponibles; faltan por asignar: ${missingSections.join(", ")}.`);
      warnings.push("El hogar nuevo nace sin premium: el plan Familiar se verifica aparte.");
      try {
        const [hh] = await db.insert(schema.households).values({ ownerUserId: ctx.user.id, name: hhName, currency: hhCurrency, cutoffDay, contributionRule, approvalRule, approvalThreshold, mode: hhMode }).returning({ id: schema.households.id });
        if (!hh) throw new Error("No se pudo crear el hogar.");
        newHid = hh.id;
        const hid = hh.id;
        const createdAt = rbDateTime(b.household.createdAt);
        if (createdAt) { try { await db.execute(sql`UPDATE households SET created_at = ${createdAt} WHERE id = ${hid}`); } catch { /* se queda la fecha de hoy */ } }
        // Régimen fiscal del archivo (si lo trae); premium siempre apagado.
        try { await db.execute(sql`UPDATE households SET tax_regime = ${taxRegime}, tax_regime_set_at = ${taxRegimeSetAt}, is_premium = ${false}, premium_until = ${null} WHERE id = ${hid}`); } catch { /* columnas aún no creadas: sin régimen ni premium */ }

        const counts = { accounts: 0, movements: 0, funds: 0, fundMovements: 0, goals: 0, goalPlans: 0, budgets: 0, categories: 0, profiles: 0, tandas: 0, agreements: 0, patrimony: 0, recurrents: 0, invoices: 0, satValidations: 0, diotProviders: 0, cashCounts: 0, categoryRules: 0, spendingAdjustments: 0 };
        const skipped: Record<string, number> = {};
        const skip = (section: string) => { skipped[section] = (skipped[section] ?? 0) + 1; };

        // Perfiles (todos, con sus datos; la membresía solo para quien
        // restablece, más abajo).
        const profileMap = new Map<number, number>();
        for (const p of b.profiles ?? []) {
          const r = p as unknown as Record<string, unknown>;
          const name = rbStr(r.name, "").trim();
          if (!name) { skip("profiles"); continue; }
          const [row] = await db.insert(schema.profiles).values({ householdId: hid, userId: rbStrNull(r.userId), name, email: rbStrNull(r.email), kind: rbEnum(r.kind, ["adult", "dependent"] as const, "adult"), dependentType: rbStrNull(r.dependentType), lastName: rbStrNull(r.lastName), role: rbEnum(r.role, ["admin", "member"] as const, "member"), monthlyIncome: Math.max(0, rbNum(r.monthlyIncome, 0)), fixedCommitments: Math.max(0, rbNum(r.fixedCommitments, 0)) }).returning({ id: schema.profiles.id });
          if (row) { const oldId = rbInt(r.id, null); if (oldId != null) profileMap.set(oldId, row.id); counts.profiles++; }
        }
        // Perfil de quien restablece: el del archivo con su userId, con rol
        // de administrador; si el archivo no lo trae, se crea.
        let myProfileId: number | null = null;
        for (const p of b.profiles ?? []) {
          const r = p as unknown as Record<string, unknown>;
          if (rbStrNull(r.userId) === ctx.user.id) { const oldId = rbInt(r.id, null); if (oldId != null) myProfileId = profileMap.get(oldId) ?? null; break; }
        }
        if (myProfileId == null) {
          const fallbackName = (ctx.user.email.split("@")[0] ?? "").trim() || "Administrador";
          const [row] = await db.insert(schema.profiles).values({ householdId: hid, userId: ctx.user.id, name: fallbackName, email: ctx.user.email, kind: "adult", dependentType: null, lastName: null, role: "admin", monthlyIncome: 0, fixedCommitments: 0 }).returning({ id: schema.profiles.id });
          myProfileId = row?.id ?? null;
          counts.profiles++;
          warnings.push("Se creó su perfil como administrador porque el respaldo no traía su perfil.");
        } else {
          await db.update(schema.profiles).set({ role: "admin" }).where(eq(schema.profiles.id, myProfileId));
        }
        if (myProfileId != null) {
          await db.insert(schema.householdMembers).values({ householdId: hid, userId: ctx.user.id, profileId: myProfileId, role: "admin" });
        }
        // A quién volver a invitar: los demás perfiles con cuenta o con
        // correo (son los únicos que pueden aceptar una invitación; un
        // dependiente sin cuenta ni correo, como un hijo menor, no se
        // invita: sus datos ya quedaron restablecidos y su atribución
        // sobrevive).
        const reinviteNames = (b.profiles ?? []).filter((p) => { const r = p as unknown as Record<string, unknown>; return rbStrNull(r.userId) !== ctx.user.id && (rbStrNull(r.userId) != null || rbStrNull(r.email) != null) && rbStr(r.name, "").trim() !== ""; }).map((p) => rbStr((p as unknown as Record<string, unknown>).name, "").trim());

        // Categorías.
        const catMap = new Map<number, number>();
        for (const c of b.categories ?? []) {
          const r = c as unknown as Record<string, unknown>;
          const name = rbStr(r.name, "").trim();
          if (!name) { skip("categories"); continue; }
          const subs = Array.isArray(r.subcategories) ? (r.subcategories as unknown[]).filter((s): s is string => typeof s === "string") : [];
          const [row] = await db.insert(schema.categories).values({ householdId: hid, name, kind: rbEnum(r.kind, ["income", "expense"] as const, "expense"), isSystem: rbInt(r.isSystem, 0) ?? 0, isActive: rbInt(r.isActive, 1) ?? 1, subcategories: JSON.stringify(subs) }).returning({ id: schema.categories.id });
          if (row) {
            const oldId = rbInt(r.id, null); if (oldId != null) catMap.set(oldId, row.id); counts.categories++;
            // Apartados 50/30/20: etiqueta guardada del respaldo (los
            // respaldos viejos no la traen: el defecto por nombre cubre).
            const apRaw = rbStrNull(r.apartado);
            const apSubsRaw = (r.apartadoSubs && typeof r.apartadoSubs === "object" && !Array.isArray(r.apartadoSubs)) ? parseApartadoSubs(JSON.stringify(r.apartadoSubs)) : null;
            if ((apRaw && (APARTADO_STORED_VALUES as string[]).includes(apRaw)) || apSubsRaw) {
              await writeCategoryApartado(db, row.id, apRaw && (APARTADO_STORED_VALUES as string[]).includes(apRaw) ? (apRaw as ApartadoStored) : null, apSubsRaw);
            }
          }
        }

        // Cuentas (+ moneda de la cuenta, fuera del esquema).
        const accMap = new Map<number, number>();
        for (const a of b.accounts ?? []) {
          const r = a as unknown as Record<string, unknown>;
          const name = rbStr(r.name, "").trim();
          if (!name) { skip("accounts"); continue; }
          const ownerProfileId = rbInt(r.ownerProfileId, null);
          const [row] = await db.insert(schema.accounts).values({ householdId: hid, name, type: rbEnum(r.type, ["bank", "cash", "credit", "investment", "loan"] as const, "bank"), visibility: rbEnum(r.visibility, ["private", "shared"] as const, "shared"), initialBalance: rbNum(r.initialBalance, 0), ownerProfileId: ownerProfileId != null ? (profileMap.get(ownerProfileId) ?? null) : null }).returning({ id: schema.accounts.id });
          if (row) {
            const oldId = rbInt(r.id, null); if (oldId != null) accMap.set(oldId, row.id);
            const currency = rbStrNull(r.currency);
            const orig = r.initialBalanceOriginal == null ? null : rbNum(r.initialBalanceOriginal, 0);
            if (currency != null && (currency !== hhCurrency || orig != null)) await writeAccountFx(db, row.id, currency, orig);
            counts.accounts++;
          }
        }

        // Movimientos (+ conversión, IVA, deducible, presupuesto y grupo
        // de división, fuera del esquema; reversalOfId en segunda pasada).
        const movMap = new Map<number, number>();
        const reversalPairs: { newId: number; oldReversalOf: number }[] = [];
        const movementBudgetPairs: { newId: number; oldBudgetId: number }[] = [];
        for (const m of b.movements ?? []) {
          const r = m as unknown as Record<string, unknown>;
          const typeRaw = rbStr(r.type, "");
          if (!["income", "expense", "transfer", "debt_payment"].includes(typeRaw)) { skip("movements"); continue; }
          const concept = rbStr(r.concept, "").trim();
          const date = rbDate(r.date);
          if (!concept || !date) { skip("movements"); continue; }
          const accountId = rbInt(r.accountId, null);
          const toAccountId = rbInt(r.toAccountId, null);
          const categoryId = rbInt(r.categoryId, null);
          const profileId = rbInt(r.profileId, null);
          const receiptKey = rbStrNull(r.receiptBlobKey);
          const [row] = await db.insert(schema.movements).values({ householdId: hid, type: typeRaw as "income" | "expense" | "transfer" | "debt_payment", amount: Math.round(rbNum(r.amount, 0) * 100) / 100, concept, accountId: accountId != null ? (accMap.get(accountId) ?? null) : null, toAccountId: toAccountId != null ? (accMap.get(toAccountId) ?? null) : null, categoryId: categoryId != null ? (catMap.get(categoryId) ?? null) : null, subcategory: rbStrNull(r.subcategory), date, visibility: rbEnum(r.visibility, ["private", "shared"] as const, "shared"), profileId: profileId != null ? (profileMap.get(profileId) ?? null) : null, receiptBlobKey: receiptKey != null && lostKeys.has(receiptKey) ? null : receiptKey, reversalOfId: null }).returning({ id: schema.movements.id });
          if (!row) { skip("movements"); continue; }
          const oldId = rbInt(r.id, null); if (oldId != null) movMap.set(oldId, row.id);
          const oldReversal = rbInt(r.reversalOfId, null); if (oldReversal != null) reversalPairs.push({ newId: row.id, oldReversalOf: oldReversal });
          const oldBudgetId = rbInt(r.budgetId, null); if (oldBudgetId != null) movementBudgetPairs.push({ newId: row.id, oldBudgetId });
          const fx = { originalAmount: r.originalAmount == null ? null : rbNum(r.originalAmount, 0), originalCurrency: rbStrNull(r.originalCurrency), exchangeRate: r.exchangeRate == null ? null : rbNum(r.exchangeRate, 0), exchangeRateDate: rbStrNull(r.exchangeRateDate), transferToAmount: r.transferToAmount == null ? null : rbNum(r.transferToAmount, 0) };
          if (fx.originalAmount != null || fx.originalCurrency != null || fx.exchangeRate != null || fx.exchangeRateDate != null || fx.transferToAmount != null) await writeMovementFx(db, row.id, fx);
          if (r.taxRate != null || r.taxAmount != null) await writeMovementTax(db, row.id, { taxRate: r.taxRate == null ? null : rbNum(r.taxRate, 0), taxAmount: r.taxAmount == null ? null : rbNum(r.taxAmount, 0) });
          if (r.isDeductible != null) await writeMovementDeductible(db, row.id, rbBool(r.isDeductible, null));
          const splitGroupId = rbStrNull(r.splitGroupId);
          if (splitGroupId) { try { await db.execute(sql`UPDATE movements SET split_group_id = ${splitGroupId} WHERE id = ${row.id}`); } catch { /* columna aún no creada */ } }
          counts.movements++;
        }
        for (const pair of reversalPairs) {
          const target = movMap.get(pair.oldReversalOf);
          if (target != null) { try { await db.update(schema.movements).set({ reversalOfId: target }).where(eq(schema.movements.id, pair.newId)); } catch { /* sin reversión */ } }
        }

        // Fondos (+ fecha límite e importancia, fuera del esquema) y sus
        // movimientos (+ importe original).
        const fundMap = new Map<number, number>();
        for (const f of b.funds ?? []) {
          const r = f as unknown as Record<string, unknown>;
          const name = rbStr(r.name, "").trim();
          if (!name) { skip("funds"); continue; }
          const [row] = await db.insert(schema.funds).values({ householdId: hid, name, targetAmount: r.targetAmount == null ? null : rbNum(r.targetAmount, 0), visibility: rbEnum(r.visibility, ["private", "shared"] as const, "shared") }).returning({ id: schema.funds.id });
          if (!row) { skip("funds"); continue; }
          const oldId = rbInt(r.id, null); if (oldId != null) fundMap.set(oldId, row.id);
          const targetDate = rbDate(r.targetDate);
          const importance = rbInt(r.importance, null);
          if (targetDate != null) { try { await db.execute(sql`UPDATE funds SET target_date = ${targetDate} WHERE id = ${row.id}`); } catch { /* columna aún no creada */ } }
          if (importance != null) { try { await db.execute(sql`UPDATE funds SET importance = ${importance} WHERE id = ${row.id}`); } catch { /* columna aún no creada */ } }
          counts.funds++;
        }
        for (const fm of b.fundMovements ?? []) {
          const r = fm as unknown as Record<string, unknown>;
          const fundId = rbInt(r.fundId, null);
          const typeRaw = rbStr(r.type, "");
          const date = rbDate(r.date);
          if (fundId == null || !fundMap.has(fundId) || !["contribution", "withdrawal"].includes(typeRaw) || !date) { skip("fundMovements"); continue; }
          const accountId = rbInt(r.accountId, null);
          const [row] = await db.insert(schema.fundMovements).values({ householdId: hid, fundId: fundMap.get(fundId)!, type: typeRaw as "contribution" | "withdrawal", amount: Math.round(rbNum(r.amount, 0) * 100) / 100, date, note: rbStrNull(r.note), accountId: accountId != null ? (accMap.get(accountId) ?? null) : null }).returning({ id: schema.fundMovements.id });
          if (row) {
            if (r.originalAmount != null) await writeFundMovementFx(db, row.id, rbNum(r.originalAmount, 0));
            counts.fundMovements++;
          } else skip("fundMovements");
        }

        // Metas (+ importancia) y sus planes.
        const goalMap = new Map<number, number>();
        for (const g of b.goals ?? []) {
          const r = g as unknown as Record<string, unknown>;
          const name = rbStr(r.name, "").trim();
          if (!name) { skip("goals"); continue; }
          const [row] = await db.insert(schema.goals).values({ householdId: hid, name, targetAmount: rbNum(r.targetAmount, 0), savedAmount: rbNum(r.savedAmount, 0), targetDate: rbDate(r.targetDate), visibility: rbEnum(r.visibility, ["private", "shared"] as const, "shared") }).returning({ id: schema.goals.id });
          if (!row) { skip("goals"); continue; }
          const oldId = rbInt(r.id, null); if (oldId != null) goalMap.set(oldId, row.id);
          const importance = rbInt(r.importance, null);
          if (importance != null) { try { await db.execute(sql`UPDATE goals SET importance = ${importance} WHERE id = ${row.id}`); } catch { /* columna aún no creada */ } }
          counts.goals++;
        }
        for (const p of b.goalPlans ?? []) {
          const r = p as unknown as Record<string, unknown>;
          const goalId = rbInt(r.goalId, null);
          if (goalId == null || !goalMap.has(goalId)) { skip("goalPlans"); continue; }
          const fundId = rbInt(r.fundId, null);
          const startMonth = rbStr(r.startMonth, "");
          const [row] = await db.insert(schema.goalPlans).values({ householdId: hid, goalId: goalMap.get(goalId)!, monthlyAmount: rbNum(r.monthlyAmount, 0), months: Math.max(1, rbInt(r.months, 1) ?? 1), startMonth: /^\d{4}-\d{2}$/.test(startMonth) ? startMonth : thisMonth, dueDay: Math.min(28, Math.max(1, rbInt(r.dueDay, 1) ?? 1)), fundId: fundId != null ? (fundMap.get(fundId) ?? null) : null, status: rbEnum(r.status, ["aceptado", "en_riesgo", "cumplido", "cancelado"] as const, "aceptado") }).returning({ id: schema.goalPlans.id });
          if (row) counts.goalPlans++; else skip("goalPlans");
        }

        // Presupuestos (+ extras fuera del esquema) y la asignación de
        // los movimientos a sus presupuestos (segunda pasada).
        const budgetMap = new Map<number, number>();
        for (const bd of b.budgets ?? []) {
          const r = bd as unknown as Record<string, unknown>;
          const categoryId = rbInt(r.categoryId, null);
          const month = rbStr(r.month, "");
          if (categoryId == null || !catMap.has(categoryId) || !/^\d{4}-\d{2}$/.test(month)) { skip("budgets"); continue; }
          const [row] = await db.insert(schema.budgets).values({ householdId: hid, categoryId: catMap.get(categoryId)!, month, amount: rbNum(r.amount, 0), visibility: rbEnum(r.visibility, ["private", "shared"] as const, "shared") }).returning({ id: schema.budgets.id });
          if (!row) { skip("budgets"); continue; }
          const oldId = rbInt(r.id, null); if (oldId != null) budgetMap.set(oldId, row.id);
          await writeBudgetExtra(db, row.id, rbStrNull(r.subcategory), rbBool(r.includePriorExpenses, true) ?? true);
          const startDate = rbDate(r.startDate);
          if (startDate != null) await writeBudgetStartDate(db, row.id, startDate);
          const createdAtB = rbDateTime(r.createdAt);
          if (createdAtB) { try { await db.execute(sql`UPDATE budgets SET created_at = ${createdAtB} WHERE id = ${row.id}`); } catch { /* columna aún no creada */ } }
          counts.budgets++;
        }
        for (const pair of movementBudgetPairs) {
          const target = budgetMap.get(pair.oldBudgetId);
          if (target != null) await writeMovementBudgetId(db, pair.newId, target);
        }

        // Tandas con su detalle anidado.
        for (const t of b.tandas ?? []) {
          const r = t as unknown as Record<string, unknown>;
          const name = rbStr(r.name, "").trim();
          if (!name) { skip("tandas"); continue; }
          const organizerProfileId = rbInt(r.organizerProfileId, null);
          const treasurerProfileId = rbInt(r.treasurerProfileId, null);
          const substituteProfileId = rbInt(r.substituteProfileId, null);
          const [trow] = await db.insert(schema.tandas).values({ householdId: hid, name, participantCount: Math.max(1, rbInt(r.participantCount, 1) ?? 1), amountPerQuincena: rbNum(r.amountPerQuincena, 0), startDate: rbDate(r.startDate) ?? today, organizerProfileId: organizerProfileId != null ? (profileMap.get(organizerProfileId) ?? null) : null, organizerName: rbStrNull(r.organizerName), frequency: rbEnum(r.frequency, ["semanal", "quincenal", "mensual"] as const, "quincenal"), cadenceDays: rbInt(r.cadenceDays, 15) ?? 15, drawMode: rbEnum(r.drawMode, ["random", "weighted"] as const, "random"), coverageRule: rbEnum(r.coverageRule, ["fondo", "prorroga", "reparto"] as const, "fondo"), fineAmount: rbNum(r.fineAmount, 0), turnsLocked: rbInt(r.turnsLocked, 0) ?? 0, treasurerProfileId: treasurerProfileId != null ? (profileMap.get(treasurerProfileId) ?? null) : null, substituteProfileId: substituteProfileId != null ? (profileMap.get(substituteProfileId) ?? null) : null, meetingDay: rbStr(r.meetingDay, "") }).returning({ id: schema.tandas.id });
          if (!trow) { skip("tandas"); continue; }
          const newTandaId = trow.id;
          const partMap = new Map<number, number>();
          const participants = Array.isArray(r.participants) ? r.participants : [];
          for (const p of participants) {
            const pr = p as unknown as Record<string, unknown>;
            const pname = rbStr(pr.name, "").trim();
            if (!pname) continue;
            const [prow] = await db.insert(schema.tandaParticipants).values({ tandaId: newTandaId, householdId: hid, name: pname, email: rbStrNull(pr.email), drawOrder: rbInt(pr.drawOrder, null), cardLast4: rbStrNull(pr.cardLast4), joinedDate: rbDate(pr.joinedDate), role: rbEnum(pr.role, ["organizador", "tesorero", "suplente", "participante"] as const, "participante"), excluded: rbInt(pr.excluded, 0) ?? 0 }).returning({ id: schema.tandaParticipants.id });
            if (prow) {
              const oldId = rbInt(pr.id, null); if (oldId != null) partMap.set(oldId, prow.id);
              const fixed = rbInt(pr.fixedDrawOrder, null);
              if (fixed != null) await writeFixedDrawOrder(db, prow.id, fixed);
            }
          }
          const payments = Array.isArray(r.payments) ? r.payments : [];
          for (const p of payments) {
            const pr = p as unknown as Record<string, unknown>;
            const participantId = rbInt(pr.participantId, null);
            if (participantId == null || !partMap.has(participantId)) continue;
            const proofKey = rbStrNull(pr.proofBlobKey);
            const [payRow] = await db.insert(schema.tandaPayments).values({ tandaId: newTandaId, householdId: hid, participantId: partMap.get(participantId)!, quincenaIndex: rbInt(pr.quincenaIndex, 0) ?? 0, status: rbEnum(pr.status, ["paid", "pending", "late"] as const, "pending"), reminderSent: rbInt(pr.reminderSent, 0) ?? 0, paidDate: rbDate(pr.paidDate), proofBlobKey: proofKey != null && lostKeys.has(proofKey) ? null : proofKey, verified: rbInt(pr.verified, 0) ?? 0, fineAmount: rbNum(pr.fineAmount, 0) }).returning({ id: schema.tandaPayments.id });
            if (payRow) {
              const proofAmount = pr.proofAmount == null ? null : rbNum(pr.proofAmount, 0);
              const mpOrderId = rbStrNull(pr.mpOrderId);
              if (proofAmount != null || mpOrderId != null) { try { await db.execute(sql`UPDATE tanda_payments SET proof_amount = ${proofAmount}, mp_order_id = ${mpOrderId} WHERE id = ${payRow.id}`); } catch { /* columnas aún no creadas */ } }
            }
          }
          const fines = Array.isArray(r.fines) ? r.fines : [];
          for (const f of fines) {
            const fr = f as unknown as Record<string, unknown>;
            const participantId = rbInt(fr.participantId, null);
            if (participantId == null || !partMap.has(participantId)) continue;
            await db.insert(schema.tandaFines).values({ tandaId: newTandaId, householdId: hid, participantId: partMap.get(participantId)!, quincenaIndex: rbInt(fr.quincenaIndex, 0) ?? 0, amount: rbNum(fr.amount, 0), reason: rbEnum(fr.reason, ["retardo", "falta"] as const, "retardo"), status: rbEnum(fr.status, ["pendiente", "pagada"] as const, "pendiente") });
          }
          const votes = Array.isArray(r.votes) ? r.votes : [];
          for (const v of votes) {
            const vr = v as unknown as Record<string, unknown>;
            const targetId = rbInt(vr.targetParticipantId, null);
            if (targetId == null || !partMap.has(targetId)) continue;
            await db.insert(schema.tandaVotes).values({ tandaId: newTandaId, householdId: hid, targetParticipantId: partMap.get(targetId)!, voterName: rbStr(vr.voterName, ""), vote: rbEnum(vr.vote, ["excluir", "no"] as const, "excluir"), reason: rbStrNull(vr.reason) });
          }
          const deliveries = Array.isArray(r.deliveries) ? r.deliveries : [];
          for (const d of deliveries) {
            const dr = d as unknown as Record<string, unknown>;
            const receiverId = rbInt(dr.receiverId, null);
            await db.insert(schema.tandaDeliveries).values({ tandaId: newTandaId, householdId: hid, quincenaIndex: rbInt(dr.quincenaIndex, 0) ?? 0, receiverId: receiverId != null ? (partMap.get(receiverId) ?? null) : null, organizerConfirmed: rbInt(dr.organizerConfirmed, 0) ?? 0, receiverConfirmed: rbInt(dr.receiverConfirmed, 0) ?? 0, organizerConfirmedAt: rbDateObj(dr.organizerConfirmedAt), receiverConfirmedAt: rbDateObj(dr.receiverConfirmedAt) });
          }
          const fundEntries = Array.isArray(r.fundEntries) ? r.fundEntries : [];
          for (const e of fundEntries) {
            const er = e as unknown as Record<string, unknown>;
            const participantId = rbInt(er.participantId, null);
            await db.insert(schema.tandaFundEntries).values({ tandaId: newTandaId, householdId: hid, participantId: participantId != null ? (partMap.get(participantId) ?? null) : null, kind: rbEnum(er.kind, ["aportacion", "fondo", "multa"] as const, "fondo"), amount: rbNum(er.amount, 0), note: rbStrNull(er.note) });
          }
          const ratings = Array.isArray(r.ratings) ? r.ratings : [];
          for (const rt of ratings) {
            const rr = rt as unknown as Record<string, unknown>;
            await db.insert(schema.organizerRatings).values({ tandaId: newTandaId, householdId: hid, raterName: rbStr(rr.raterName, ""), stars: Math.min(5, Math.max(1, rbInt(rr.stars, 5) ?? 5)), comment: rbStrNull(rr.comment) });
          }
          counts.tandas++;
        }

        // Acuerdos con sus votos.
        for (const a of b.agreements ?? []) {
          const r = a as unknown as Record<string, unknown>;
          const title = rbStr(r.title, "").trim();
          if (!title) { skip("agreements"); continue; }
          const [arow] = await db.insert(schema.agreements).values({ householdId: hid, title, description: rbStr(r.description, ""), status: rbEnum(r.status, ["proposal", "approved", "rejected"] as const, "proposal") }).returning({ id: schema.agreements.id });
          if (!arow) { skip("agreements"); continue; }
          const votes = Array.isArray(r.votes) ? r.votes : [];
          for (const v of votes) {
            const vr = v as unknown as Record<string, unknown>;
            const profileId = rbInt(vr.profileId, null);
            if (profileId == null || !profileMap.has(profileId)) continue;
            await db.insert(schema.agreementVotes).values({ agreementId: arow.id, profileId: profileMap.get(profileId)!, vote: rbEnum(vr.vote, ["approve", "reject"] as const, "approve") });
          }
          counts.agreements++;
        }

        // Patrimonio (+ creador, fuera del esquema).
        for (const p of b.patrimony ?? []) {
          const r = p as unknown as Record<string, unknown>;
          const name = rbStr(r.name, "").trim();
          if (!name) { skip("patrimony"); continue; }
          const [row] = await db.insert(schema.patrimonyItems).values({ householdId: hid, name, kind: rbEnum(r.kind, ["asset", "liability"] as const, "asset"), category: rbStr(r.category, ""), value: rbNum(r.value, 0), owner: rbStrNull(r.owner) }).returning({ id: schema.patrimonyItems.id });
          if (!row) { skip("patrimony"); continue; }
          const creator = rbInt(r.createdByProfileId, null);
          if (creator != null && profileMap.has(creator)) { try { await db.execute(sql`UPDATE patrimony_items SET created_by_profile_id = ${profileMap.get(creator)} WHERE id = ${row.id}`); } catch { /* columna aún no creada */ } }
          counts.patrimony++;
        }

        // Gastos recurrentes con sus ocurrencias.
        for (const ru of b.recurrents ?? []) {
          const r = ru as unknown as Record<string, unknown>;
          const concept = rbStr(r.concept, "").trim();
          const accountId = rbInt(r.accountId, null);
          if (!concept || accountId == null || !accMap.has(accountId)) { skip("recurrents"); continue; }
          const categoryId = rbInt(r.categoryId, null);
          const [rrow] = await db.insert(schema.recurringRules).values({ householdId: hid, concept, amount: rbNum(r.amount, 0), accountId: accMap.get(accountId)!, categoryId: categoryId != null ? (catMap.get(categoryId) ?? null) : null, frequency: rbEnum(r.frequency, ["weekly", "biweekly", "monthly"] as const, "monthly"), dayOfMonth: rbInt(r.dayOfMonth, null), weekday: rbInt(r.weekday, null), startDate: rbDate(r.startDate) ?? today, endDate: rbDate(r.endDate), lastPromptedDate: rbDate(r.lastPromptedDate), visibility: rbEnum(r.visibility, ["private", "shared"] as const, "shared"), isActive: rbInt(r.isActive, 1) ?? 1, createdBy: rbStrNull(r.createdBy) }).returning({ id: schema.recurringRules.id });
          if (!rrow) { skip("recurrents"); continue; }
          const occurrences = Array.isArray(r.occurrences) ? r.occurrences : [];
          for (const o of occurrences) {
            const or = o as unknown as Record<string, unknown>;
            const dueDate = rbDate(or.dueDate);
            if (!dueDate) continue;
            const movementId = rbInt(or.movementId, null);
            await db.insert(schema.recurringOccurrences).values({ ruleId: rrow.id, dueDate, status: rbEnum(or.status, ["pending", "confirmed", "skipped"] as const, "pending"), movementId: movementId != null ? (movMap.get(movementId) ?? null) : null, resolvedAt: rbDateObj(or.resolvedAt) });
          }
          counts.recurrents++;
        }

        // Facturas (tabla fuera del esquema Drizzle: SQL directo con
        // reintentos sin las columnas nuevas si la migración no se
        // corrió; la unicidad es por hogar, así que el UUID se conserva).
        const invMap = new Map<number, number>();
        for (const inv of b.invoices ?? []) {
          const r = inv as unknown as Record<string, unknown>;
          const uuid = rbStr(r.uuid, "").trim();
          if (!uuid) { skip("invoices"); continue; }
          const movementId = rbInt(r.movementId, null);
          const createdBy = rbInt(r.createdByProfileId, null);
          const issuedDate = rbDate(r.issuedDate) ?? today;
          const taxRate = r.taxRate == null ? null : rbNum(r.taxRate, 0);
          const insertInvoice = async (withSat: boolean, withTaxRate: boolean): Promise<number | null> => {
            const names: string[] = ["household_id", "uuid", "issued_date", "issuer_rfc", "issuer_name", "receiver_rfc", "receiver_name", "cfdi_type", "serie", "folio", "subtotal", "discount", "total", "currency", "vat_amount", "vat_withheld", "ieps_amount"];
            const vals: unknown[] = [hid, uuid, issuedDate, rbStr(r.issuerRfc, ""), rbStrNull(r.issuerName), rbStr(r.receiverRfc, ""), rbStrNull(r.receiverName), rbStr(r.cfdiType, "I"), rbStrNull(r.serie), rbStrNull(r.folio), rbNum(r.subtotal, 0), rbNum(r.discount, 0), rbNum(r.total, 0), "MXN", rbNum(r.vatAmount, 0), rbNum(r.vatWithheld, 0), rbNum(r.iepsAmount, 0)];
            if (withTaxRate) { names.push("tax_rate"); vals.push(taxRate); }
            names.push("cfdi_use", "payment_form", "payment_method", "concepts_count", "first_concept", "movement_id", "linked_at", "created_by_profile_id", "created_at");
            vals.push(rbStrNull(r.cfdiUse), rbStrNull(r.paymentForm), rbStrNull(r.paymentMethod), rbInt(r.conceptsCount, 0) ?? 0, rbStrNull(r.firstConcept), movementId != null ? (movMap.get(movementId) ?? null) : null, rbDateTime(r.linkedAt), createdBy != null ? (profileMap.get(createdBy) ?? null) : null, rbDateTime(r.createdAt));
            if (withSat) { names.push("sat_status", "sat_verified_at", "sat_cancelled_at", "sat_total"); vals.push(rbStrNull(r.satStatus), rbDateTime(r.satVerifiedAt), rbDate(r.satCancelledAt), r.satTotal == null ? null : rbNum(r.satTotal, 0)); }
            try {
              const res = (await db.execute(sql`INSERT INTO invoices (${sql.raw(names.join(", "))}) VALUES (${sql.join(vals.map(v => sql`${v}`), sql`, `)}) RETURNING id`)) as unknown as { rows?: { id: number | string }[] } | { id: number | string }[];
              const rows = rowsOfSql<{ id: number | string }>(res);
              return rows[0] ? Number(rows[0].id) : null;
            } catch { return null; }
          };
          const newId = (await insertInvoice(true, true)) ?? (await insertInvoice(false, true)) ?? (await insertInvoice(false, false));
          if (newId == null) { skip("invoices"); continue; }
          const oldId = rbInt(r.id, null); if (oldId != null) invMap.set(oldId, newId);
          counts.invoices++;
        }

        // Corridas de validación SAT con sus renglones de metadata
        // (tablas fuera del esquema Drizzle: SQL directo tolerante).
        let droppedMetadataRows = 0;
        for (const v of b.satValidations ?? []) {
          const r = v as unknown as Record<string, unknown>;
          const month = rbStr(r.month, "");
          if (!/^\d{4}-\d{2}$/.test(month)) { skip("satValidations"); continue; }
          const uploadedBy = rbInt(r.uploadedByProfileId, null);
          const confirmedBy = rbInt(r.confirmedByProfileId, null);
          const analysis = r.analysis == null ? null : JSON.stringify(r.analysis);
          let newId: number | null = null;
          try {
            const res = (await db.execute(sql`INSERT INTO sat_validations (household_id, month, file_name, uploaded_at, uploaded_by_profile_id, status, confirmed_at, confirmed_by_profile_id, rows_count, matched_count, vigente_count, cancelada_count, no_coincide_count, sin_metadata_count, solo_sat_count, analysis_json) VALUES (${hid}, ${month}, ${rbStr(r.fileName, "")}, ${rbDateTime(r.uploadedAt) ?? new Date().toISOString()}, ${uploadedBy != null ? (profileMap.get(uploadedBy) ?? null) : null}, ${rbEnum(r.status, ["pendiente", "confirmado"] as const, "pendiente")}, ${rbDateTime(r.confirmedAt)}, ${confirmedBy != null ? (profileMap.get(confirmedBy) ?? null) : null}, ${rbInt(r.rowsCount, 0) ?? 0}, ${rbInt(r.matchedCount, 0) ?? 0}, ${rbInt(r.vigenteCount, 0) ?? 0}, ${rbInt(r.canceladaCount, 0) ?? 0}, ${rbInt(r.noCoincideCount, 0) ?? 0}, ${rbInt(r.sinMetadataCount, 0) ?? 0}, ${rbInt(r.soloSatCount, 0) ?? 0}, ${analysis}) RETURNING id`)) as unknown as { rows?: { id: number | string }[] } | { id: number | string }[];
            const rows = rowsOfSql<{ id: number | string }>(res);
            newId = rows[0] ? Number(rows[0].id) : null;
          } catch { newId = null; }
          if (newId == null) { skip("satValidations"); continue; }
          const oldId = rbInt(r.id, null); if (oldId != null) { /* las validaciones no se referencian por id en el archivo */ }
          const metadataRows = Array.isArray(r.metadataRows) ? r.metadataRows : [];
          for (const m of metadataRows) {
            const mr = m as unknown as Record<string, unknown>;
            const muuid = rbStr(mr.uuid, "").trim();
            if (!muuid) { droppedMetadataRows++; continue; }
            const matched = rbInt(mr.matchedInvoiceId, null);
            try {
              await db.execute(sql`INSERT INTO sat_metadata_rows (validation_id, household_id, uuid, issuer_rfc, issuer_name, total, issued_date, status, cancelled_at, efecto, matched_invoice_id) VALUES (${newId}, ${hid}, ${muuid}, ${rbStr(mr.issuerRfc, "")}, ${rbStrNull(mr.issuerName)}, ${rbNum(mr.total, 0)}, ${rbDate(mr.issuedDate) ?? today}, ${rbStr(mr.status, "")}, ${rbDate(mr.cancelledAt)}, ${rbStrNull(mr.efecto)}, ${matched != null ? (invMap.get(matched) ?? null) : null})`);
            } catch { droppedMetadataRows++; }
          }
          counts.satValidations++;
        }
        if (droppedMetadataRows > 0) warnings.push(`Se omitieron ${droppedMetadataRows} renglones de metadata SAT por datos incompletos.`);

        // Ajustes DIOT por proveedor (tabla fuera del esquema Drizzle).
        for (const d of b.diotProviders ?? []) {
          const r = d as unknown as Record<string, unknown>;
          const rfc = rbStr(r.issuerRfc, "").trim().toUpperCase();
          if (!rfc) { skip("diotProviders"); continue; }
          try {
            await db.execute(sql`INSERT INTO diot_providers (household_id, issuer_rfc, operation_type, third_party_type, border_region) VALUES (${hid}, ${rfc}, ${rbStr(r.operationType, "85")}, ${rbStr(r.thirdPartyType, "04")}, ${rbStrNull(r.borderRegion)})`);
            counts.diotProviders++;
          } catch { skip("diotProviders"); }
        }

        // Arqueos con sus líneas.
        for (const c of b.cashCounts ?? []) {
          const r = c as unknown as Record<string, unknown>;
          let newId: number | null = null;
          try {
            const [row] = await db.insert(schema.cashCounts).values({ householdId: hid, createdByName: rbStr(r.createdByName, ""), note: rbStr(r.note, ""), totalApp: rbNum(r.totalApp, 0), totalCounted: rbNum(r.totalCounted, 0), totalDiff: rbNum(r.totalDiff, 0) }).returning({ id: schema.cashCounts.id });
            newId = row?.id ?? null;
          } catch { newId = null; }
          if (newId == null) { skip("cashCounts"); continue; }
          const lines = Array.isArray(r.lines) ? r.lines : [];
          for (const l of lines) {
            const lr = l as unknown as Record<string, unknown>;
            const accountId = rbInt(lr.accountId, null);
            try {
              await db.insert(schema.cashCountLines).values({ countId: newId, accountId: accountId != null ? (accMap.get(accountId) ?? null) : null, accountName: rbStr(lr.accountName, ""), appBalance: rbNum(lr.appBalance, 0), countedAmount: rbNum(lr.countedAmount, 0), difference: rbNum(lr.difference, 0) });
            } catch { /* línea perdida */ }
          }
          counts.cashCounts++;
        }

        // Reglas de auto-categorización.
        for (const ru of b.categoryRules ?? []) {
          const r = ru as unknown as Record<string, unknown>;
          const keyword = rbStr(r.keyword, "").trim();
          const categoryId = rbInt(r.categoryId, null);
          if (!keyword || categoryId == null || !catMap.has(categoryId)) { skip("categoryRules"); continue; }
          try {
            await db.insert(schema.categoryRules).values({ householdId: hid, keyword, categoryId: catMap.get(categoryId)!, isActive: rbInt(r.isActive, 1) ?? 1 });
            counts.categoryRules++;
          } catch { skip("categoryRules"); }
        }

        // Propuestas de ajuste (los recortes referencian categorías: se
        // remapean; el recorte sin categoría se quita y se avisa).
        for (const a of b.spendingAdjustments ?? []) {
          const r = a as unknown as Record<string, unknown>;
          const goalId = rbInt(r.goalId, null);
          const month = rbStr(r.month, "");
          if (goalId == null || !goalMap.has(goalId) || !/^\d{4}-\d{2}$/.test(month)) { skip("spendingAdjustments"); continue; }
          const overCategoryId = rbInt(r.overCategoryId, null);
          const cutsIn = Array.isArray(r.cuts) ? r.cuts : [];
          const cutsOut: { categoryId: number; name: string; amount: number; newBudget: number | null }[] = [];
          let droppedCuts = 0;
          for (const cut of cutsIn) {
            const cr = cut as unknown as Record<string, unknown>;
            const cid = rbInt(cr.categoryId, null);
            if (cid == null || !catMap.has(cid)) { droppedCuts++; continue; }
            cutsOut.push({ categoryId: catMap.get(cid)!, name: rbStr(cr.name, ""), amount: rbNum(cr.amount, 0), newBudget: cr.newBudget == null ? null : rbNum(cr.newBudget, 0) });
          }
          if (droppedCuts > 0) warnings.push(`En una propuesta de ajuste se quitaron ${droppedCuts} recortes sin categoría.`);
          try {
            await db.insert(schema.spendingAdjustments).values({ householdId: hid, goalId: goalMap.get(goalId)!, month, kind: rbEnum(r.kind, ["recorte", "sobrante"] as const, "recorte"), status: rbEnum(r.status, ["propuesto", "aplicado", "rechazado"] as const, "propuesto"), overCategoryId: overCategoryId != null ? (catMap.get(overCategoryId) ?? null) : null, overCategoryName: rbStr(r.overCategoryName, ""), overAmount: rbNum(r.overAmount, 0), cuts: JSON.stringify(cutsOut), newMonthlyAmount: r.newMonthlyAmount == null ? null : rbNum(r.newMonthlyAmount, 0), newMonths: rbInt(r.newMonths, null), extendedMonths: rbInt(r.extendedMonths, 0) ?? 0, coversAll: rbInt(r.coversAll, 1) ?? 1, note: rbStr(r.note, "") });
            counts.spendingAdjustments++;
          } catch { skip("spendingAdjustments"); }
        }

        // Avisos por filas omitidas.
        for (const [section, n] of Object.entries(skipped)) {
          if (n > 0) warnings.push(`Se omitieron ${n} renglones de ${section} por datos incompletos.`);
        }
        await logActivity(ctx, hid, "Hogar restablecido", `Respaldo v${b.version}: ${counts.accounts} cuentas, ${counts.movements} movimientos, ${counts.tandas} tandas.`);
        ctx.invalidateQueries();
        return { ok: true as const, householdId: hid, householdName: hhName, restoredVersion: 2 as const, migratedFromVersion, counts, missingSections, lostReceipts, reinviteNames, warnings };
      } catch (err) {
        // Limpieza: si algo falló a mitad de la escritura, no queda un
        // hogar a medias. deleteHouseholdCompletely borra el hogar nuevo
        // y sus filas; las tablas que no cubre (reglas, recurrentes,
        // facturas, validaciones SAT, DIOT) se borran aquí. Las fotos del
        // hogar viejo no se tocan: solo se listan las carpetas del hogar
        // nuevo, que no tienen archivos.
        if (newHid != null) {
          try { await deleteHouseholdCompletely(db, ctx.blobs, newHid); } catch { /* limpieza parcial */ }
          try { await db.delete(schema.categoryRules).where(eq(schema.categoryRules.householdId, newHid)); } catch { /* sin reglas que borrar */ }
          try {
            const rules = await db.select({ id: schema.recurringRules.id }).from(schema.recurringRules).where(eq(schema.recurringRules.householdId, newHid));
            const ruleIds = rules.map(x => x.id);
            if (ruleIds.length > 0) await db.delete(schema.recurringOccurrences).where(inArray(schema.recurringOccurrences.ruleId, ruleIds));
            await db.delete(schema.recurringRules).where(eq(schema.recurringRules.householdId, newHid));
          } catch { /* sin recurrentes que borrar */ }
          try { await db.execute(sql`DELETE FROM invoices WHERE household_id = ${newHid}`); } catch { /* sin facturas que borrar */ }
          try { await db.execute(sql`DELETE FROM sat_metadata_rows WHERE household_id = ${newHid}`); } catch { /* sin renglones que borrar */ }
          try { await db.execute(sql`DELETE FROM sat_validations WHERE household_id = ${newHid}`); } catch { /* sin validaciones que borrar */ }
          try { await db.execute(sql`DELETE FROM diot_providers WHERE household_id = ${newHid}`); } catch { /* sin ajustes que borrar */ }
        }
        throw err;
      }
    },
  }),
  checkPeriodicAlerts: defineAction({
    description: "Creates the periodic card alerts that apply today (cut-off in 3 days or less, payment after the cut-off). One per card and event per month; returns how many were created.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ created: z.number() }),
    async handler(ctx, args) {
      return checkPeriodicAlerts(ctx, args.householdId);
    },
  }),
  checkIvaReminder: defineAction({
    description: "Creates the monthly VAT return reminder when it applies (first notice on day 10, reminder on day 16, 'due today' on day 17; declared month is the previous one; only when there is something to declare). One notice per household member; the day 16/17 notice replaces the unread earlier one. Returns how many were created.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ created: z.number() }),
    async handler(ctx, args) {
      return checkIvaReminderInternal(ctx, args.householdId);
    },
  }),

  checkBackupReminder: defineAction({
    description: "Creates the monthly backup reminder when it applies (more than 30 days since the last saved backup, or never saved one). One notice per household admin, only while no equal unread notice exists; saving a backup marks the unread notice as read. Returns how many were created.",
    request: z.object({ householdId: z.number() }),
    response: z.object({ created: z.number() }),
    async handler(ctx, args) {
      return checkBackupReminderInternal(ctx, args.householdId);
    },
  }),

  // ---- Interruptor de módulos (seguro 1, paso 3) ----
  // Solo el dueño de la app puede apagar o encender un módulo, y el cambio
  // vale para todos los hogares. Inicio, Seguridad y Desarrollador no se
  // pueden apagar. La lista vive en app_settings (clave
  // disabled_modules); si la tabla aún no existe, el error dice que falta
  // correr supabase/add-disabled-modules.sql. El despachador rechaza con
  // 400 las acciones del módulo apagado; getOverview devuelve la lista
  // para que el cliente esconda el módulo y sus accesos.
  setModuleDisabled: defineAction({
    description: "Turns a module off or back on for every household (owner only). The global list lives in app_settings under the key disabled_modules. Inicio, Seguridad and Desarrollador cannot be turned off.",
    request: z.object({ householdId: z.number().int().positive(), module: z.string(), disabled: z.boolean() }),
    response: z.object({ ok: z.literal(true), disabledModules: z.array(z.string()) }),
    async handler(ctx, args) {
      if (!isAppOwner(ctx)) throw new Error("Solo el dueño de la app puede apagar o encender módulos.");
      const module = args.module as ModuleId;
      if (!(SWITCHABLE_MODULE_IDS as readonly string[]).includes(module)) {
        throw new Error(`El módulo ${MODULE_LABELS[module] ?? args.module} no se puede apagar.`);
      }
      const disabledModules = await setModuleDisabled(ctx.db, module, args.disabled);
      ctx.invalidateQueries();
      return { ok: true as const, disabledModules };
    },
  }),

} satisfies ActionsModule;
