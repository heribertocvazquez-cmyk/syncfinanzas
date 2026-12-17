// Acceso con llave de acceso (passkey / WebAuthn): Face ID o huella en
// vez de contraseña. La llave privada vive en el chip seguro del teléfono
// (o en su llavero); el servidor guarda SOLO la llave pública, el id de
// la credencial y el contador. Nada de criptografía propia: la verificación
// de firmas la hace @simplewebauthn/server; aquí solo se guarda y se
// consulta lo que esa librería devuelve.
//
// Sesión: tras verificar la llave, el servidor crea la sesión de Supabase
// con el flujo de enlace mágico del administrador (generateLink +
// verifyOtp con el token hash) y emite las MISMAS cookies httpOnly de
// siempre (sf_access 1 h + sf_refresh 30 d). El resto de la app no cambia.
//
// Tablas (supabase/add-passkey-credentials.sql, idempotente; sin RLS,
// como tanda_payment_proofs: solo el servidor las toca por SQL directo):
//  - webauthn_credentials: una fila por llave registrada.
//  - webauthn_challenges: retos de un solo uso, 5 minutos de vida.
// Sin las tablas, las funciones devuelven tableMissing en vez de romper
// (patrón tolerante del resto de la app); el cliente avisa del SQL.
// NUNCA se añaden estas tablas a server/src/schema.ts: Drizzle mete
// todas las columnas del esquema en cada INSERT y rompería antes de
// correr el SQL (lección de funds.target_date / goals.importance).
import { sql } from "drizzle-orm";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { generateChallenge, isoBase64URL, isoUint8Array } from "@simplewebauthn/server/helpers";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { eq } from "drizzle-orm";
import { z } from "./space-shim.js";
import * as schema from "./schema.js";
import type { Db } from "./db.js";
import { supabaseAdmin, supabaseAnon } from "./supabase.js";

export const WEBAUTHN_RP_ID = "syncfinanzas.vercel.app";
export const WEBAUTHN_RP_NAME = "SyncFinanzas";
export const WEBAUTHN_ORIGIN = "https://syncfinanzas.vercel.app";
export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60_000;

const MAX_PASSWORD_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

/** Respuesta de registro tal como la devuelve @simplewebauthn/browser
 *  (startRegistration). Solo se conservan los campos que verifica el
 *  servidor; el resto lo descarta zod. */
export const registrationResponseSchema = z.object({
  id: z.string().min(1),
  rawId: z.string().min(1),
  type: z.literal("public-key"),
  response: z.object({
    attestationObject: z.string().min(1),
    clientDataJSON: z.string().min(1),
    transports: z.array(z.string()).optional(),
  }),
});

/** Respuesta de autenticación tal como la devuelve
 *  @simplewebauthn/browser (startAuthentication). */
export const authenticationResponseSchema = z.object({
  id: z.string().min(1),
  rawId: z.string().min(1),
  type: z.literal("public-key"),
  response: z.object({
    authenticatorData: z.string().min(1),
    clientDataJSON: z.string().min(1),
    signature: z.string().min(1),
    userHandle: z.string().optional(),
  }),
});

export type PasskeyCredentialRow = {
  id: number;
  userId: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  deviceName: string;
  transports: string[];
  createdAt: string | Date;
};

type ChallengeRow = {
  id: number;
  user_id: string | null;
  kind: string;
  expires_at: string | Date;
};

/** Normaliza lo que devuelve db.execute: un arreglo de filas, o un
 *  objeto con .rows (según el controlador). */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

/** ¿El error es «la tabla no existe»? Drizzle envuelve el error del
 *  controlador en DrizzleQueryError: el error real vive en .cause (con
 *  code 42P01 en Postgres real, o el mensaje «relation ... does not
 *  exist» en pg-mem). Se recorre la cadena de causas. */
export function isMissingTableError(err: unknown): boolean {
  let cur: unknown = err;
  while (cur) {
    const code = (cur as { code?: unknown } | null)?.code;
    if (code === "42P01") return true;
    const msg = cur instanceof Error ? cur.message : "";
    if (/relation/i.test(msg) && /does not exist/i.test(msg)) return true;
    cur = (cur as { cause?: unknown } | null)?.cause;
  }
  return false;
}

/** UUID (texto) -> 16 bytes, para el userID de WebAuthn. */
export function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error("Identificador de usuario no válido.");
  return isoUint8Array.fromHex(hex);
}

/** 16 bytes -> UUID (texto), para comparar el userHandle del login. */
export function bytesToUuid(bytes: Uint8Array): string {
  const hex = isoUint8Array.toHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Lee el reto que el cliente devuelve dentro de clientDataJSON. */
export function challengeFromClientData(clientDataJSON: string): string | null {
  try {
    const json = JSON.parse(isoBase64URL.toUTF8String(clientDataJSON)) as { challenge?: unknown };
    return typeof json.challenge === "string" && json.challenge.length > 0 ? json.challenge : null;
  } catch {
    return null;
  }
}

// ---- Retos (un solo uso, 5 minutos) ----

/** Crea un reto y lo guarda. Devuelve el reto en base64url. */
export async function issueChallenge(
  db: Db,
  kind: "registration" | "authentication",
  userId: string | null,
): Promise<string> {
  const challenge = isoBase64URL.fromBuffer(await generateChallenge());
  const expiresAt = new Date(Date.now() + WEBAUTHN_CHALLENGE_TTL_MS);
  // OJO: la fecha se pasa como TEXTO ISO, no como Date. Drizzle sustituye
  // el serializador de postgres.js para timestamptz (OID 1184) por la
  // identidad (driver.js: `transparentParser = (val) => val`), así que un
  // Date en SQL crudo llega sin serializar al buffer y postgres.js lanza
  // TypeError antes de tocar Postgres (defecto vivo a935989: opciones 400
  // genérico). El texto ISO lo convierte Postgres a timestamptz.
  // Limpieza oportunista: los retos vencidos no se vuelven a usar.
  try {
    await db.execute(sql`DELETE FROM webauthn_challenges WHERE expires_at < ${new Date().toISOString()}`);
  } catch {
    // Si la tabla aún no existe, el INSERT de abajo lo dirá.
  }
  await db.execute(
    sql`INSERT INTO webauthn_challenges (user_id, kind, challenge, expires_at) VALUES (${userId}, ${kind}, ${challenge}, ${expiresAt.toISOString()})`,
  );
  return challenge;
}

/** Valida un reto y lo consume (lo borra, se use o no el resultado):
 *  debe existir, ser del tipo pedido, no estar vencido y, en registro,
 *  pertenecer al usuario que lo pidió. En login el usuario aún no se
 *  conoce (userId null) y solo se exige el tipo y la vigencia. */
export async function consumeChallenge(
  db: Db,
  challenge: string,
  kind: "registration" | "authentication",
  userId: string | null,
): Promise<boolean> {
  const found = rowsOf<ChallengeRow>(
    await db.execute(sql`SELECT id, user_id, kind, expires_at FROM webauthn_challenges WHERE challenge = ${challenge}`),
  );
  const row = found[0];
  if (!row) return false;
  await db.execute(sql`DELETE FROM webauthn_challenges WHERE id = ${row.id}`);
  if (row.kind !== kind) return false;
  if (new Date(row.expires_at).getTime() <= Date.now()) return false;
  if (userId !== null && row.user_id !== userId) return false;
  return true;
}

// ---- Credenciales guardadas (solo llave pública) ----

export async function listUserCredentials(db: Db, userId: string): Promise<PasskeyCredentialRow[]> {
  const rows = rowsOf<{
    id: number;
    user_id: string;
    credential_id: string;
    public_key: string;
    counter: number | string;
    device_name: string;
    transports: string;
    created_at: string | Date;
  }>(
    await db.execute(
      sql`SELECT id, user_id, credential_id, public_key, counter, device_name, transports, created_at FROM webauthn_credentials WHERE user_id = ${userId} ORDER BY created_at DESC`,
    ),
  );
  return rows.map((r) => ({
    // OJO: el id es bigint en la base (OID 20) y postgres.js NO lo
    // convierte a número: su parser de `number` solo cubre 21/23/26/700/
    // 701, así que el int8 llega como TEXTO ("2"). Sin este Number, la
    // lista devuelve id texto, el cliente lo reenvía tal cual y
    // revokePasskey (z.number()) lo rechaza con el 400 genérico vivo
    // (errorId 8d312927). Igual que counter, que ya se coerciona abajo.
    id: Number(r.id),
    userId: r.user_id,
    credentialId: r.credential_id,
    publicKey: r.public_key,
    counter: Number(r.counter),
    deviceName: r.device_name,
    transports: safeTransports(r.transports),
    createdAt: r.created_at,
  }));
}

export async function getCredentialById(db: Db, credentialId: string): Promise<PasskeyCredentialRow | null> {
  const rows = rowsOf<{
    id: number;
    user_id: string;
    credential_id: string;
    public_key: string;
    counter: number | string;
    device_name: string;
    transports: string;
    created_at: string | Date;
  }>(
    await db.execute(
      sql`SELECT id, user_id, credential_id, public_key, counter, device_name, transports, created_at FROM webauthn_credentials WHERE credential_id = ${credentialId} LIMIT 1`,
    ),
  );
  const r = rows[0];
  if (!r) return null;
  return {
    // Mismo int8-como-texto que en listUserCredentials (ver arriba).
    id: Number(r.id),
    userId: r.user_id,
    credentialId: r.credential_id,
    publicKey: r.public_key,
    counter: Number(r.counter),
    deviceName: r.device_name,
    transports: safeTransports(r.transports),
    createdAt: r.created_at,
  };
}

function safeTransports(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export async function storeCredential(
  db: Db,
  userId: string,
  credential: { id: string; publicKey: Uint8Array; counter: number; transports?: string[] },
  deviceName: string,
): Promise<number> {
  const publicKey = isoBase64URL.fromBuffer(credential.publicKey);
  const transports = JSON.stringify(credential.transports ?? []);
  const inserted = rowsOf<{ id: number }>(
    await db.execute(
      sql`INSERT INTO webauthn_credentials (user_id, credential_id, public_key, counter, device_name, transports) VALUES (${userId}, ${credential.id}, ${publicKey}, ${credential.counter}, ${deviceName}, ${transports}) RETURNING id`,
    ),
  );
  if (!inserted[0]) throw new Error("No se pudo guardar su llave de acceso. Inténtelo de nuevo.");
  // El RETURNING id también es int8 y llega como texto (ver arriba).
  return Number(inserted[0].id);
}

export async function updateCredentialCounter(db: Db, id: number, newCounter: number): Promise<void> {
  await db.execute(sql`UPDATE webauthn_credentials SET counter = ${newCounter} WHERE id = ${id}`);
}

export async function deleteCredential(db: Db, userId: string, id: number): Promise<boolean> {
  const deleted = rowsOf<{ id: number }>(
    await db.execute(sql`DELETE FROM webauthn_credentials WHERE id = ${id} AND user_id = ${userId} RETURNING id`),
  );
  return deleted.length > 0;
}

// ---- Contraseña actual (autorizar el registro de una llave nueva) ----
// Espejo de api/auth.ts: la contraseña se verifica con Supabase Auth y
// los fallos cuentan para el mismo bloqueo (5 fallos, 15 minutos). Un
// fallo aquí NUNCA toca la sesión actual: los tokens que devuelve
// signInWithPassword se descartan.

async function getLockout(db: Db, email: string) {
  const rows = await db.select().from(schema.authLockouts).where(eq(schema.authLockouts.email, email)).limit(1);
  return rows[0] ?? null;
}

async function recordPasswordFailure(db: Db, email: string): Promise<Date | null> {
  const lock = await getLockout(db, email);
  const attempts = (lock?.attempts ?? 0) + 1;
  const lockedUntil = attempts >= MAX_PASSWORD_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null;
  await db
    .insert(schema.authLockouts)
    .values({ email, attempts, lockedUntil, lastAttemptAt: new Date() })
    .onConflictDoUpdate({
      target: schema.authLockouts.email,
      set: { attempts, lockedUntil, lastAttemptAt: new Date() },
    });
  return lockedUntil;
}

/** Verifica la contraseña actual del usuario. Lanza el mensaje formal
 *  si está bloqueado o si la contraseña no coincide. */
export async function checkCurrentPassword(db: Db, email: string, password: string): Promise<void> {
  const lock = await getLockout(db, email);
  if (lock?.lockedUntil && lock.lockedUntil.getTime() > Date.now()) {
    const minutes = Math.max(1, Math.ceil((lock.lockedUntil.getTime() - Date.now()) / 60_000));
    throw new Error(`Demasiados intentos fallidos. Su correo está bloqueado por ${minutes} minuto(s). Inténtelo de nuevo después.`);
  }
  // Bloqueo vencido (2026-12-10): mismo reinicio que en api/auth.ts.
  // Sin esto, attempts quedaba en 5 y UNA sola contraseña errada en
  // este paso volvía a bloquear 15 minutos. Al vencer, el usuario
  // vuelve a tener sus 5 intentos.
  if (lock?.lockedUntil && lock.lockedUntil.getTime() <= Date.now()) {
    await db.delete(schema.authLockouts).where(eq(schema.authLockouts.email, email));
  }
  const { error } = await supabaseAnon().auth.signInWithPassword({ email, password });
  if (error) {
    const lockedUntil = await recordPasswordFailure(db, email);
    if (lockedUntil) {
      throw new Error(`Demasiados intentos fallidos. Su correo está bloqueado por ${LOCK_MINUTES} minutos. Inténtelo de nuevo después.`);
    }
    throw new Error("Contraseña incorrecta.");
  }
  await db.delete(schema.authLockouts).where(eq(schema.authLockouts.email, email));
}

// ---- Sesión tras verificar la llave ----
// El inicio con llave no tiene contraseña que darle a Supabase Auth, así
// que la sesión se crea con el flujo del administrador: generateLink
// (tipo magiclink) genera el enlace SIN enviar ningún correo, y verifyOtp
// con su token hash devuelve la sesión normal de Supabase. Usa solo
// variables que ya existen (SUPABASE_SERVICE_ROLE_KEY ya vive en Vercel
// y la usa el servidor para Storage y Auth Admin). Si esto falla, el
// inicio con llave falla con mensaje formal y la contraseña sigue
// funcionando.

export async function mintSessionForUser(email: string): Promise<{
  accessToken: string;
  refreshToken: string;
  userId: string;
}> {
  const admin = supabaseAdmin();
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const hashedToken = data?.properties?.hashed_token;
  if (error || !hashedToken) {
    throw new Error("No se pudo iniciar la sesión. Inténtelo con su contraseña.");
  }
  const { data: verified, error: verifyError } = await supabaseAnon().auth.verifyOtp({
    token_hash: hashedToken,
    type: "magiclink",
  });
  if (verifyError || !verified?.session || !verified.user) {
    throw new Error("No se pudo iniciar la sesión. Inténtelo con su contraseña.");
  }
  return {
    accessToken: verified.session.access_token,
    refreshToken: verified.session.refresh_token,
    userId: verified.user.id,
  };
}

/** Correo del usuario a partir de su id de Auth (para la sesión tras el
 *  login con llave: la credencial solo guarda el id). */
export async function getUserEmail(userId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin().auth.admin.getUserById(userId);
  if (error || !data?.user?.email) return null;
  return data.user.email;
}

// ---- Opciones y verificación (envoltorios con los valores fijos) ----

export async function buildRegistrationOptions(
  db: Db,
  user: { id: string; email: string },
): Promise<{ options: Awaited<ReturnType<typeof generateRegistrationOptions>> | null; tableMissing: boolean }> {
  let existing: PasskeyCredentialRow[];
  try {
    existing = await listUserCredentials(db, user.id);
  } catch (err) {
    if (isMissingTableError(err)) return { options: null, tableMissing: true };
    throw err;
  }
  const challenge = await issueChallenge(db, "registration", user.id);
  const options = await generateRegistrationOptions({
    rpName: WEBAUTHN_RP_NAME,
    rpID: WEBAUTHN_RP_ID,
    userName: user.email,
    userID: uuidToBytes(user.id),
    userDisplayName: user.email,
    // OJO: el reto se pasa como bytes. Si se pasa el texto base64url, la
    // librería lo trata como UTF-8 y lo vuelve a codificar: el reto que
    // devuelve en options.challenge ya no sería el guardado y la
    // verificación fallaría siempre.
    challenge: isoBase64URL.toBuffer(challenge),
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
      authenticatorAttachment: "platform",
    },
    excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: c.transports })),
  });
  return { options, tableMissing: false };
}

export async function verifyRegistration(
  db: Db,
  user: { id: string; email: string },
  response: RegistrationResponseJSON,
  deviceName: string,
): Promise<{ credentialId: number; deviceName: string }> {
  const challenge = challengeFromClientData(response.response.clientDataJSON);
  if (!challenge) throw new Error("La solicitud no es válida. Inténtelo de nuevo.");
  const ok = await consumeChallenge(db, challenge, "registration", user.id);
  if (!ok) throw new Error("La solicitud venció. Inténtelo de nuevo.");
  let verified = false;
  let registrationInfo: Awaited<ReturnType<typeof verifyRegistrationResponse>>["registrationInfo"] | undefined;
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: WEBAUTHN_ORIGIN,
      expectedRPID: WEBAUTHN_RP_ID,
      requireUserVerification: true,
    });
    verified = result.verified;
    registrationInfo = result.registrationInfo;
  } catch {
    // La librería lanza sus propios errores (origen, reto, formato): al
    // cliente solo el mensaje formal, sin detalles internos.
    throw new Error("No se pudo registrar su llave de acceso. Inténtelo de nuevo.");
  }
  if (!verified || !registrationInfo) {
    throw new Error("No se pudo registrar su llave de acceso. Inténtelo de nuevo.");
  }
  const name = deviceName.trim();
  if (name.length < 1 || name.length > 60) throw new Error("Escriba un nombre para este dispositivo (máximo 60 caracteres).");
  let id: number;
  try {
    id = await storeCredential(db, user.id, registrationInfo.credential, name);
  } catch (err) {
    // Sin la tabla, el handler responde saved:false (no se rompe); la
    // llave duplicada sí es un error formal para el usuario.
    const msg = err instanceof Error ? err.message : "";
    if (/duplicate key|unique constraint/i.test(msg)) throw new Error("Esa llave ya está registrada en su cuenta.");
    throw err;
  }
  return { credentialId: id, deviceName: name };
}

export async function buildAuthenticationOptions(db: Db): Promise<{
  options: Awaited<ReturnType<typeof generateAuthenticationOptions>> | null;
  tableMissing: boolean;
}> {
  // Sin allowCredentials: credenciales descubribles (resident keys). El
  // autenticador devuelve el userHandle y el servidor resuelve al usuario
  // desde la credencial. Sin correo escrito, como en Face ID. El reto se
  // guarda ANTES de generarse las opciones y se pasa como bytes (ver el
  // comentario en buildRegistrationOptions: como texto se recodifica).
  let challenge: string;
  try {
    challenge = await issueChallenge(db, "authentication", null);
  } catch (err) {
    if (isMissingTableError(err)) return { options: null, tableMissing: true };
    throw err;
  }
  const options = await generateAuthenticationOptions({
    rpID: WEBAUTHN_RP_ID,
    userVerification: "required",
    challenge: isoBase64URL.toBuffer(challenge),
  });
  return { options, tableMissing: false };
}

/** Verifica una respuesta de login con llave y devuelve el usuario.
 *  Lanza el mensaje formal en cada fallo. */
export async function verifyAuthentication(
  db: Db,
  response: AuthenticationResponseJSON,
): Promise<{ userId: string }> {
  const challenge = challengeFromClientData(response.response.clientDataJSON);
  if (!challenge) throw new Error("La solicitud no es válida. Inténtelo de nuevo.");
  const credential = await getCredentialById(db, response.id);
  if (!credential) throw new Error("No se encontró esa llave de acceso. Inicie sesión con su contraseña.");
  const ok = await consumeChallenge(db, challenge, "authentication", null);
  if (!ok) throw new Error("La solicitud venció. Inténtelo de nuevo.");
  // El userHandle que devuelve el autenticador debe ser el usuario dueño
  // de la credencial; sin él (o distinto) no se entra.
  if (response.response.userHandle) {
    try {
      const handleUserId = bytesToUuid(isoBase64URL.toBuffer(response.response.userHandle));
      if (handleUserId !== credential.userId) {
        throw new Error("No se pudo verificar su llave de acceso. Inicie sesión con su contraseña.");
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("No se pudo verificar")) throw err;
      throw new Error("No se pudo verificar su llave de acceso. Inicie sesión con su contraseña.");
    }
  } else {
    throw new Error("No se pudo verificar su llave de acceso. Inicie sesión con su contraseña.");
  }
  let verified = false;
  let newCounter = 0;
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: WEBAUTHN_ORIGIN,
      expectedRPID: WEBAUTHN_RP_ID,
      credential: {
        id: credential.credentialId,
        publicKey: isoBase64URL.toBuffer(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports,
      },
      requireUserVerification: true,
    });
    verified = result.verified;
    newCounter = result.authenticationInfo.newCounter;
  } catch {
    throw new Error("No se pudo verificar su llave de acceso. Inicie sesión con su contraseña.");
  }
  if (!verified) throw new Error("No se pudo verificar su llave de acceso. Inicie sesión con su contraseña.");
  // La librería ya rechaza la regresión del contador (credencial
  // clonada); aquí solo se guarda el contador nuevo.
  await updateCredentialCounter(db, credential.id, newCounter);
  return { userId: credential.userId };
}
