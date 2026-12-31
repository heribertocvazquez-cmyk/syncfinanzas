import { useEffect, useRef, useState } from "react";

// Refresco sin recargar (diseño aprobado 2026-12-11, «Constrúyelo así»
// 2026-12-30; petición de Rebe vía Copito): bajar con el dedo desde
// arriba del todo refresca SOLO los datos, sin recargar la página, sin
// splash y sin salir de la pantalla (la pestaña y el detalle abiertos
// se conservan porque no se toca ningún estado de navegación).
//
// Hoy, sin este gesto propio, bajar en el navegador o en la PWA de
// Android puede disparar la recarga nativa de la página entera: splash
// de 5 s y se pierde la pantalla en la que estaba. El
// overscroll-behavior-y: none de theme.css (ahora también fuera de
// standalone) apaga esa recarga nativa y este componente pone el gesto
// propio en su lugar.
//
// Reglas del gesto (mínimas y documentadas):
// - Solo actúa con la página arriba del todo (scrollY <= 0), un solo
//   dedo y arrastre hacia abajo. Con desplazamiento mayor que cero, o
//   gesto horizontal, no hace nada: el desplazamiento normal manda.
// - No interfiere con campos (input, textarea, select,
//   contenteditable): si el toque empieza ahí, no se sigue el gesto.
// - No actúa con el cajón/menú abierto (prop disabled, la pone App con
//   menuOpen) ni con un modal abierto: los modales de la app se pintan
//   con aria-modal="true", así que basta buscar uno en el DOM al
//   empezar el toque. Tampoco si el toque empieza dentro de un
//   contenedor con desplazamiento propio ya desplazado (scrollTop > 0):
//   ese contenedor se desplaza primero.
// - Durante el arrastre válido se hace preventDefault en touchmove
//   (listener passive: false solo en touchmove/touchend; touchstart es
//   pasivo) para que el navegador no recargue ni rebote. Al soltar con
//   arrastre, preventDefault en touchend evita el clic sintético sobre
//   lo que haya bajo el dedo.
// - Umbral de 72 px: por debajo, al soltar no refresca. Pasado el
//   umbral el indicador se amortigua (cada px extra mueve 0.35 px,
//   tope 104 px) para que se sienta el límite.
// - Mientras refresca (prop refreshing, compartida con el botón
//   «Actualizar datos» de Tandas) el indicador dice «Actualizando…»
//   con spinner y el gesto no se vuelve a disparar.
// - prefers-reduced-motion: la transición y el giro se apagan en
//   theme.css (.sf-pull-refresh / .sf-refresh-spinner).
export const PULL_REFRESH_THRESHOLD_PX = 72;
const PULL_MAX_PX = 104;

function pageScrollTop(): number {
  if (typeof window === "undefined") return 0;
  const docTop = typeof document !== "undefined" ? document.documentElement?.scrollTop ?? 0 : 0;
  return Math.max(window.scrollY || 0, docTop || 0);
}

function startsInBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable]")) return true;
  // Contenedor con desplazamiento propio ya desplazado: manda él.
  let el: Element | null = target;
  while (el && el !== document.body && el !== document.documentElement) {
    const node = el as HTMLElement;
    if (node.scrollHeight > node.clientHeight + 1 && node.scrollTop > 0) return true;
    el = el.parentElement;
  }
  return false;
}

export function PullToRefresh(p: {
  onRefresh: () => void | Promise<void>;
  refreshing: boolean;
  disabled?: boolean;
}) {
  const [pull, setPull] = useState(0);
  const [dragging, setDragging] = useState(false);
  const stateRef = useRef({ startX: 0, startY: 0, tracking: false, pull: 0 });
  const propsRef = useRef(p);
  propsRef.current = p;

  useEffect(() => {
    const st = stateRef.current;
    const reset = () => {
      st.tracking = false;
      st.pull = 0;
      setPull(0);
      setDragging(false);
    };
    const onTouchStart = (e: TouchEvent) => {
      const props = propsRef.current;
      if (props.disabled || props.refreshing) return;
      if (e.touches.length !== 1) return;
      if (pageScrollTop() > 0) return;
      if (typeof document !== "undefined" && document.querySelector('[aria-modal="true"]')) return;
      if (startsInBlockedTarget(e.target)) return;
      const t = e.touches[0];
      if (!t) return;
      st.startX = t.clientX;
      st.startY = t.clientY;
      st.tracking = true;
      st.pull = 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!st.tracking) return;
      if (e.touches.length !== 1) {
        reset();
        return;
      }
      const t = e.touches[0];
      if (!t) { reset(); return; }
      const dy = t.clientY - st.startY;
      const dx = t.clientX - st.startX;
      // Hacia arriba, horizontal o ya con desplazamiento: no es el
      // gesto; se suelta sin tocar nada.
      if (dy <= 0 || Math.abs(dx) > dy || pageScrollTop() > 0) {
        reset();
        return;
      }
      e.preventDefault();
      const damped =
        dy <= PULL_REFRESH_THRESHOLD_PX
          ? dy
          : PULL_REFRESH_THRESHOLD_PX + (dy - PULL_REFRESH_THRESHOLD_PX) * 0.35;
      st.pull = Math.min(damped, PULL_MAX_PX);
      setPull(st.pull);
      setDragging(true);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!st.tracking) return;
      const reached = st.pull >= PULL_REFRESH_THRESHOLD_PX;
      const dragged = st.pull > 10;
      reset();
      if (dragged && e.cancelable) e.preventDefault();
      if (reached && !propsRef.current.disabled && !propsRef.current.refreshing) {
        void propsRef.current.onRefresh();
      }
    };
    const onTouchCancel = () => {
      if (st.tracking) reset();
    };
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: false });
    window.addEventListener("touchcancel", onTouchCancel, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
    };
  }, []);

  const visible = p.refreshing || pull > 8;
  const label = p.refreshing
    ? "Actualizando…"
    : pull >= PULL_REFRESH_THRESHOLD_PX
      ? "Suelte para actualizar"
      : "Deslice para actualizar";
  // La píldora baja con el dedo; refrescando se queda asomada arriba.
  const offset = p.refreshing ? 56 : pull;

  return (
    <div
      aria-hidden={!visible}
      className="sf-pull-refresh fixed left-1/2 z-[70] pointer-events-none"
      style={{
        top: "calc(env(safe-area-inset-top, 0px) + 8px)",
        transform: `translate(-50%, ${visible ? offset - 48 : -64}px)`,
        opacity: visible ? 1 : 0,
        transition: dragging ? "none" : undefined,
      }}
    >
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-lg px-4 py-2 text-sm font-semibold whitespace-nowrap"
      >
        {p.refreshing ? (
          <span
            aria-hidden="true"
            className="sf-refresh-spinner inline-block w-4 h-4 rounded-full border-2 border-[var(--border)] border-t-[var(--gold-text)]"
          />
        ) : (
          <svg
            aria-hidden="true"
            className="w-4 h-4 text-[var(--gold-text)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ transform: pull >= PULL_REFRESH_THRESHOLD_PX ? "rotate(180deg)" : undefined }}
          >
            <path d="M12 3v13" />
            <path d="m6 11 6 6 6-6" />
            <path d="M5 21h14" />
          </svg>
        )}
        <span>{label}</span>
      </div>
    </div>
  );
}
