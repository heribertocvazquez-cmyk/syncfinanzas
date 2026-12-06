// Sección «Facturas» dentro de la vista de IVA del módulo de Análisis
// (2026-12-05, subida de facturas CFDI).
//
// El XML se lee en el teléfono (lib/cfdi.ts) y solo viajan al servidor los
// campos extraídos: el XML crudo nunca sale del dispositivo. El ligado se
// propone por monto exacto y fecha ±3 días, pero siempre lo confirma usted:
// nada se liga solo. Al ligar, la factura manda sobre el IVA del gasto.
// Los totales del análisis salen de los movimientos; las facturas solo
// alimentan la comparación de lo acreditable (sin doble conteo).
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { Api } from "../api";
import { money2 } from "../lib/format";
import { logUsageEvent } from "../lib/usageLog";
import { parseCfdiXml, type CfdiParsed, type InvoiceCandidate, type ReviewInvoice } from "../lib/cfdi";
import { parseSatMetadata, satStatusLabel, type SatMetadataParseResult } from "../lib/satMetadata";

type Analysis = Awaited<ReturnType<Api["getFinancialAnalysis"]>>;
type InvoiceListItem = Analysis["invoices"]["list"][number];

function fmtDate(iso: string): string {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
}
function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
    reader.readAsText(file);
  });
}

/** Selector de gasto para ligar a mano: gastos del mes que coinciden en monto (±$0.01). */
export function MovementLinkPicker({ householdId, month, amount, onSelect, onCancel }: {
  householdId: number; month: string; amount: number;
  onSelect: (c: InvoiceCandidate) => void; onCancel: () => void;
}) {
  const [filter, setFilter] = useState("");
  const q = useQuery({ queryKey: ["link-candidates", householdId, month], queryFn: () => api.listMovements({ householdId, month, limit: 100 }) });
  const rows = (q.data?.rows ?? []).filter((m) => m.type === "expense" && !m.isReversed && m.reversalOfId == null && m.splitGroupId == null && Math.abs(m.amount - amount) <= 0.01);
  const f = filter.trim().toLowerCase();
  const shown = f === "" ? rows : rows.filter((m) => m.concept.toLowerCase().includes(f) || String(m.amount).includes(f));
  return (
    <div className="rounded-xl border border-[var(--gold)] p-3" role="dialog" aria-label="Ligar a un gasto">
      <p className="font-bold">Ligar a un gasto</p>
      <p className="text-sm text-[var(--dim)] mt-1">Solo se muestran gastos de {month} que coinciden en monto ({money2(amount)}). La fecha la juzga usted.</p>
      <input type="text" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Buscar por concepto o importe" aria-label="Buscar gasto" className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm" />
      {q.isPending && <p className="text-sm text-[var(--dim)] mt-2">Cargando gastos…</p>}
      {q.isError && <p className="text-sm mt-2">No se pudieron cargar los gastos. Inténtelo de nuevo.</p>}
      {q.data && shown.length === 0 && <p className="text-sm text-[var(--dim)] mt-2">Ningún gasto de ese mes coincide en monto.</p>}
      <ul className="mt-2 space-y-1">
        {shown.map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => onSelect({ id: m.id, concept: m.concept, amount: m.amount, date: m.date })} className="w-full text-left rounded-lg border border-[var(--border)] px-3 py-2 text-sm">
              <span className="flex justify-between gap-2"><span className="font-semibold">{m.concept}</span><span>{money2(m.amount)}</span></span>
              <span className="text-xs text-[var(--dim)]">{fmtDate(m.date)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onCancel} className="mt-2 px-3 py-1.5 rounded-full border border-[var(--border)] text-sm">Cancelar</button>
    </div>
  );
}

/** Revisión de los archivos subidos, uno por uno, antes de guardar. */
export function InvoiceReview({ items, onChangeItem, onPickOther, onSave, onCancel, saving, results }: {
  items: ReviewInvoice[];
  onChangeItem: (index: number, patch: Partial<ReviewInvoice>) => void;
  onPickOther: (index: number) => void;
  onSave: () => void;
  onCancel: () => void;
  saving: boolean;
  results: { index: number; status: string; message: string | null }[] | null;
}) {
  const parsedCount = items.filter((it) => it.parsed != null).length;
  return (
    <div className="space-y-3" role="dialog" aria-label="Revisar facturas">
      <p className="font-bold">Revisar facturas</p>
      <p className="text-sm text-[var(--dim)]">Revise cada factura antes de guardarla. El ligado se confirma por factura; nada se liga solo.</p>
      {items.map((it, i) => {
        const res = results?.find((x) => x.index === i);
        const proposed = it.candidates[0] ?? null;
        return (
          <div key={`${it.fileName}-${i}`} className="rounded-xl border border-[var(--border)] p-3">
            <p className="font-semibold text-sm">{it.fileName}</p>
            {it.parsed == null && <p className="text-sm mt-1">No se guarda: {it.reason}</p>}
            {it.parsed != null && (
              <>
                <dl className="mt-2 space-y-1 text-sm">
                  <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Emisor</dt><dd className="font-semibold text-right">{it.parsed.issuerName ?? it.parsed.issuerRfc}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Fecha</dt><dd>{fmtDate(it.parsed.issuedDate)}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Subtotal</dt><dd>{money2(it.parsed.subtotal)}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IVA{it.parsed.taxRate != null ? ` (${it.parsed.taxRate}%)` : ""}</dt><dd>{money2(it.parsed.vatAmount)}</dd></div>
                  {it.parsed.vatWithheld > 0 && (
                    <>
                      <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IVA retenido</dt><dd>{money2(it.parsed.vatWithheld)}</dd></div>
                      <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IVA acreditable</dt><dd>{money2(it.parsed.vatAmount - it.parsed.vatWithheld)}</dd></div>
                    </>
                  )}
                  {it.parsed.iepsAmount > 0 && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IEPS</dt><dd>{money2(it.parsed.iepsAmount)}</dd></div>}
                  <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Total</dt><dd className="font-bold">{money2(it.parsed.total)}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">RFC receptor</dt><dd>{it.parsed.receiverRfc}</dd></div>
                  {it.parsed.firstConcept && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Concepto</dt><dd className="text-right">{it.parsed.firstConcept}</dd></div>}
                </dl>
                <p className="text-xs text-[var(--dim)] mt-2">Verifique que el RFC receptor es el suyo: la app no lo guarda.</p>
                <div className="mt-2">
                  {it.selectedMovementId != null && proposed != null && it.selectedMovementId === proposed.id && (
                    <p className="text-sm">Coincide por monto y fecha: “{proposed.concept}” {money2(proposed.amount)}</p>
                  )}
                  {it.selectedMovementId != null && (proposed == null || it.selectedMovementId !== proposed.id) && (
                    <p className="text-sm">Ligada a: {it.selectedLabel ?? "gasto elegido"}</p>
                  )}
                  {it.selectedMovementId == null && <p className="text-sm text-[var(--dim)]">Sin gasto ligado</p>}
                  <div className="flex flex-wrap gap-2 mt-2">
                    <button type="button" onClick={() => onPickOther(i)} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm">Ligar a otro gasto</button>
                    {it.selectedMovementId != null && (
                      <button type="button" onClick={() => onChangeItem(i, { selectedMovementId: null, selectedLabel: null })} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm">Sin ligar</button>
                    )}
                  </div>
                </div>
              </>
            )}
            {res && (
              <p className="text-sm font-bold mt-2">
                {res.status === "saved" ? "Guardada" : res.status === "duplicate" ? "Ya registrada" : (res.message ?? "No se pudo guardar.")}
              </p>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onSave} disabled={saving || parsedCount === 0} className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold disabled:opacity-50">Guardar facturas</button>
        <button type="button" onClick={onCancel} className="px-4 py-2 rounded-full border border-[var(--border)] text-sm">Cancelar</button>
      </div>
    </div>
  );
}

type SatFileReview = { fileName: string; parsed: Extract<SatMetadataParseResult, { ok: true }> };

function fmtSatDate(iso: string): string {
  return fmtDate(iso);
}

function satBadgeClass(status: string | null): string {
  switch (status) {
    case "vigente": return "text-[var(--accent)]";
    case "cancelada_confirmada": return "text-[var(--red)]";
    case "cancelada":
    case "no_coincide": return "text-[var(--gold)]";
    default: return "text-[var(--dim)]";
  }
}

/** Sub-sección «Validación SAT» dentro de Facturas (pista #5 del paquete
 *  contable): la metadata del SAT se sube, se revisa en el teléfono y se
 *  cruza por UUID + total. Subir no cambia ninguna cifra; solo «Confirmar
 *  y aplicar» (administrador) excluye las canceladas del acreditable. Sin
 *  premium, la tarjeta de candado; sin el SQL, «Validación no disponible».
 *  Un miembro no administrador ve el resultado pero no los botones. */
export function SatValidationSection({ householdId, data, isAdmin, onChanged }: {
  householdId: number; data: Analysis; isAdmin: boolean; onChanged: () => void;
}) {
  const [fileReview, setFileReview] = useState<SatFileReview | null>(null);
  const [serverRejected, setServerRejected] = useState<{ index: number; reason: string }[] | null>(null);
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const v = data.satValidation ?? null;
  const month = data.month;

  if (!data.satValidationAvailable) {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">Validación SAT</p>
        <p className="text-sm text-[var(--dim)] mt-1">Validación no disponible: falta aplicar la migración en la base de datos (add-invoices-sat-status.sql y add-sat-validations.sql).</p>
      </div>
    );
  }

  if (!data.satValidationPremium) {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">Validación SAT — Plan Familiar</p>
        <p className="text-sm text-[var(--dim)] mt-1">La validación SAT es parte del plan Familiar ($56.84 al mes, con 30 días gratis). El cobro aún no está disponible en la app.</p>
      </div>
    );
  }

  const onFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    const file = files[0]!;
    if (file.size > 5 * 1024 * 1024) { setNotice("El archivo pesa más de 5 MB."); return; }
    try {
      const text = await readFileText(file);
      const parsed = parseSatMetadata(text);
      if (!parsed.ok) { setNotice(parsed.reason); return; }
      setFileReview({ fileName: file.name, parsed });
      setServerRejected(null);
      setNotice(null);
    } catch {
      setNotice("No se pudo leer el archivo.");
    }
    if (inputRef.current) inputRef.current.value = "";
  };

  const sendFile = async (): Promise<void> => {
    if (!fileReview) return;
    setSending(true);
    try {
      const res = await api.validateSatMetadata({ householdId, month, fileName: fileReview.fileName, rows: fileReview.parsed.rows });
      setFileReview(null);
      setServerRejected(res.rejected.length > 0 ? res.rejected : null);
      setCollapsed(false);
      setNotice(null);
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "No se pudo cruzar la metadata.");
    } finally {
      setSending(false);
    }
  };

  const confirm = async (): Promise<void> => {
    if (!v) return;
    setConfirming(true);
    try {
      await api.confirmSatValidation({ householdId, validationId: v.validationId });
      logUsageEvent(householdId, "analisis", "validar_sat");
      setNotice(null);
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "No se pudo confirmar la validación.");
    } finally {
      setConfirming(false);
    }
  };

  const counts = v?.counts;
  const analysis = v?.analysis;
  const isPending = v?.status === "pendiente";
  const deltaText = v
    ? v.excludedVat > 0
      ? `Al confirmar, ${counts?.cancelada === 1 ? "la factura cancelada sale" : "las facturas canceladas salen"} del acreditable y el IVA a pagar sube ${money2(v.excludedVat)}.`
      : (counts?.cancelada ?? 0) > 0
        ? "Al confirmar, no cambia ninguna cifra: la factura cancelada ya estaba excluida del acreditable."
        : "Al confirmar, no cambia ninguna cifra: no hay facturas canceladas."
    : "";

  return (
    <div className="rounded-xl border border-[var(--border)] p-3 space-y-3">
      <p className="font-bold">Validación SAT</p>
      {notice && <p className="text-sm" role="status">{notice}</p>}

      {v == null && fileReview == null && (
        <>
          {isAdmin ? (
            <>
              <p className="text-sm text-[var(--dim)]">Baje el archivo en el portal del SAT: Factura electrónica → Consulta, cancela y recupera tus facturas → metadata del mes. La app no entra al SAT ni guarda su e.firma.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => inputRef.current?.click()} className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold">Subir metadata del SAT (.txt / .csv)</button>
              </div>
              <input ref={inputRef} type="file" accept=".txt,.csv" aria-label="Subir metadata del SAT" className="hidden" onChange={(e) => void onFiles(e.target.files)} />
            </>
          ) : (
            <p className="text-sm text-[var(--dim)]">La validación SAT la sube el administrador del hogar.</p>
          )}
        </>
      )}

      {fileReview != null && (
        <div role="dialog" aria-label="Revisar metadata del SAT">
          <p className="font-bold">Revisar metadata</p>
          <p className="text-sm text-[var(--dim)] mt-1">
            {fileReview.fileName} · {fileReview.parsed.rows.length} {fileReview.parsed.rows.length === 1 ? "fila válida" : "filas válidas"}
            {fileReview.parsed.rejected.length > 0 ? ` · ${fileReview.parsed.rejected.length} ${fileReview.parsed.rejected.length === 1 ? "rechazada" : "rechazadas"}` : ""}
            {fileReview.parsed.periodStart && fileReview.parsed.periodEnd ? ` · Periodo: ${fmtSatDate(fileReview.parsed.periodStart)} – ${fmtSatDate(fileReview.parsed.periodEnd)}` : ""}
          </p>
          {fileReview.parsed.receiverRfcs.length > 0 && (
            <p className="text-sm mt-1">Receptor en el archivo: {fileReview.parsed.receiverRfcs.join(", ")} — confirme que es el suyo.</p>
          )}
          {fileReview.parsed.rejected.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm">
              {fileReview.parsed.rejected.map((r) => (
                <li key={`${r.line}-${r.reason}`}>Fila {r.line}: {r.reason}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2 mt-3">
            <button type="button" onClick={() => void sendFile()} disabled={sending} className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold disabled:opacity-50">Enviar para cruzar</button>
            <button type="button" onClick={() => setFileReview(null)} className="px-4 py-2 rounded-full border border-[var(--border)] text-sm">Cancelar</button>
          </div>
        </div>
      )}

      {serverRejected != null && serverRejected.length > 0 && (
        <div>
          <p className="text-sm font-bold">El servidor rechazó {serverRejected.length} {serverRejected.length === 1 ? "fila" : "filas"}:</p>
          <ul className="mt-1 space-y-1 text-sm">
            {serverRejected.map((r) => (
              <li key={`${r.index}-${r.reason}`}>Fila {r.index + 1}: {r.reason}</li>
            ))}
          </ul>
        </div>
      )}

      {v != null && fileReview == null && (
        <>
          <p className="text-sm text-[var(--dim)]">
            Metadata del SAT · {counts?.rows} {counts?.rows === 1 ? "fila" : "filas"} · {fmtSatDate(v.uploadedAt.slice(0, 10))} · {isPending ? "Pendiente de confirmar" : `Confirmada el ${fmtSatDate((v.confirmedAt ?? v.uploadedAt).slice(0, 10))}`}
          </p>
          {collapsed ? (
            <button type="button" onClick={() => setCollapsed(false)} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-bold">Ver el análisis</button>
          ) : (
            <>
              <div className="grid grid-cols-5 gap-2 text-center">
                <div className="rounded-lg border border-[var(--border)] p-2"><p className="font-bold text-lg text-[var(--accent)]">{counts?.vigente ?? 0}</p><p className="text-xs text-[var(--dim)]">Coinciden</p></div>
                <div className="rounded-lg border border-[var(--border)] p-2"><p className="font-bold text-lg text-[var(--red)]">{counts?.cancelada ?? 0}</p><p className="text-xs text-[var(--dim)]">Cancelada</p></div>
                <div className="rounded-lg border border-[var(--border)] p-2"><p className="font-bold text-lg">{counts?.sinMetadata ?? 0}</p><p className="text-xs text-[var(--dim)]">Sin metadata</p></div>
                <div className="rounded-lg border border-[var(--border)] p-2"><p className="font-bold text-lg text-[var(--gold)]">{counts?.noCoincide ?? 0}</p><p className="text-xs text-[var(--dim)]">No coincide</p></div>
                <div className="rounded-lg border border-[var(--border)] p-2"><p className="font-bold text-lg text-[var(--gold)]">{counts?.soloSat ?? 0}</p><p className="text-xs text-[var(--dim)]">Solo en SAT</p></div>
              </div>
              {analysis && (
                <>
                  <div className="rounded-xl bg-[var(--surface2)] p-3">
                    <p className="font-bold">{isPending ? "Efecto al confirmar" : "Efecto aplicado"}</p>
                    <div className="mt-2 text-sm space-y-1">
                      <div className="flex justify-between gap-2"><span>IVA acreditable</span><span>Antes {money2(analysis.efecto.creditableBefore)} · Después {money2(analysis.efecto.creditableAfter)}</span></div>
                      <div className="flex justify-between gap-2"><span>IVA a pagar</span><span>Antes {money2(analysis.efecto.taxPayableBefore)} · Después {money2(analysis.efecto.taxPayableAfter)}</span></div>
                    </div>
                    <p className="text-sm text-[var(--accent)] font-semibold mt-2">Diferencia: {analysis.efecto.delta >= 0 ? "+" : ""}{money2(analysis.efecto.delta)} a pagar</p>
                  </div>
                  {(analysis.canceladas.length > 0 || analysis.soloSat.length > 0 || analysis.noCoinciden.length > 0 || analysis.sinMetadata.length > 0) && (
                    <div className="space-y-2">
                      {analysis.canceladas.map((c) => (
                        <div key={c.invoiceId} className="rounded-xl border border-[var(--red)] p-3">
                          <p className="font-bold text-[var(--red)]">Cancelada · {c.issuerName}</p>
                          <p className="text-sm mt-1">Total {money2(c.total)} · IVA {money2(c.vat)}{c.cancelledAt ? ` · Cancelada el ${fmtSatDate(c.cancelledAt)}` : ""}</p>
                          <p className="text-sm text-[var(--dim)] mt-1">{c.alreadyExcluded ? "Ya estaba excluida del acreditable." : "Al confirmar, su IVA sale del acreditable."}</p>
                        </div>
                      ))}
                      {analysis.noCoinciden.map((n) => (
                        <div key={n.invoiceId} className="rounded-xl border border-[var(--gold)] p-3">
                          <p className="font-bold text-[var(--gold)]">No coincide · {n.issuerName}</p>
                          <p className="text-sm mt-1">En la app {money2(n.appTotal)} · En el SAT {money2(n.satTotal)} · IVA {money2(n.vat)}</p>
                          <p className="text-sm text-[var(--dim)] mt-1">El UUID es el mismo, el total no. Puede ser un error del archivo o una factura distinta.</p>
                        </div>
                      ))}
                      {analysis.sinMetadata.map((s) => (
                        <div key={s.invoiceId} className="rounded-xl border border-[var(--border)] p-3">
                          <p className="font-bold">Sin metadata · {s.issuerName}</p>
                          <p className="text-sm mt-1">Total {money2(s.total)} · IVA {money2(s.vat)}</p>
                          <p className="text-sm text-[var(--dim)] mt-1">{s.previouslyExcluded ? "Sin metadata en este archivo, pero su exclusión confirmada antes se mantiene: revísela con su contador." : "No se pudo verificar; su IVA sigue en el acreditable y queda pendiente."}</p>
                        </div>
                      ))}
                      {analysis.soloSat.map((s) => (
                        <div key={s.uuid} className="rounded-xl border border-[var(--gold)] p-3">
                          <p className="font-bold text-[var(--gold)]">Solo en SAT · {s.issuerName}</p>
                          <p className="text-sm mt-1">Total {money2(s.total)} · {s.status}{s.efecto && s.efecto !== "I" ? ` · Efecto ${s.efecto}` : ""} · No está en sus facturas</p>
                          <p className="text-sm text-[var(--dim)] mt-1">Si es suya, suba su XML para sumarla. Si no es suya, ignórela.</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {analysis.vigentes.length > 0 && (
                    <p className="text-sm text-[var(--dim)]">Coinciden: {analysis.vigentes.map((w) => `${w.issuerName} ${money2(w.total)}`).join(", ")}. Estas facturas están vigentes en el SAT y su IVA sigue en el acreditable.</p>
                  )}
                  <details className="text-sm">
                    <summary className="font-bold cursor-pointer">Qué revisar usted o su contador</summary>
                    <ul className="mt-2 space-y-1 list-disc pl-5">
                      {analysis.checklist.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </details>
                </>
              )}
              {isPending && isAdmin && (
                <>
                  <p className="text-sm">{deltaText}</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => void confirm()} disabled={confirming} className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold disabled:opacity-50">Confirmar y aplicar</button>
                    <button type="button" onClick={() => setCollapsed(true)} className="px-4 py-2 rounded-full border border-[var(--border)] text-sm">Revisar después</button>
                  </div>
                  <p className="text-xs text-[var(--dim)]">Subir la metadata no cambia ninguna cifra. Solo confirmar aplica el cambio.</p>
                </>
              )}
              {isPending && !isAdmin && (
                <p className="text-sm text-[var(--dim)]">Pendiente de confirmar por el administrador del hogar.</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export function FacturasSection({ householdId, data, isAdmin, onChanged }: {
  householdId: number; data: Analysis; isAdmin: boolean; onChanged: () => void;
}) {
  const [showList, setShowList] = useState(false);
  const [detail, setDetail] = useState<InvoiceListItem | null>(null);
  const [review, setReview] = useState<ReviewInvoice[] | null>(null);
  const [reviewResults, setReviewResults] = useState<{ index: number; status: string; message: string | null }[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [linking, setLinking] = useState<{ kind: "review"; index: number } | { kind: "saved"; invoice: InvoiceListItem } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inv = data.invoices;

  if (!data.invoicesAvailable) {
    return (
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">Facturas</p>
        <p className="text-sm text-[var(--dim)] mt-1">Facturas no disponibles: falta aplicar la migración en la base de datos (add-invoices.sql).</p>
      </div>
    );
  }

  const onFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    if (list.length > 20) { setNotice("Solo se pueden subir 20 facturas a la vez."); return; }
    const items: ReviewInvoice[] = [];
    for (const file of list) {
      if (file.size > 1024 * 1024) {
        items.push({ fileName: file.name, parsed: null, reason: "El archivo pesa más de 1 MB.", candidates: [], selectedMovementId: null, selectedLabel: null });
        continue;
      }
      try {
        const text = await readFileText(file);
        const parsed = parseCfdiXml(text);
        if (!parsed.ok) items.push({ fileName: file.name, parsed: null, reason: parsed.reason, candidates: [], selectedMovementId: null, selectedLabel: null });
        else items.push({ fileName: file.name, parsed: parsed.invoice, reason: null, candidates: [], selectedMovementId: null, selectedLabel: null });
      } catch {
        items.push({ fileName: file.name, parsed: null, reason: "No se pudo leer el archivo.", candidates: [], selectedMovementId: null, selectedLabel: null });
      }
    }
    const valid = items.map((it, i) => ({ it, i })).filter(({ it }) => it.parsed != null);
    if (valid.length > 0) {
      try {
        const sug = await api.suggestInvoiceLinks({ householdId, invoices: valid.map(({ it }) => ({ total: (it.parsed as CfdiParsed).total, issuedDate: (it.parsed as CfdiParsed).issuedDate })) });
        valid.forEach(({ it, i }, k) => {
          const cands = sug.suggestions?.[k]?.candidates ?? [];
          items[i] = { ...it, candidates: cands, selectedMovementId: cands[0]?.id ?? null, selectedLabel: cands[0] ? `${cands[0].concept} ${money2(cands[0].amount)}` : null };
        });
      } catch { /* sin sugerencias: se liga a mano */ }
    }
    setReview(items);
    setReviewResults(null);
    setNotice(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  const saveReview = async (): Promise<void> => {
    if (!review) return;
    const toSave = review.map((it, i) => ({ it, i })).filter(({ it }) => it.parsed != null);
    if (toSave.length === 0) return;
    setSaving(true);
    try {
      const res = await api.saveInvoices({
        householdId,
        invoices: toSave.map(({ it }) => ({ ...(it.parsed as CfdiParsed), movementId: it.selectedMovementId })),
      });
      setReviewResults(res.results.map((r) => ({ index: toSave[r.index]?.i ?? r.index, status: r.status, message: r.message })));
      logUsageEvent(householdId, "analisis", "subir_facturas");
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "No se pudieron guardar las facturas.");
    } finally {
      setSaving(false);
    }
  };

  const doLink = async (invoiceId: number, c: InvoiceCandidate): Promise<void> => {
    setBusy("link");
    try {
      await api.linkInvoice({ householdId, invoiceId, movementId: c.id });
      setNotice("Factura ligada.");
      setLinking(null);
      setDetail(null);
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "No se pudo ligar la factura.");
    } finally {
      setBusy(null);
    }
  };
  const doUnlink = async (invoiceId: number): Promise<void> => {
    setBusy("unlink");
    try {
      await api.unlinkInvoice({ householdId, invoiceId });
      setNotice("Factura desligada. El gasto conserva su IVA.");
      setDetail(null);
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "No se pudo desligar la factura.");
    } finally {
      setBusy(null);
    }
  };
  const doDelete = async (invoiceId: number): Promise<void> => {
    setBusy("delete");
    try {
      await api.deleteInvoice({ householdId, invoiceId });
      setNotice("Factura borrada. El gasto conserva su IVA.");
      setConfirmDelete(false);
      setDetail(null);
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "No se pudo borrar la factura.");
    } finally {
      setBusy(null);
    }
  };

  const coveragePct = inv.count > 0 ? Math.round((inv.linkedCount / inv.count) * 100) : 0;

  return (
    <div id="facturas" className="rounded-xl border border-[var(--border)] p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-bold">Facturas</p>
        {showList && <button type="button" onClick={() => setShowList(false)} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm">Volver al resumen</button>}
      </div>

      {notice && <p className="text-sm" role="status">{notice}</p>}

      {review != null && (
        <>
          <InvoiceReview
            items={review}
            onChangeItem={(i, patch) => setReview((cur) => (cur ?? []).map((it, j) => (j === i ? { ...it, ...patch } : it)))}
            onPickOther={(i) => setLinking({ kind: "review", index: i })}
            onSave={() => void saveReview()}
            onCancel={() => { setReview(null); setReviewResults(null); }}
            saving={saving}
            results={reviewResults}
          />
          {linking?.kind === "review" && review[linking.index]?.parsed != null && (
            <MovementLinkPicker
              householdId={householdId}
              month={(review[linking.index]?.parsed as CfdiParsed).issuedDate.slice(0, 7)}
              amount={(review[linking.index]?.parsed as CfdiParsed).total}
              onSelect={(c) => {
                setReview((cur) => (cur ?? []).map((it, j) => (j === linking.index ? { ...it, selectedMovementId: c.id, selectedLabel: `${c.concept} ${money2(c.amount)}` } : it)));
                setLinking(null);
              }}
              onCancel={() => setLinking(null)}
            />
          )}
        </>
      )}

      {review == null && !showList && (
        <>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div><p className="text-xs text-[var(--dim)]">Facturas recibidas</p><p className="font-bold">{inv.count}</p></div>
            <div><p className="text-xs text-[var(--dim)]">IVA trasladado</p><p className="font-bold">{money2(inv.transferredVat)}</p></div>
            <div><p className="text-xs text-[var(--dim)]">IVA retenido</p><p className="font-bold">{money2(inv.withheldVat)}</p></div>
            <div><p className="text-xs text-[var(--dim)]">IVA acreditable</p><p className="font-bold">{money2(inv.creditableVat)}</p></div>
            <div><p className="text-xs text-[var(--dim)]">Cobertura</p><p className="font-bold">{inv.linkedCount} de {inv.count} ligadas ({coveragePct}%)</p></div>
            <div><p className="text-xs text-[var(--dim)]">IEPS del mes</p><p className="font-bold">{money2(inv.ieps)}</p></div>
          </div>
          <p className="text-sm text-[var(--dim)]">IVA en facturas sin gasto: {money2(inv.unlinkedVat)} ({inv.unlinkedCount} facturas) · IVA en gastos sin factura: {money2(inv.expensesWithoutInvoiceVat)} ({inv.expensesWithoutInvoiceCount} gastos)</p>
          <p className="text-xs text-[var(--dim)]">Esto no es una declaración: solo suma el IVA de sus facturas y sus gastos. La declaración la hace usted o su contador.</p>
          <SatValidationSection householdId={householdId} data={data} isAdmin={isAdmin} onChanged={onChanged} />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => inputRef.current?.click()} className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold">Subir facturas (XML)</button>
            {inv.count > 0 && (
              <button type="button" onClick={() => setShowList(true)} className="px-4 py-2 rounded-full border border-[var(--border)] text-sm">Ver las {inv.count} facturas</button>
            )}
          </div>
          <input ref={inputRef} type="file" accept=".xml" multiple aria-label="Subir facturas (XML)" className="hidden" onChange={(e) => void onFiles(e.target.files)} />
        </>
      )}

      {review == null && showList && (
        <ul className="space-y-2">
          {inv.list.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => { setDetail(item); setConfirmDelete(false); }} className="w-full text-left rounded-lg border border-[var(--border)] px-3 py-2 text-sm">
                <span className="flex justify-between gap-2"><span className="font-semibold">{item.issuerName || item.issuerRfc}</span><span>{money2(item.total)}</span></span>
                <span className="flex justify-between gap-2 text-xs text-[var(--dim)]"><span>{fmtDate(item.issuedDate)}{item.firstConcept ? ` · ${item.firstConcept}` : ""}</span><span>IVA {money2(item.vatAmount)}{item.vatWithheld > 0 ? ` · retenido ${money2(item.vatWithheld)}` : ""}</span></span>
                <span className="text-xs text-[var(--dim)]">{item.movementId == null ? "Sin ligar" : item.linkedPrivate ? "Gasto ligado (privado)" : `Ligada a “${item.linkedConcept ?? "gasto"}”`}</span>
                {item.satStatus != null && (
                  <span className={`text-xs font-semibold ${satBadgeClass(item.satStatus)}`}>{satStatusLabel(item.satStatus)}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {review == null && detail != null && (
        <div className="rounded-xl border border-[var(--gold)] p-3" role="dialog" aria-label="Detalle de la factura">
          <p className="font-bold">{detail.issuerName || detail.issuerRfc}</p>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Fecha</dt><dd>{fmtDate(detail.issuedDate)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">RFC emisor</dt><dd>{detail.issuerRfc}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">RFC receptor</dt><dd>{detail.receiverRfc}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">UUID</dt><dd className="text-xs break-all">{detail.uuid}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Total</dt><dd className="font-bold">{money2(detail.total)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IVA trasladado</dt><dd>{money2(detail.vatAmount)}</dd></div>
            {detail.vatWithheld > 0 && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IVA retenido</dt><dd>{money2(detail.vatWithheld)}</dd></div>}
            {detail.vatWithheld > 0 && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IVA acreditable</dt><dd>{money2(detail.vatAmount - detail.vatWithheld)}</dd></div>}
            {detail.iepsAmount > 0 && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">IEPS</dt><dd>{money2(detail.iepsAmount)}</dd></div>}
            {detail.firstConcept && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Concepto</dt><dd className="text-right">{detail.firstConcept}</dd></div>}
            {detail.satStatus != null && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Estado SAT</dt><dd className={satBadgeClass(detail.satStatus)}>{satStatusLabel(detail.satStatus)}</dd></div>}
            {detail.satCancelledAt && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Cancelada el</dt><dd>{fmtDate(detail.satCancelledAt)}</dd></div>}
            {detail.satStatus === "no_coincide" && detail.satTotal != null && <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Total según el SAT</dt><dd>{money2(detail.satTotal)}</dd></div>}
            <div className="flex justify-between gap-2"><dt className="text-[var(--dim)]">Gasto ligado</dt><dd>{detail.movementId == null ? "Sin ligar" : detail.linkedPrivate ? "Gasto ligado (privado)" : `“${detail.linkedConcept ?? "gasto"}”`}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2 mt-3">
            {detail.movementId == null && (
              <button type="button" onClick={() => setLinking({ kind: "saved", invoice: detail })} className="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[var(--accent-text)] text-sm font-bold">Ligar a un gasto</button>
            )}
            {detail.movementId != null && (
              <button type="button" disabled={busy === "unlink"} onClick={() => void doUnlink(detail.id)} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm disabled:opacity-50">Desligar</button>
            )}
            {confirmDelete ? (
              <button type="button" disabled={busy === "delete"} onClick={() => void doDelete(detail.id)} className="px-3 py-1.5 rounded-full border border-[var(--red)] text-sm font-bold disabled:opacity-50">Confirmar borrado</button>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm">Borrar</button>
            )}
            <button type="button" onClick={() => { setDetail(null); setConfirmDelete(false); }} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm">Cerrar</button>
          </div>
          {linking?.kind === "saved" && (
            <div className="mt-3">
              <MovementLinkPicker
                householdId={householdId}
                month={linking.invoice.issuedDate.slice(0, 7)}
                amount={linking.invoice.total}
                onSelect={(c) => void doLink(linking.invoice.id, c)}
                onCancel={() => setLinking(null)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
