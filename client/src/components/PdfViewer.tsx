// Visor de guías en PDF (sustituye a PdfViewer de @hatch/space-sdk/pdf).
// Usa el visor nativo del navegador dentro de un iframe, con controles en
// español para cambiar de página (fragmento #page=N), descargar el PDF y
// cerrar con la × del modal.
//
// El visor nativo no informa el total de páginas, así que el total se pasa
// explícito (totalPages, contado del archivo) para el indicador
// «Página N de M» y para el tope de «Página siguiente» (arreglo #169).
// Sin total, el indicador muestra solo la página actual y no hay tope.
//
// Carga y errores (arreglo #169): mientras el iframe no confirma la carga
// se muestra labels.loading; si el iframe avisa error, o si pasan
// LOAD_TIMEOUT_MS sin que cargue, se muestra labels.loadError con el
// enlace de descarga. React NO conecta onError en un <iframe> (solo
// conecta onLoad en iframe/object/embed; onError lo conecta en img,
// source y medios), así que el prop onError sería código muerto: el
// error se escucha de forma imperativa con addEventListener sobre el
// elemento (ref). El temporizador es la segunda red: atrapa la carga
// fallida que no dispara ningún evento.
// Con src vacío no hay nada que cargar: se muestra el error sin enlace
// (un href="" apuntaría a la página actual).
import { useEffect, useRef, useState } from "react";

const LOAD_TIMEOUT_MS = 10000;

export interface PdfViewerLabels {
  loading: string;
  loadError: string;
  pageError: string;
  previousPage: string;
  nextPage: string;
  pageIndicator: (page: number, total: number) => string;
  navigationAriaLabel: string;
  pageAriaLabel: (page: number, total: number) => string;
}

export function PdfViewer({
  src,
  totalPages,
  ariaLabel,
  labels,
}: {
  src: string;
  totalPages?: number;
  ariaLabel?: string;
  labels: PdfViewerLabels;
}) {
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<number | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const total =
    typeof totalPages === "number" && totalPages > 0 ? totalPages : null;
  const atLast = total !== null && page >= total;

  // Al cambiar de guía se reinicia la carga desde la página 1.
  useEffect(() => {
    setPage(1);
    setLoading(true);
    setFailed(false);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [src]);

  // Si el iframe no confirma la carga en LOAD_TIMEOUT_MS, se muestra el
  // error de carga (el error del iframe no siempre llega, y en algunos
  // navegadores la carga fallida no dispara ningún evento).
  useEffect(() => {
    if (!src || !loading || failed) return;
    timerRef.current = window.setTimeout(() => {
      setLoading(false);
      setFailed(true);
    }, LOAD_TIMEOUT_MS);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [src, loading, failed]);

  // El error del iframe se escucha de forma imperativa: React no conecta
  // onError en <iframe> (prepareToHydrateHostInstance solo conecta load
  // en iframe/object/embed), así que el prop onError nunca se dispararía.
  useEffect(() => {
    const el = iframeRef.current;
    if (!el || failed) return;
    const onErr = () => {
      setLoading(false);
      setFailed(true);
    };
    el.addEventListener("error", onErr);
    return () => el.removeEventListener("error", onErr);
  }, [src, failed]);

  // Sin src no hay nada que cargar (hoy inalcanzable desde la interfaz:
  // los 5 grupos están mapeados). Se muestra el error sin enlace de
  // descarga, porque un href="" apuntaría a la página actual.
  if (!src) {
    return (
      <div>
        <p className="text-sm text-[var(--red)] py-6 text-center">
          {labels.loadError}
        </p>
      </div>
    );
  }

  const indicatorText =
    total !== null ? labels.pageIndicator(page, total) : `Página ${page}`;
  const indicatorAria =
    total !== null
      ? labels.pageAriaLabel(page, total)
      : `Página ${page} de la guía`;

  return (
    <div>
      <div
        className="flex items-center justify-between gap-2 pb-2"
        role="navigation"
        aria-label={labels.navigationAriaLabel}
      >
        <button
          type="button"
          aria-label={labels.previousPage}
          className="rounded-full border px-4 py-2 text-sm font-bold disabled:opacity-50"
          disabled={page <= 1}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          {labels.previousPage}
        </button>
        <p className="text-sm font-semibold" aria-label={indicatorAria}>
          {indicatorText}
        </p>
        <button
          type="button"
          aria-label={labels.nextPage}
          className="rounded-full border px-4 py-2 text-sm font-bold disabled:opacity-50"
          disabled={atLast}
          onClick={() =>
            setPage((p) => (total !== null ? Math.min(total, p + 1) : p + 1))
          }
        >
          {labels.nextPage}
        </button>
      </div>
      {loading && !failed && (
        <p className="text-sm text-center py-2" role="status">
          {labels.loading}
        </p>
      )}
      {failed ? (
        <p className="text-sm text-[var(--red)] py-6 text-center">
          {labels.loadError}{" "}
          <a className="underline font-bold" href={src} download>
            Descargar la guía en PDF
          </a>
        </p>
      ) : (
        <iframe
          ref={iframeRef}
          title={ariaLabel ?? "Guía en PDF"}
          src={`${src}#page=${page}&toolbar=0`}
          className="w-full rounded-2xl border"
          style={{ height: "62vh", background: "#fff" }}
          onLoad={() => setLoading(false)}
        />
      )}
      {!failed && (
        <p className="text-center pt-2">
          <a className="text-sm underline font-bold" href={src} download>
            Descargar la guía en PDF
          </a>
        </p>
      )}
    </div>
  );
}
