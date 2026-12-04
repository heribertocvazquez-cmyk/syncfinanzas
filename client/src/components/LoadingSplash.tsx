// Pantalla de entrada (splash) con marca: solo se muestra mientras la app
// revisa la sesión y carga los datos (retorno temprano cuando q.isPending
// en App.tsx). Nebulosa animada (propuesta E, elegida por Heriberto
// 2026-11-20): solo CSS, sin video ni imágenes nuevas — tres capas de
// radial-gradient en los colores de la paleta Marfil/dona que fluyen lento
// como aurora boreal, más dos campos de estrellas que titilan (clases
// .sf-nebula-* y .sf-stars en theme.css). El logo se muestra como loseta
// con esquinas redondeadas y sombra suave (.sf-logo-tile), con el icono
// real de la app (/icon-512.png). La nebulosa queda detrás del contenido
// (z-index) y es oscura para no estorbar la lectura. Con
// prefers-reduced-motion el fondo queda estático.
// NAVIDAD 2026 (revertir en enero, ver REVERTIR-NAVIDAD-2026.md): capa
// de nebulosa dorada/verde (.sf-nebula-xmas), copos de nieve dibujados
// (SVG geométrico de 6 brazos, sin emojis), la marca sin loseta
// (/syncfinanzas-mark.png, con gorro) y «Feliz Navidad» en dorado.
const XMAS_FLAKES = [
  { left: "8%", size: 22, duration: "19s", delay: "-4s", opacity: 0.85 },
  { left: "86%", size: 18, duration: "23s", delay: "-11s", opacity: 0.7 },
  { left: "16%", size: 14, duration: "16s", delay: "-8s", opacity: 0.6 },
  { left: "72%", size: 24, duration: "21s", delay: "-2s", opacity: 0.8 },
  { left: "44%", size: 15, duration: "17s", delay: "-14s", opacity: 0.65 },
  { left: "60%", size: 19, duration: "24s", delay: "-6s", opacity: 0.75 },
];

function XmasFlake({ left, size, duration, delay, opacity }: (typeof XMAS_FLAKES)[number]) {
  return (
    <span
      className="sf-xmas-flake"
      aria-hidden="true"
      style={{ left, top: "-48px", opacity, animationDuration: duration, animationDelay: delay }}
    >
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#F7F2E7" strokeWidth="1.8" strokeLinecap="round">
        <path d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1" />
      </svg>
    </span>
  );
}

export function LoadingSplash() {
  return (
    <div
      className="sf-splash min-h-screen flex flex-col items-center justify-center gap-4 px-6 text-center"
      style={{ backgroundColor: "#151515" }}
      role="status"
      aria-label="Cargando SyncFinanzas"
    >
      <div className="sf-nebula sf-nebula-a" aria-hidden="true" />
      <div className="sf-nebula sf-nebula-b" aria-hidden="true" />
      <div className="sf-nebula sf-nebula-c" aria-hidden="true" />
      <div className="sf-nebula-xmas" aria-hidden="true" />
      <div className="sf-stars" aria-hidden="true" />
      <div className="sf-stars sf-stars-b" aria-hidden="true" />
      {XMAS_FLAKES.map((f, i) => (
        <XmasFlake key={i} {...f} />
      ))}
      <div className="relative z-10 flex flex-col items-center justify-center gap-4">
        <img src="/syncfinanzas-mark.png" alt="SyncFinanzas" width={128} height={170} className="w-32 h-auto" />
        <div className="sf-xmas-rule" aria-hidden="true" />
        <p className="font-display text-3xl font-extrabold text-white leading-none">SyncFinanzas</p>
        <p className="text-sm font-semibold" style={{ color: "#00C2B5" }}>Finanzas del hogar</p>
        <div className="mt-2 flex flex-col items-center gap-3">
          <div className="w-8 h-8 rounded-full border-[3px] border-white/20 border-t-[#00C2B5] animate-spin" aria-hidden="true" />
          <p className="text-xs text-white/60">Cargando…</p>
        </div>
        <div className="mt-6 flex flex-col items-center gap-0.5">
          <p className="text-xs text-white/60">Diseñada por Ren</p>
          <p className="text-base font-bold" style={{ color: "#C9A227" }}>Feliz Navidad</p>
          <p className="text-xs text-white/40">© 2026 SyncFinanzas</p>
        </div>
      </div>
    </div>
  );
}
