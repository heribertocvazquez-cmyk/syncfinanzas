// Visor de los documentos legales de SyncFinanzas (borradores 2026-11-16)
// y del apartado «Versión de prueba». Los textos se muestran íntegros,
// sin reescribir; solo se les da formato (títulos, listas, negritas).
// Se usa en la puerta de aceptación al iniciar y en Configuración →
// Documentos legales, para volver a leerlos sin volver a aceptar.
// Rediseño minimalista (etapa 1, 2026-12-06): filas colapsadas con
// acordeón — un documento abierto a la vez; el distintivo corto de la
// fila es un recorte literal del distintivo real y al abrir se ve
// completo. Los textos, las versiones y los distintivos no se tocaron.
import { useState, type ReactNode } from "react";
import { LEGAL_DOCS, LEGAL_TEST_NOTICE, type LegalDoc } from "../lib/legalDocs";

function renderInline(text: string): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((p, i) =>
    p.startsWith("**") && p.endsWith("**") && p.length > 4 ? <b key={i}>{p.slice(2, -2)}</b> : p,
  );
}

/** Formato mínimo y seguro del markdown de los borradores: títulos,
 *  citas, listas y negritas. Sin HTML inyectado: todo se pinta como
 *  elementos React. */
export function LegalMarkdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flushList = () => {
    if (list.length === 0) return;
    const items = list;
    list = [];
    blocks.push(
      <ul key={`ul-${blocks.length}`} className="list-disc ml-5 space-y-1">
        {items.map((it, i) => (
          <li key={i}>{renderInline(it)}</li>
        ))}
      </ul>,
    );
  };
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (t.startsWith("- ")) {
      list.push(t.slice(2));
      return;
    }
    flushList();
    if (!t) return;
    if (t.startsWith("## ")) {
      blocks.push(
        <h3 key={idx} className="font-display font-bold text-base mt-4 first:mt-0">
          {renderInline(t.slice(3))}
        </h3>,
      );
    } else if (t.startsWith("# ")) {
      blocks.push(
        <h2 key={idx} className="font-display font-bold text-lg">
          {renderInline(t.slice(2))}
        </h2>,
      );
    } else if (t.startsWith("> ")) {
      blocks.push(
        <p key={idx} className="text-sm text-[var(--dim)] border-l-2 border-[var(--gold)] pl-3 my-2">
          {renderInline(t.slice(2))}
        </p>,
      );
    } else {
      blocks.push(
        <p key={idx} className="text-sm mt-2 first:mt-0">
          {renderInline(t)}
        </p>,
      );
    }
  });
  flushList();
  return <>{blocks}</>;
}

/** Documento abierto en el acordeón: «privacy» | «terms» | «refunds» |
 *  «notice», o null con todo colapsado. */
export type OpenLegalDoc = "privacy" | "terms" | "refunds" | "notice" | null;

type RowDoc = { id: string; title: string; badge: string; body: string };

function DocIcon() {
  return (
    <svg
      aria-hidden="true"
      className="w-5 h-5 shrink-0 text-[var(--dim)]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
    </svg>
  );
}

/** Distintivo corto de la fila colapsada: recorte visual del distintivo
 *  real (subcadena literal hasta « — »); sin ese separador, el distintivo
 *  entero (el del apartado «Versión de prueba» ya es corto). */
function shortBadge(badge: string): string {
  return badge.split(" — ")[0] ?? badge;
}

function LegalDocRow({
  doc,
  open,
  onToggle,
  scrollable,
}: {
  doc: RowDoc;
  open: boolean;
  onToggle: () => void;
  scrollable: boolean;
}) {
  return (
    <div id={`doc-${doc.id}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full min-h-[62px] items-center gap-3 py-2 text-left"
      >
        <DocIcon />
        <span className="min-w-0 flex-1">
          <span className="block font-display font-bold">{doc.title}</span>
          <span className="block text-xs text-[var(--dim)] mt-0.5">{shortBadge(doc.badge)}</span>
        </span>
        <span
          aria-hidden="true"
          className={`text-lg leading-none transition-transform ${open ? "rotate-90 text-[var(--accent)]" : "text-[var(--dim)]"}`}
        >
          ›
        </span>
      </button>
      {open && (
        <div className="bg-[var(--surface)] rounded-2xl p-4 mb-2">
          <p className="text-xs font-semibold text-[var(--dim)]">{doc.badge}</p>
          {scrollable ? (
            <div className="relative">
              <div className="mt-3 max-h-72 overflow-y-auto pr-1 [scrollbar-width:thin]">
                <LegalMarkdown text={doc.body} />
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-[var(--surface)] to-transparent"
              />
            </div>
          ) : (
            <div className="mt-3">
              <LegalMarkdown text={doc.body} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Los 3 borradores legales y el apartado «Versión de prueba», para leer.
 *  `acceptedAt` (ISO) muestra cuándo se aceptaron, si ya hay aceptación;
 *  `versions` muestra las versiones aceptadas ese día.
 *  `openId` / `onOpenChange` controlan el acordeón desde fuera (App lo
 *  usa para que «Volver a leer» abra el documento antes de desplazar);
 *  sin ellos el componente guarda su propio estado. */
export function LegalDocumentsView({
  acceptedAt,
  versions,
  openId,
  onOpenChange,
}: {
  acceptedAt?: string | null;
  versions?: { privacy: string; terms: string; refunds: string; notice: string } | null;
  openId?: OpenLegalDoc;
  onOpenChange?: (id: OpenLegalDoc) => void;
}) {
  const acceptedLabel = (() => {
    if (!acceptedAt) return null;
    try {
      return new Date(acceptedAt).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
    } catch {
      return null;
    }
  })();
  const [innerOpen, setInnerOpen] = useState<OpenLegalDoc>(null);
  const open = openId !== undefined ? openId : innerOpen;
  const setOpen = onOpenChange ?? setInnerOpen;
  const toggle = (id: Exclude<OpenLegalDoc, null>) => setOpen(open === id ? null : id);
  const noticeDoc: RowDoc = { ...LEGAL_TEST_NOTICE, id: "notice" };
  return (
    <div className="space-y-4">
      {acceptedLabel && (
        <p className="text-xs text-[var(--dim)]" role="status">
          Usted aceptó estos documentos el {acceptedLabel}.
        </p>
      )}
      {acceptedLabel && versions && (
        <p className="text-xs text-[var(--dim)]">
          Versiones aceptadas: aviso de privacidad {versions.privacy}, términos y condiciones {versions.terms}, política de reembolsos {versions.refunds} y versión de prueba {versions.notice}.
        </p>
      )}
      <div className="divide-y divide-[var(--border)]">
        {LEGAL_DOCS.map((doc: LegalDoc) => (
          <LegalDocRow key={doc.id} doc={doc} open={open === doc.id} onToggle={() => toggle(doc.id)} scrollable />
        ))}
        <LegalDocRow doc={noticeDoc} open={open === "notice"} onToggle={() => toggle("notice")} scrollable={false} />
      </div>
    </div>
  );
}
