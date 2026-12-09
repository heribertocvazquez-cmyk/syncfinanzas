// Cifrado del respaldo en el teléfono (seguro 2, paso 7): el archivo
// de respaldo puede protegerse con una contraseña OPCIONAL, y el
// cifrado se hace entero en el teléfono con WebCrypto — la contraseña
// NUNCA se envía al servidor ni se guarda en ningún lado. El servidor
// no cambia para el cifrado: al restablecer, el cliente descifra el
// archivo y envía el texto plano como hoy.
// Sobre versionado (versión 3): {version: 3, encrypted: true,
// kdf: "pbkdf2-sha256", iterations: 250000, salt, iv, data} donde data
// es el JSON v2 cifrado. El archivo cifrado se identifica solo por
// version 3 + encrypted true. PBKDF2 (250000 iteraciones, SHA-256,
// sal aleatoria de 16 bytes) deriva una clave AES-GCM de 256 bits;
// IV aleatorio de 12 bytes. Si la autenticación GCM falla (contraseña
// incorrecta o archivo alterado), descifrar lanza el error de
// contraseña incorrecta.

export type EncryptedBackupEnvelope = {
  version: 3;
  encrypted: true;
  kdf: "pbkdf2-sha256";
  iterations: 250000;
  salt: string;
  iv: string;
  data: string;
};

export const BACKUP_ENVELOPE_VERSION = 3;
const PBKDF2_ITERATIONS = 250000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
export const WRONG_BACKUP_PASSWORD_MESSAGE = "La contraseña no es correcta. El respaldo no se restauró.";

function bufToB64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] as number);
  return btoa(s);
}

function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

function subtleCrypto(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error("Este dispositivo no puede cifrar el respaldo.");
  return c.subtle;
}

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const subtle = subtleCrypto();
  const base = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptBackup(plaintext: string, password: string): Promise<EncryptedBackupEnvelope> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(password, salt);
  const data = await subtleCrypto().encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    new TextEncoder().encode(plaintext),
  );
  return {
    version: BACKUP_ENVELOPE_VERSION,
    encrypted: true,
    kdf: "pbkdf2-sha256",
    iterations: PBKDF2_ITERATIONS,
    salt: bufToB64(salt),
    iv: bufToB64(iv),
    data: bufToB64(data),
  };
}

export async function decryptBackup(envelope: unknown, password: string): Promise<string> {
  if (!isEncryptedBackup(envelope)) throw new Error("El archivo no es un respaldo protegido válido.");
  try {
    const key = await deriveKey(password, b64ToBytes(envelope.salt));
    const plain = await subtleCrypto().decrypt(
      { name: "AES-GCM", iv: b64ToBytes(envelope.iv) as BufferSource },
      key,
      b64ToBytes(envelope.data),
    );
    return new TextDecoder().decode(plain);
  } catch (e) {
    if (e instanceof Error && e.message === WRONG_BACKUP_PASSWORD_MESSAGE) throw e;
    throw new Error(WRONG_BACKUP_PASSWORD_MESSAGE);
  }
}

export function isEncryptedBackup(parsed: unknown): parsed is EncryptedBackupEnvelope {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const b = parsed as Record<string, unknown>;
  return b.version === BACKUP_ENVELOPE_VERSION && b.encrypted === true;
}
