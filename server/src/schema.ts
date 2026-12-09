import { doublePrecision, integer, pgTable, serial, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const households = pgTable("households", {
  id: serial("id").primaryKey(),
  ownerUserId: uuid("owner_user_id"),
  name: text("name").notNull(),
  currency: text("currency").notNull().default("MXN"),
  cutoffDay: integer("cutoff_day").notNull().default(1),
  contributionRule: text("contribution_rule", { enum: ["equal", "proportional"] }).notNull().default("equal"),
  approvalRule: text("approval_rule", { enum: ["unanimous", "majority"] }).notNull().default("unanimous"),
  approvalThreshold: doublePrecision("approval_threshold").notNull().default(1500),
  mode: text("mode", { enum: ["personal", "familiar"] }).notNull().default("familiar"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const profiles = pgTable("profiles", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  userId: uuid("user_id"),
  name: text("name").notNull(),
  email: text("email"),
  kind: text("kind", { enum: ["adult", "dependent"] }).notNull().default("adult"),
  dependentType: text("dependent_type"),
  lastName: text("last_name"),
  role: text("role", { enum: ["admin", "member"] }).notNull().default("member"),
  monthlyIncome: doublePrecision("monthly_income").notNull().default(0),
  fixedCommitments: doublePrecision("fixed_commitments").notNull().default(0),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const accounts = pgTable("accounts", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  name: text("name").notNull(),
  type: text("type", { enum: ["bank", "cash", "credit", "investment", "loan"] }).notNull().default("bank"),
  visibility: text("visibility", { enum: ["private", "shared"] }).notNull().default("shared"),
  initialBalance: doublePrecision("initial_balance").notNull().default(0),
  ownerProfileId: integer("owner_profile_id"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["income", "expense"] }).notNull(),
  isSystem: integer("is_system").notNull().default(0),
  isActive: integer("is_active").notNull().default(1),
  subcategories: text("subcategories").notNull().default("[]"), // JSON array string
});

export const movements = pgTable("movements", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  type: text("type", { enum: ["income", "expense", "transfer", "debt_payment"] }).notNull(),
  amount: doublePrecision("amount").notNull(),
  concept: text("concept").notNull(),
  accountId: integer("account_id"),
  toAccountId: integer("to_account_id"),
  categoryId: integer("category_id"),
  subcategory: text("subcategory"),
  date: text("date").notNull(), // YYYY-MM-DD local calendar date
  visibility: text("visibility", { enum: ["private", "shared"] }).notNull().default("shared"),
  profileId: integer("profile_id"),
  receiptBlobKey: text("receipt_blob_key"),
  reversalOfId: integer("reversal_of_id"), // id del movimiento que esta fila revierte; null si no es una reversión
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const budgets = pgTable("budgets", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  categoryId: integer("category_id").notNull(),
  month: text("month").notNull(), // YYYY-MM
  amount: doublePrecision("amount").notNull(),
  visibility: text("visibility", { enum: ["private", "shared"] }).notNull().default("shared"),
});

export const funds = pgTable("funds", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  name: text("name").notNull(),
  targetAmount: doublePrecision("target_amount"),
  // Fecha límite (supabase/add-funds-target-date.sql) e importancia 1–5
  // (supabase/add-funds-importance.sql): NO van en este esquema, a
  // propósito — igual que goals.importance. Drizzle mete todas las
  // columnas del esquema en cada INSERT (con DEFAULT), así que si
  // estuvieran aquí, crear un fondo se rompería antes de correr el SQL.
  // Se leen y escriben solo con SQL directo y en silencio si las
  // columnas aún no existen (getOverview, saveFund, setFundImportance),
  // y toda lectura de funds usa columnas explícitas, nunca select-all.
  visibility: text("visibility", { enum: ["private", "shared"] }).notNull().default("shared"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const fundMovements = pgTable("fund_movements", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  fundId: integer("fund_id").notNull(),
  type: text("type", { enum: ["contribution", "withdrawal"] }).notNull(),
  amount: doublePrecision("amount").notNull(),
  date: text("date").notNull(),
  note: text("note"),
  accountId: integer("account_id"),
});

export const goals = pgTable("goals", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  name: text("name").notNull(),
  targetAmount: doublePrecision("target_amount").notNull(),
  savedAmount: doublePrecision("saved_amount").notNull().default(0),
  targetDate: text("target_date"),
  visibility: text("visibility", { enum: ["private", "shared"] }).notNull().default("shared"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const agreements = pgTable("agreements", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  status: text("status", { enum: ["proposal", "approved", "rejected"] }).notNull().default("proposal"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const agreementVotes = pgTable("agreement_votes", {
  id: serial("id").primaryKey(),
  agreementId: integer("agreement_id").notNull(),
  profileId: integer("profile_id").notNull(),
  vote: text("vote", { enum: ["approve", "reject"] }).notNull(),
});

export const patrimonyItems = pgTable("patrimony_items", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["asset", "liability"] }).notNull(),
  category: text("category").notNull().default(""),
  value: doublePrecision("value").notNull(),
  owner: text("owner"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const invitations = pgTable("invitations", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  email: text("email").notNull(),
  invitedName: text("invited_name"),
  status: text("status", { enum: ["pending", "accepted", "rejected"] }).notNull().default("pending"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});
export const tandas = pgTable("tandas", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  name: text("name").notNull(),
  participantCount: integer("participant_count").notNull(),
  amountPerQuincena: doublePrecision("amount_per_quincena").notNull(),
  startDate: text("start_date").notNull(),
  organizerProfileId: integer("organizer_profile_id"),
  organizerName: text("organizer_name"),
  frequency: text("frequency", { enum: ["semanal", "quincenal", "mensual"] }).notNull().default("quincenal"),
  cadenceDays: integer("cadence_days").notNull().default(15),
  drawMode: text("draw_mode", { enum: ["random", "weighted"] }).notNull().default("random"),
  // Tandas v3 ("modo Compartamos"): reglas del grupo.
  coverageRule: text("coverage_rule", { enum: ["fondo", "prorroga", "reparto"] }).notNull().default("fondo"),
  fineAmount: doublePrecision("fine_amount").notNull().default(0),
  turnsLocked: integer("turns_locked").notNull().default(0),
  treasurerProfileId: integer("treasurer_profile_id"),
  substituteProfileId: integer("substitute_profile_id"),
  meetingDay: text("meeting_day").notNull().default(""),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});
export const tandaParticipants = pgTable("tanda_participants", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  name: text("name").notNull(),
  email: text("email"),
  drawOrder: integer("draw_order"),
  cardLast4: text("card_last4"),
  joinedDate: text("joined_date"),
  // Tandas v3: rol en el grupo y exclusión por votación.
  role: text("role", { enum: ["organizador", "tesorero", "suplente", "participante"] }).notNull().default("participante"),
  excluded: integer("excluded").notNull().default(0),
});
export const tandaPayments = pgTable("tanda_payments", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  participantId: integer("participant_id").notNull(),
  quincenaIndex: integer("quincena_index").notNull(),
  status: text("status", { enum: ["paid", "pending", "late"] }).notNull().default("pending"),
  reminderSent: integer("reminder_sent").notNull().default(0),
  paidDate: text("paid_date"),
  proofBlobKey: text("proof_blob_key"),
  verified: integer("verified").notNull().default(0),
  // Tandas v3: multa aplicada a este pago.
  fineAmount: doublePrecision("fine_amount").notNull().default(0),
});
export const tandaInvitations = pgTable("tanda_invitations", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  email: text("email").notNull(),
  invitedName: text("invited_name"),
  status: text("status", { enum: ["pending", "accepted", "rejected", "cancelled"] }).notNull().default("pending"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});
export const organizerRatings = pgTable("organizer_ratings", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  raterName: text("rater_name").notNull(),
  stars: integer("stars").notNull(),
  comment: text("comment"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Tandas v3 ("modo Compartamos"): multas, votaciones de exclusión,
// confirmación doble de entrega y fondos separados. Tablas creadas con
// supabase/tandas-v3.sql; RLS con denegación total, solo service_role.
export const tandaFines = pgTable("tanda_fines", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  participantId: integer("participant_id").notNull(),
  quincenaIndex: integer("quincena_index").notNull(),
  amount: doublePrecision("amount").notNull(),
  reason: text("reason", { enum: ["retardo", "falta"] }).notNull().default("retardo"),
  status: text("status", { enum: ["pendiente", "pagada"] }).notNull().default("pendiente"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});
export const tandaVotes = pgTable("tanda_votes", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  targetParticipantId: integer("target_participant_id").notNull(),
  voterName: text("voter_name").notNull(),
  vote: text("vote", { enum: ["excluir", "no"] }).notNull().default("excluir"),
  reason: text("reason"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});
export const tandaDeliveries = pgTable("tanda_deliveries", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  quincenaIndex: integer("quincena_index").notNull(),
  receiverId: integer("receiver_id"),
  organizerConfirmed: integer("organizer_confirmed").notNull().default(0),
  receiverConfirmed: integer("receiver_confirmed").notNull().default(0),
  organizerConfirmedAt: timestamp("organizer_confirmed_at", { mode: "date" }),
  receiverConfirmedAt: timestamp("receiver_confirmed_at", { mode: "date" }),
});
export const tandaFundEntries = pgTable("tanda_fund_entries", {
  id: serial("id").primaryKey(),
  tandaId: integer("tanda_id").notNull(),
  householdId: integer("household_id").notNull(),
  participantId: integer("participant_id"),
  kind: text("kind", { enum: ["aportacion", "fondo", "multa"] }).notNull().default("fondo"),
  amount: doublePrecision("amount").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Registro de actividad del hogar: auditoría de las operaciones relevantes (altas, bajas,
// reversiones, lecturas de comprobantes, invitaciones, verificaciones de pago). Sin datos
// sensibles: solo el tipo de operación y una descripción breve.
export const activityLog = pgTable("activity_log", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  action: text("action").notNull(),
  detail: text("detail").notNull().default(""),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Enlaces de invitación por correo: solo se guarda el hash SHA-256 del
// token (nunca el token en texto plano). Un solo uso, vigencia de 7 días.
// kind: household (unirse a un hogar), tanda (participar en una tanda),
// general (crear su cuenta personal en SyncFinanzas) o household_code
// (código del hogar para solicitar entrar). La columna es TEXT en la base
// (supabase/schema.sql), así que este enum es solo de tipos: agregar
// "household_code" NO necesita SQL nuevo.
export const invitationTokens = pgTable("invitation_tokens", {
  id: serial("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  kind: text("kind", { enum: ["household", "tanda", "general", "household_code"] }).notNull().default("household"),
  email: text("email").notNull(),
  householdId: integer("household_id"),
  tandaId: integer("tanda_id"),
  invitationId: integer("invitation_id"),
  tandaInvitationId: integer("tanda_invitation_id"),
  invitedName: text("invited_name"),
  inviterName: text("inviter_name"),
  createdByUserId: uuid("created_by_user_id"),
  status: text("status", { enum: ["pending", "accepted", "rejected", "replaced", "revoked"] }).notNull().default("pending"),
  expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  usedAt: timestamp("used_at", { mode: "date" }),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const householdMembers = pgTable("household_members", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  userId: uuid("user_id").notNull(),
  profileId: integer("profile_id"),
  role: text("role", { enum: ["admin", "member"] }).notNull().default("member"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Límite de peticiones por operación (sustituye al límite en memoria de la
// versión de Muse, que no sobrevive entre instancias serverless).
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  resetAt: timestamp("reset_at", { mode: "date" }).notNull(),
});

// Bloqueo de inicio de sesión por correo tras intentos fallidos.
export const authLockouts = pgTable("auth_lockouts", {
  email: text("email").primaryKey(),
  attempts: integer("attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { mode: "date" }),
  lastAttemptAt: timestamp("last_attempt_at", { mode: "date" }).notNull().defaultNow(),
});

// Opiniones de los testers (segunda etapa): se envían desde el formulario
// público (?feedback=1), sin cuenta. La tabla se crea con
// supabase/feedback.sql; la lectura pública está denegada por RLS y solo el
// servidor (service_role) la lee para el administrador del hogar.
export const testerFeedback = pgTable("tester_feedback", {
  id: serial("id").primaryKey(),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  nombre: text("nombre"),
  correo: text("correo"),
  calificacionGeneral: integer("calificacion_general"),
  facilidadUso: integer("facilidad_uso"),
  queFunciono: text("que_funciono"),
  queFallo: text("que_fallo"),
  sugerencia: text("sugerencia"),
  modulo: text("modulo"),
  dispositivo: text("dispositivo"),
  // Canal de dudas y mejoras: tipo de mensaje (duda, error, mejora),
  // descripción, estado de la evaluación del dueño y su respuesta.
  // Las columnas se crean con supabase/feedback-canal.sql; la lectura es
  // tolerante si aún no existen (listTesterFeedback usa los campos viejos).
  tipo: text("tipo"),
  descripcion: text("descripcion"),
  estado: text("estado").notNull().default("por_revisar"),
  respuesta: text("respuesta"),
});

// Plan de ahorro para una meta: cuánto aportar al mes, en qué fondo se
// aparta el dinero y en qué estado va el plan. La tabla se crea con
// supabase/goal-plans.sql; RLS con denegación total, solo service_role.
// Un plan por meta (goal_id único). status: aceptado | en_riesgo | cumplido
// | cancelado. start_month es YYYY-MM, due_day el día del mes en que toca
// aportar (por defecto, el día de corte del hogar).
export const goalPlans = pgTable("goal_plans", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  goalId: integer("goal_id").notNull(),
  monthlyAmount: doublePrecision("monthly_amount").notNull(),
  months: integer("months").notNull(),
  startMonth: text("start_month").notNull(),
  dueDay: integer("due_day").notNull().default(1),
  fundId: integer("fund_id"),
  status: text("status", { enum: ["aceptado", "en_riesgo", "cumplido", "cancelado"] }).notNull().default("aceptado"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Arqueo de cuentas (auditoría): recuento de lo que dice la app contra lo
// contado en físico, por cada cuenta y en efectivo. El arqueo solo muestra
// la diferencia; nunca cambia los saldos. Las tablas se crean con
// supabase/cash-counts.sql; RLS con denegación total, solo service_role.
// accountId null = Efectivo (movimientos sin cuenta). accountName es una
// foto del nombre al momento del arqueo, por si la cuenta se renombra o se
// elimina después. Solo el administrador hace el arqueo en modo Familiar.
export const cashCounts = pgTable("cash_counts", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  createdByName: text("created_by_name").notNull().default(""),
  note: text("note").notNull().default(""),
  totalApp: doublePrecision("total_app").notNull().default(0),
  totalCounted: doublePrecision("total_counted").notNull().default(0),
  totalDiff: doublePrecision("total_diff").notNull().default(0),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});
export const cashCountLines = pgTable("cash_count_lines", {
  id: serial("id").primaryKey(),
  countId: integer("count_id").notNull(),
  accountId: integer("account_id"),
  accountName: text("account_name").notNull(),
  appBalance: doublePrecision("app_balance").notNull(),
  countedAmount: doublePrecision("counted_amount").notNull(),
  difference: doublePrecision("difference").notNull(),
});

// Avisos dentro de la app (campanita con puntito rojo + insignia del icono).
// Se crean en el servidor: nuevo integrante en el hogar, gasto mayor que el
// límite del hogar, presupuesto del mes excedido. La tabla se crea con
// supabase/notifications.sql; RLS con denegación total, solo service_role.
// Un aviso por integrante del hogar (user_id destinatario); isRead 0/1.
// Tipos del plan de ahorro (mismo sistema de avisos): plan_aporte (se
// acerca la fecha de la aportación del mes), plan_mes_sin_aporte (un mes
// pasó sin aportar), plan_en_riesgo (con el ritmo actual no se llega a la
// fecha), meta_cumplida (la meta llegó a su monto).
export const notifications = pgTable("notifications", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  userId: uuid("user_id").notNull(),
  type: text("type", { enum: ["nuevo_integrante", "gasto_umbral", "presupuesto_excedido", "presupuesto_80", "gasto_anomalo", "suscripcion_sube", "tarjeta_corte", "tarjeta_pago", "plan_aporte", "plan_mes_sin_aporte", "plan_en_riesgo", "meta_cumplida", "ajuste_gasto", "ajuste_sobrante", "pago_tanda", "nueva_opinion", "respuesta_opinion", "aceptacion_otro_correo", "recordatorio_tanda", "presupuesto_sugerido", "gasto_recurrente", "exclusion_tanda", "recordatorio_iva", "recordatorio_respaldo"] }).notNull(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  amount: doublePrecision("amount"),
  target: text("target").notNull().default("inicio"),
  isRead: integer("is_read").notNull().default(0),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Reglas de auto-categorización: si el concepto de un movimiento contiene la
// palabra (keyword), la app pone sola esa categoría. La tabla se crea con
// supabase/category-rules.sql; RLS con denegación total, solo service_role.
export const categoryRules = pgTable("category_rules", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  keyword: text("keyword").notNull(),
  categoryId: integer("category_id").notNull(),
  isActive: integer("is_active").notNull().default(1),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Gastos recurrentes: una regla es un gasto que se repite (semanal,
// quincenal o mensual). Las tablas se crean con
// supabase/recurring-rules.sql; RLS con denegación total, solo
// service_role. La app nunca registra sola: al vencer una fecha se crea
// una ocurrencia pendiente y un aviso; confirmar crea el movimiento y
// deja su id en la ocurrencia (trazabilidad regla → movimiento).
// frequency: weekly | biweekly | monthly. dayOfMonth (1-31) solo para
// monthly; weekday (0-6, domingo 0) solo para weekly. startDate es el
// ancla (biweekly: cada 14 días desde ahí). lastPromptedDate es la
// última fecha vencida ya avisada (idempotencia); endDate opcional.
export const recurringRules = pgTable("recurring_rules", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  concept: text("concept").notNull(),
  amount: doublePrecision("amount").notNull(),
  accountId: integer("account_id").notNull(),
  categoryId: integer("category_id"),
  frequency: text("frequency", { enum: ["weekly", "biweekly", "monthly"] }).notNull(),
  dayOfMonth: integer("day_of_month"),
  weekday: integer("weekday"),
  startDate: text("start_date").notNull(),
  endDate: text("end_date"),
  lastPromptedDate: text("last_prompted_date"),
  visibility: text("visibility", { enum: ["private", "shared"] }).notNull().default("shared"),
  isActive: integer("is_active").notNull().default(1),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

export const recurringOccurrences = pgTable("recurring_occurrences", {
  id: serial("id").primaryKey(),
  ruleId: integer("rule_id").notNull(),
  dueDate: text("due_date").notNull(),
  status: text("status", { enum: ["pending", "confirmed", "skipped"] }).notNull().default("pending"),
  movementId: integer("movement_id"),
  resolvedAt: timestamp("resolved_at", { mode: "date" }),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

// Ajuste automático de gastos para llegar a la meta: cuando una categoría se
// pasa de su presupuesto del mes, se propone recortar de otras categorías
// con margen para que la aportación a la meta casi no cambie; si un mes se
// gasta menos, el sobrante puede ir al fondo de la meta. La tabla se crea
// con supabase/spending-adjustments.sql; RLS con denegación total, solo
// service_role. Nada se aplica solo: la propuesta queda en "propuesto", se
// avisa con la campanita ANTES de mover nada, y solo se aplica si el
// usuario la acepta (puede cambiar de dónde se recorta). kind: recorte |
// sobrante. status: propuesto | aplicado | rechazado. cuts es JSON:
// en un recorte [{categoryId, name, amount, newBudget}], en un sobrante
// [{categoryId, name, amount}]. newMonthlyAmount/newMonths: si la
// aportación cambia, es poco y repartida en los meses que quedan;
// extendedMonths es el plazo nuevo si hubo que alargar la meta para que
// todo quede cubierto. coversAll 1 = gastos fijos, presupuestos y la
// aportación quedan cubiertos; 0 = no alcanza y se propone alargar.
export const spendingAdjustments = pgTable("spending_adjustments", {
  id: serial("id").primaryKey(),
  householdId: integer("household_id").notNull(),
  goalId: integer("goal_id").notNull(),
  month: text("month").notNull(),
  kind: text("kind", { enum: ["recorte", "sobrante"] }).notNull(),
  status: text("status", { enum: ["propuesto", "aplicado", "rechazado"] }).notNull().default("propuesto"),
  overCategoryId: integer("over_category_id"),
  overCategoryName: text("over_category_name").notNull().default(""),
  overAmount: doublePrecision("over_amount").notNull().default(0),
  cuts: text("cuts").notNull().default("[]"),
  newMonthlyAmount: doublePrecision("new_monthly_amount"),
  newMonths: integer("new_months"),
  extendedMonths: integer("extended_months").notNull().default(0),
  coversAll: integer("covers_all").notNull().default(1),
  note: text("note").notNull().default(""),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});
