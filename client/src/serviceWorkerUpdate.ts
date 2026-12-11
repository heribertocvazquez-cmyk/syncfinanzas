// Actualizaciones de la aplicación (PWA).
// El service worker guarda la cáscara de la app para que la versión
// instalada abra rápido, pero eso hacía que sirviera la versión vieja
// aunque se recargara: el navegador solo descarga un service worker nuevo
// cuando el archivo cambia, y nada avisaba al usuario.
// Ahora cada despliegue cambia la versión en public/sw.js (SW_VERSION).
// Cuando el navegador encuentra el worker nuevo, este queda en espera sin
// activarse solo, y este módulo avisa a la app (evento sf-update-available)
// para que muestre el aviso "Hay una nueva versión" con el botón
// Actualizar. Al pulsarlo, la página le pide al worker en espera que se
// active (SKIP_WAITING) y recarga cuando toma el control. La sesión y los
// datos no se tocan: viven en Supabase y la recarga solo cambia el código
// de la aplicación.
//
// REVISIONES: además de al volver a la app, se revisa 3 veces al día
// (cada 8 horas), al recuperar el foco, al restaurar la página y al abrir
// la campanilla. Tres veces al día basta para avisar sin gastar recurso
// ni memoria: cada revisión es solo una petición pequeña del archivo
// sw.js, y en segundo plano los temporizadores se suspenden. El navegador
// por su cuenta solo revisa una vez cada 24 h; estas revisiones usan
// registration.update() explícito, que salta ese límite, igual que el
// botón manual "Buscar actualizaciones".
import { APP_VERSION } from "./version";
export const APP_UPDATE_EVENT = "sf-update-available";
// Aviso de que la actualización en espera ya no existe (el worker se
// volvió redundante o el navegador lo descartó): la app oculta el aviso
// para no ofrecer un botón que no puede hacer nada.
export const APP_UPDATE_GONE_EVENT = "sf-update-gone";
// Tiempo límite para que la recarga llegue tras pedir la activación:
// si no llega, el botón vuelve a servir con «Reintentar».
export const UPDATE_APPLY_TIMEOUT_MS = 15000;

let registration: ServiceWorkerRegistration | null = null;
let updateNotified = false;
let updateApplied = false;
let reloadScheduled = false;

function notifyUpdateAvailable() {
  if (updateNotified) return;
  updateNotified = true;
  window.dispatchEvent(new CustomEvent(APP_UPDATE_EVENT));
}

function notifyUpdateGone() {
  if (!updateNotified) return;
  updateNotified = false;
  window.dispatchEvent(new CustomEvent(APP_UPDATE_GONE_EVENT));
}

// Limpia el aviso cuando ya no hay worker en espera: la bandera
// `updateNotified` se prendía una vez y quedaba prendida para siempre,
// así que el aviso seguía ofreciendo actualizar aunque el worker en
// espera ya no existiera (redundante tras otra revisión, o descartado
// por el navegador). Pulsar Actualizar entonces no hacía nada y el
// botón se quedaba en «Actualizando…» sin salida.
function clearStaleNotice() {
  if (!updateNotified) return;
  if (registration?.waiting) return;
  notifyUpdateGone();
}

// Marca en sessionStorage: la carga siguiente a una actualización
// automática salta el mínimo de 5 s del splash (un solo intro, sin
// segundo intro completo). Se pone ANTES de pedir la activación, porque
// la recarga llega por controllerchange en cuanto el worker toma el
// control. Solo la lleva la automática: la actualización manual de la
// campanilla recarga con el intro normal.
export const SPLASH_SKIP_MARK = "sf-update-splash-skip";

// Comparación de versión (guarda clave, compartida por la campana y por
// la automática). La campana NUNCA comparaba versiones: se encendía por
// cualquier worker en espera, y como el worker viejo sirve las
// navegaciones network-first, la página ya podía correr el bundle nuevo
// mientras el worker nuevo seguía en espera (falso positivo: ofrecía una
// «versión nueva» que la página ya tenía; ver
// campana-version-intermitencia-diagnostico.md). La versión del worker en
// espera no se expone directamente: se lee de /sw.js (fetch no-cache,
// ~3,5 KB) y se compara con APP_VERSION. Solo si difieren hay algo que
// actualizar. Sin prueba de diferencia (no se pudo leer /sw.js), se
// responde que no: ni campana ni automática.
let cachedWaitingVersion: { worker: ServiceWorker; version: string | null } | null = null;
async function getWaitingVersion(): Promise<string | null> {
  const waiting = registration?.waiting ?? null;
  if (!waiting) return null;
  if (cachedWaitingVersion && cachedWaitingVersion.worker === waiting) return cachedWaitingVersion.version;
  let version: string | null = null;
  try {
    const res = await fetch("/sw.js", { cache: "no-cache" });
    const text = await res.text();
    const m = text.match(/const SW_VERSION\s*=\s*["']([^"']+)["']/);
    version = m && m[1] ? m[1] : null;
  } catch {
    version = null;
  }
  cachedWaitingVersion = { worker: waiting, version };
  return version;
}

export async function isWaitingVersionNew(): Promise<boolean> {
  const waiting = registration?.waiting ?? null;
  if (!waiting) return false;
  const version = await getWaitingVersion();
  if (version == null) return false;
  return version !== APP_VERSION;
}

// HUNK CAMPANA (separable): avisar solo si la versión en espera difiere
// de la que corre. Es el mismo comparador que usa la automática; sin este
// hunk, la campana vuelve a avisar por cualquier worker en espera.
async function notifyUpdateAvailableIfNew(): Promise<void> {
  if (await isWaitingVersionNew()) notifyUpdateAvailable();
}

// Lee y consume la marca de salto del splash (una sola vez por carga:
// la segunda lectura devuelve lo mismo sin volver a tocar el
// almacenamiento, así el doble render no la pierde). La carga siguiente
// a una actualización automática arranca con el mínimo de 5 s ya
// cumplido y solo muestra el círculo de «Cargando…» hasta llenarse.
let splashSkipConsumed: boolean | null = null;
export function consumeSplashSkipMark(): boolean {
  if (splashSkipConsumed !== null) return splashSkipConsumed;
  let skip = false;
  try {
    skip = sessionStorage.getItem(SPLASH_SKIP_MARK) === "1";
    if (skip) sessionStorage.removeItem(SPLASH_SKIP_MARK);
  } catch {
    skip = false;
  }
  splashSkipConsumed = skip;
  return skip;
}

// Si el aviso ya se disparó antes de que la app montara su oyente (el
// worker nuevo quedó en espera antes de que React montara), la app lo
// puede consultar al arrancar en vez de esperar a que el evento llegue.
// HUNK CAMPANA (separable): con worker en espera se verifica la versión:
// un worker en espera con la MISMA versión que la que corre no enciende
// la campana (falso positivo). Sin worker en espera vale la bandera.
export async function isUpdateAvailable(): Promise<boolean> {
  if (!registration?.waiting) return updateNotified;
  return isWaitingVersionNew();
}

function trackWorker(worker: ServiceWorker | null) {
  if (!worker) return;
  if (worker.state === "installed" && registration?.waiting === worker) {
    // HUNK CAMPANA (separable): el aviso solo si la versión difiere.
    void notifyUpdateAvailableIfNew();
    // Si el worker llegó durante el splash, aplicar detrás del intro.
    void maybeAutoApplyUpdate();
  }
  worker.addEventListener("statechange", () => {
    if (worker.state === "installed" && registration?.waiting === worker) {
      // HUNK CAMPANA (separable): el aviso solo si la versión difiere.
      void notifyUpdateAvailableIfNew();
      // Si el worker llegó durante el splash, aplicar detrás del intro.
      void maybeAutoApplyUpdate();
    }
    // El worker en espera se volvió redundante (otra revisión instaló
    // uno más nuevo, o el navegador lo descartó): el aviso ya no vale.
    if (worker.state === "redundant") clearStaleNotice();
  });
}

function waitForWaiting(reg: ServiceWorkerRegistration, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (reg.waiting) return resolve(true);
    const worker = reg.installing;
    if (!worker) return resolve(false);
    const timer = window.setTimeout(() => resolve(!!reg.waiting), timeoutMs);
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" || worker.state === "redundant") {
        window.clearTimeout(timer);
        resolve(!!reg.waiting);
      }
    });
  });
}

export function registerAppServiceWorker() {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        registration = reg;
        if (reg.waiting) {
          // HUNK CAMPANA (separable): el aviso solo si la versión difiere.
          void notifyUpdateAvailableIfNew();
          // Seguir también al worker que ya estaba en espera: si se
          // vuelve redundante, el aviso debe apagarse.
          trackWorker(reg.waiting);
        }
        reg.addEventListener("updatefound", () => trackWorker(reg.installing));
        // La actualización automática detrás del splash también corre al
        // completar el registro: en una apertura fría, el montaje de App
        // puede correr antes de que el registro exista, así que la
        // revisión del montaje sola no basta.
        void maybeAutoApplyUpdate();
        // Revisar si hay versión nueva al volver a la app.
        document.addEventListener("visibilitychange", () => {
          if (!document.hidden) void checkForAppUpdate();
        });
        // Revisión periódica 3 veces al día (cada 8 horas): basta para
        // avisar de una versión nueva sin gastar recurso ni memoria; en
        // segundo plano los temporizadores se suspenden.
        window.setInterval(() => {
          void checkForAppUpdate();
        }, 8 * 60 * 60 * 1000);
        // Revisar también al recuperar el foco y al restaurar la página:
        // en iPhone la PWA no recarga al reabrirla, así que la navegación
        // no dispara la revisión.
        window.addEventListener("focus", () => {
          void checkForAppUpdate();
        });
        window.addEventListener("pageshow", () => {
          void checkForAppUpdate();
        });
      })
      .catch(() => {
        // Sin service worker la aplicación sigue funcionando en línea.
      });
  });
  // Recargar solo cuando se aplicó una actualización (no en la primera
  // instalación, donde el worker también toma el control).
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (updateApplied && !reloadScheduled) {
      reloadScheduled = true;
      window.location.reload();
    }
  });
}

// Revisión manual (Hogar → Buscar actualizaciones). Devuelve si hay una
// versión nueva en espera, si ya está al día, o si no se pudo revisar.
export async function checkForAppUpdate(): Promise<"update" | "latest" | "unavailable"> {
  if (!registration) return "unavailable";
  try {
    await registration.update();
  } catch {
    return "unavailable";
  }
  if (registration.waiting) {
    // HUNK CAMPANA (separable): solo hay actualización si la versión en
    // espera difiere de la que corre; si es la misma, el aviso sería el
    // falso positivo y se apaga como rancio.
    if (await isWaitingVersionNew()) {
      notifyUpdateAvailable();
      return "update";
    }
    clearStaleNotice();
    return "latest";
  }
  const found = await waitForWaiting(registration, 10000);
  if (found) {
    // HUNK CAMPANA (separable): lo mismo para el worker que llegó
    // durante la espera.
    if (await isWaitingVersionNew()) {
      notifyUpdateAvailable();
      return "update";
    }
    clearStaleNotice();
    return "latest";
  }
  // No hay worker en espera: si el aviso seguía prendido de una
  // revisión anterior, ya no vale y se apaga.
  clearStaleNotice();
  return "latest";
}

// Aplica la versión nueva en espera: el worker se activa y la página
// recarga sola cuando toma el control. No cierra la sesión ni borra datos.
// Devuelve si se aplicó o si ya no había actualización en espera: antes
// era void y si no había worker en espera no hacía nada en silencio,
// mientras la app ya había puesto el botón en «Actualizando…» y nunca
// lo volvía a habilitar. Si no hay worker en espera, reintenta una
// revisión antes de rendirse.
// Con skipSplashMin (solo la automática detrás del splash), la recarga
// lleva la marca para que la carga siguiente salte el mínimo de 5 s del
// splash (un solo intro). La actualización manual de la campanilla no
// lleva marca: recarga con el intro normal.
export async function applyAppUpdate(opts?: { skipSplashMin?: boolean }): Promise<"applied" | "no-update"> {
  let waiting = registration?.waiting ?? null;
  if (!waiting && registration) {
    try {
      await registration.update();
    } catch {
      // Sin red no se puede revisar: no hay nada que aplicar.
    }
    await waitForWaiting(registration, 10000);
    waiting = registration.waiting;
  }
  if (!waiting) {
    clearStaleNotice();
    return "no-update";
  }
  if (opts?.skipSplashMin) {
    try {
      sessionStorage.setItem(SPLASH_SKIP_MARK, "1");
    } catch {
      // Sin almacenamiento la recarga muestra el intro normal.
    }
  }
  updateApplied = true;
  waiting.postMessage({ type: "SKIP_WAITING" });
  return "applied";
}

// Predicado del splash (lo pone main.tsx): ¿sigue el intro en pantalla?
// La automática solo aplica mientras el intro sigue mostrándose, es
// decir, antes de la primera interacción: si el worker nuevo aparece
// DESPUÉS del splash, queda solo la campana, sin recarga forzada a mitad
// de uso (un formulario a medias se pierde con la recarga).
let splashPredicate: (() => boolean) | null = null;
export function setUpdateSplashPredicate(fn: () => boolean): void {
  splashPredicate = fn;
}

let autoApplyRunning = false;

// Actualización automática detrás del splash. Se llama al completar el
// registro, cuando un worker nuevo queda en espera y al montar App (la
// revisión explícita): los tres caminos se cubren entre sí, porque en
// una apertura fría el registro puede no existir aún al montar App, y el
// worker puede instalarse después del registro. Solo aplica si:
//   1. el splash sigue en pantalla (predicado),
//   2. la revisión encuentra un worker en espera, y
//   3. su versión difiere de la que corre (guarda propia de la
//      automática, independiente del hunk de la campana: aunque la
//      campana volviera a avisar por cualquier worker en espera, la
//      automática nunca recargaría la misma versión).
// Una sola aplicación por apertura: updateApplied/reloadScheduled ya
// impiden repetir la recarga, y autoApplyRunning serializa los intentos
// concurrentes (registro + montaje + worker tardío).
export async function maybeAutoApplyUpdate(): Promise<boolean> {
  if (updateApplied || autoApplyRunning) return false;
  autoApplyRunning = true;
  try {
    if (splashPredicate && !splashPredicate()) return false;
    const result = await checkForAppUpdate();
    if (result !== "update") return false;
    if (splashPredicate && !splashPredicate()) return false;
    if (!(await isWaitingVersionNew())) return false;
    return (await applyAppUpdate({ skipSplashMin: true })) === "applied";
  } finally {
    autoApplyRunning = false;
  }
}
