// Acceso con llave de acceso (passkey / WebAuthn) en el navegador.
// El teléfono muestra Face ID o la huella y la llave privada nunca sale
// del dispositivo: la verificación de firmas la hace el servidor con
// @simplewebauthn/server. La contraseña queda como respaldo.
import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { api, fetchSession } from "../api";

/** ¿El navegador admite WebAuthn? (Safari, Chrome y Edge modernos, sí.) */
export function passkeysSupported(): boolean {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

/** ¿Este dispositivo tiene autenticador propio (Face ID, Touch ID,
 *  huella)? */
export async function platformAuthenticatorAvailable(): Promise<boolean> {
  try {
    return await platformAuthenticatorIsAvailable();
  } catch {
    return false;
  }
}

/** Mensaje formal para un error de la ceremonia WebAuthn (cancelación,
 *  sin llave registrada, dispositivo sin soporte). El nombre del error
 *  viene en `cause` (el DOMException original) o en `name`. */
export function passkeyErrorMessage(err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { name?: string } } | null;
  const name = e?.cause?.name ?? e?.name ?? "";
  if (name === "NotAllowedError") {
    return "Se canceló el acceso con Face ID / huella. Inténtelo de nuevo o entre con su contraseña.";
  }
  if (name === "InvalidStateError") {
    return "Este dispositivo no tiene una llave registrada. Entre con su contraseña.";
  }
  if (name === "NotSupportedError" || name === "SecurityError") {
    return "Este dispositivo no admite el acceso con Face ID / huella.";
  }
  if (name === "AbortError") {
    return "Se canceló el acceso con Face ID / huella. Inténtelo de nuevo o entre con su contraseña.";
  }
  if (e?.message) return e.message;
  return "No se pudo completar el acceso con Face ID / huella. Inténtelo con su contraseña.";
}

type AuthJson = {
  ok?: boolean;
  options?: PublicKeyCredentialRequestOptionsJSON;
  user?: { id?: string; email?: string };
  error?: string;
};

async function postAuth(mode: string, body: Record<string, unknown>): Promise<AuthJson> {
  const res = await fetch("/api/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ mode, ...body }),
  });
  const json = (await res.json().catch(() => null)) as AuthJson | null;
  if (!res.ok) throw new Error(json?.error ?? "No se pudo completar la operación.");
  return json ?? { ok: false };
}

/** Entrada con Face ID / huella. No pide correo: la credencial
 *  descubrible dice quién es. Devuelve true si la sesión quedó iniciada. */
export async function loginWithPasskey(): Promise<boolean> {
  const { options } = await postAuth("passkey-login-options", {});
  if (!options) throw new Error("El acceso con Face ID / huella aún no está disponible.");
  const response = await startAuthentication({ optionsJSON: options });
  await postAuth("passkey-login-verify", { response });
  const u = await fetchSession();
  if (!u) throw new Error("No se pudo iniciar la sesión. Inténtelo de nuevo.");
  return true;
}

/** Registra la llave de este dispositivo. Exige la contraseña actual una
 *  sola vez (la pide el servidor). Devuelve el nombre guardado. */
export async function registerPasskey(deviceName: string, password: string): Promise<string> {
  const { options, tableMissing } = await api.passkeyRegistrationOptions({});
  if (tableMissing || !options) {
    throw new Error("Falta correr supabase/add-passkey-credentials.sql en casa. La app sigue funcionando igual.");
  }
  const response = await startRegistration({
    optionsJSON: options as PublicKeyCredentialCreationOptionsJSON,
  });
  const result = await api.passkeyRegistrationVerify({ response, deviceName, password });
  if (!result.saved) {
    throw new Error("Falta correr supabase/add-passkey-credentials.sql en casa. La app sigue funcionando igual.");
  }
  return result.deviceName;
}
