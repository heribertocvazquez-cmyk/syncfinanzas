// Auto-envío del inicio de sesión tras autollenado (2026-12-04).
// Cuando el teléfono rellena la clave guardada (iOS: «Rellenar
// contraseña» con Face ID; Chrome/Android igual), la app entra directa
// sin que la persona tenga que tocar «Iniciar sesión».
// Detección: el navegador avisa con `animationstart` cuando aplica el
// estilo `:-webkit-autofill` a un campo (las animaciones son vacías:
// no cambian nada visual, solo existen para detectar el rellenado; ver
// theme.css). Solo modo inicio de sesión; el botón «Entrar con Face ID /
// huella» y el flujo de passkeys no se tocan.
import { useEffect, useRef } from "react";
import type { AnimationEvent as ReactAnimationEvent, FormEvent as ReactFormEvent } from "react";

/** Espera tras el rellenado para que se vea que los campos se llenaron. */
export const AUTO_SUBMIT_DELAY_MS = 500;

/** Nombres de las animaciones no-op definidas en theme.css. */
export const AUTOFILL_START_ANIMATION = "sf-autofill-start";
export const AUTOFILL_CANCEL_ANIMATION = "sf-autofill-cancel";

export type AutofillField = "email" | "password";

/** Máquina de estados pura del auto-envío (sin DOM ni temporizadores,
 *  para poder comprobarla en unidad). Un «rellenado» es un episodio:
 *  ambos campos autollenados. Cada episodio permite UN solo intento. */
export class AutofillLoginTracker {
  private filled: Record<AutofillField, boolean> = { email: false, password: false };
  private attempted = false;

  /** Marca un campo como rellenado por autollenado. Devuelve true si
   *  con esto ambos campos están rellenados y aún no se intentó el envío
   *  para este rellenado. */
  noteAutofill(field: AutofillField): boolean {
    this.filled[field] = true;
    return this.filled.email && this.filled.password && !this.attempted;
  }

  /** El navegador retiró el autollenado de un campo (se borró el valor
   *  o se dejó de aplicar el estilo): el episodio termina y se puede
   *  intentar de nuevo con un rellenado nuevo. */
  noteAutofillRemoved(field: AutofillField): void {
    this.filled[field] = false;
    this.attempted = false;
  }

  /** Tecleo o edición manual en un campo: cancela el envío pendiente. */
  noteManualInput(field: AutofillField): void {
    this.filled[field] = false;
    this.attempted = false;
  }

  /** Marca que ya se hizo el intento de envío para este rellenado. */
  markAttempted(): void {
    this.attempted = true;
  }

  get ready(): boolean {
    return this.filled.email && this.filled.password && !this.attempted;
  }

  isFilled(field: AutofillField): boolean {
    return this.filled[field];
  }

  get hasAttempted(): boolean {
    return this.attempted;
  }

  reset(): void {
    this.filled.email = false;
    this.filled.password = false;
    this.attempted = false;
  }
}

/** ¿El campo está marcado por el navegador como autollenado ahora mismo?
 *  El propio autollenado dispara un evento `input` en los navegadores
 *  modernos: sin este filtro, ese evento se confundiría con tecleo y
 *  cancelaría el envío. Cuando la persona teclea en un campo autollenado,
 *  el navegador retira el marcado al mismo tiempo, así que en ese momento
 *  ya no coincide. Sin soporte (jsdom, navegadores viejos) devuelve
 *  false: todo `input` se trata como manual. */
export function isFieldAutofilled(input: HTMLInputElement): boolean {
  for (const selector of [":-webkit-autofill", ":autofill"]) {
    try {
      if (input.matches(selector)) return true;
    } catch {
      // Selector no soportado en este entorno: se prueba el siguiente.
    }
  }
  return false;
}

export interface AutofillAutoSubmitOptions {
  /** Solo en modo inicio de sesión: en crear cuenta / recuperación no se dispara. */
  enabled: boolean;
  /** La app ya está enviando (botón deshabilitado): no se dispara otro envío. */
  busy: boolean;
  /** Envía el formulario por el camino existente (requestSubmit). */
  submitForm: () => void;
}

/** Cablea el auto-envío en los dos campos del inicio de sesión.
 *  Devuelve los manejadores para los inputs (onAnimationStart/onInput). */
export function useAutofillAutoSubmit({ enabled, busy, submitForm }: AutofillAutoSubmitOptions) {
  const trackerRef = useRef<AutofillLoginTracker | null>(null);
  if (trackerRef.current === null) trackerRef.current = new AutofillLoginTracker();
  const submitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitFormRef = useRef(submitForm);
  submitFormRef.current = submitForm;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const clearSubmitTimer = () => {
    if (submitTimerRef.current !== null) {
      clearTimeout(submitTimerRef.current);
      submitTimerRef.current = null;
    }
  };
  const clearCancelTimer = () => {
    if (cancelTimerRef.current !== null) {
      clearTimeout(cancelTimerRef.current);
      cancelTimerRef.current = null;
    }
  };

  // Al salir del modo inicio de sesión (o desmontar), se cancela lo
  // pendiente y se reinicia el estado.
  useEffect(() => {
    if (!enabled) {
      clearSubmitTimer();
      clearCancelTimer();
      trackerRef.current?.reset();
    }
    return () => {
      clearSubmitTimer();
      clearCancelTimer();
    };
    // Los limpiadores solo dependen de `enabled`: el resto vive en refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  const handleAnimationStart =
    (field: AutofillField) => (e: ReactAnimationEvent<HTMLInputElement>) => {
      if (!enabled) return;
      if (e.animationName === AUTOFILL_START_ANIMATION) {
        if (trackerRef.current!.noteAutofill(field)) {
          clearSubmitTimer();
          submitTimerRef.current = setTimeout(() => {
            submitTimerRef.current = null;
            // Un solo intento por rellenado: se marca antes de enviar,
            // envíe o no (si la app ya está ocupada, no se duplica).
            trackerRef.current!.markAttempted();
            if (!busyRef.current) submitFormRef.current();
          }, AUTO_SUBMIT_DELAY_MS);
        }
      } else if (e.animationName === AUTOFILL_CANCEL_ANIMATION) {
        clearSubmitTimer();
        trackerRef.current!.noteAutofillRemoved(field);
      }
    };

  const handleInput =
    (field: AutofillField) => (e: ReactFormEvent<HTMLInputElement>) => {
      if (!enabled) return;
      const target = e.currentTarget;
      // El propio autollenado dispara un `input`: si el campo sigue
      // marcado como autollenado, no es tecleo.
      if (isFieldAutofilled(target)) return;
      // El estilo puede aplicarse después del evento: se vuelve a
      // comprobar en el siguiente turno; si para entonces el campo está
      // marcado, era el autollenado y no se cancela. La espera del envío
      // (500 ms) es mucho mayor, así que el tecleo real sigue cancelando
      // a tiempo.
      clearCancelTimer();
      cancelTimerRef.current = setTimeout(() => {
        cancelTimerRef.current = null;
        if (isFieldAutofilled(target)) return;
        clearSubmitTimer();
        trackerRef.current!.noteManualInput(field);
      }, 0);
    };

  return { handleAnimationStart, handleInput };
}
