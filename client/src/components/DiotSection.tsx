// Vista «DIOT» de Análisis (pista #8 del paquete contable, 2026-12-06).
// El archivo diot-YYYY-MM.txt se genera en el teléfono: un renglón por
// proveedor y tipo de operación, 54 campos separados por |, sin
// encabezados, CRLF. Base: lo pagado, no lo facturado (PUE entra en el
// mes de la factura; PPD queda fuera y se lista). Solo se descarga lo
// resuelto: un renglón «por revisar» no entra en el archivo. La app no
// envía nada al SAT: la presentación es suya o de su contador.
// El tipo de operación, el tipo de tercero y la región fronteriza se
// eligen una vez por proveedor y se guardan para los meses siguientes
// (saveDiotProvider). El manifiesto (campo 54) es 01 por defecto y su
// interruptor vive solo en esta vista; la elección 0% / exento para las
// facturas sin tasa resuelta también vive solo aquí (§4.4).
import { useState } from "react";
import { api } from "../api";
import { money2 } from "../lib/format";
import { downloadDiotFile, type DiotFileRow } from "../lib/diot";
import { logUsageEvent } from "../lib/usageLog";

type AnalysisData = NonNullable<Awaited<ReturnType<typeof api.getFinancialAnalysis>>>;
type DiotRow = NonNullable<AnalysisData["diot"]>["rows"][number];
type DiotReason = DiotRow["reasons"][number];

const REASON_LABEL: Record<DiotReason, string> = {
  operacion_por_elegir: "Tipo de operación por elegir",
  region_por_elegir: "Región fronteriza por elegir",
  tasa_por_confirmar: "Tasa por confirmar",
  proveedor_extranjero: "Proveedor extranjero: faltan su identificación fiscal, su nombre y su país de residencia",
  iva_supera_tope: "IVA mayor que el 16% del valor del acto",
};

function fmtMonthLong(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const s = new Date(y, (m || 1) - 1, 1).toLocaleDateString("es-MX", { month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function fmtShortDate(iso: string): string {
  const [y = 2026, m = 1, day = 1] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, day).toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}

const rowKey = (r: DiotRow): string => `${r.issuerRfc}|${r.operationType}`;

export function DiotSection({ householdId, data, onChanged }: { householdId: number; data: AnalysisData; onChanged: () => void }) {
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState(false);
  const [manifest, setManifest] = useState<Record<string, "01" | "02">>({});
  const [rateChoice, setRateChoice] = useState<Record<string, "0" | "exento">>({});
  const d = data.diot;

  async function saveProvider(row: DiotRow, patch: { operationType?: string; thirdPartyType?: string; borderRegion?: string | null }) {
    const next = {
      operationType: patch.operationType ?? row.operationType,
      thirdPartyType: patch.thirdPartyType ?? row.thirdPartyType,
      borderRegion: patch.borderRegion !== undefined ? patch.borderRegion : row.borderRegion,
    };
    // Con tercero 15 la operación es 87; con tercero 04 la 87 no vale.
    if (next.thirdPartyType === "15") next.operationType = "87";
    else if (next.operationType === "87") next.operationType = "85";
    const key = rowKey(row);
    setSavingKey(key);
    setSaveError(null);
    try {
      await api.saveDiotProvider({ householdId, issuerRfc: row.issuerRfc, operationType: next.operationType, thirdPartyType: next.thirdPartyType, borderRegion: next.borderRegion });
      onChanged();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "No se pudo guardar el ajuste.");
    } finally {
      setSavingKey(null);
    }
  }

  // Candado premium (recorte del paquete contable §6.2): sin el plan
  // Familiar la DIOT no se calcula ni se muestra. Con respuesta vieja
  // (sin `diotPremium`), «DIOT no disponible.». Va antes del resto:
  // el candado manda sobre la migración de la tabla invoices.
  if (data.diotPremium == null) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[var(--border)] p-3">
          <p className="font-bold">DIOT — {fmtMonthLong(data.month)}</p>
          <p className="text-sm text-[var(--dim)] mt-1">DIOT no disponible.</p>
        </div>
      </div>
    );
  }
  if (!data.diotPremium) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border-2 border-[var(--gold)] p-3">
          <p className="font-bold">Archivo DIOT — parte del plan Familiar ($56.84 al mes, con 30 días gratis).</p>
          {data.diotUnavailableReason === "sin_columnas" && (
            <p className="text-sm text-[var(--dim)] mt-1">DIOT no disponible: falta aplicar la migración en la base de datos (add-households-tax-regime.sql).</p>
          )}
        </div>
      </div>
    );
  }

  if (!data.invoicesAvailable || d == null) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[var(--border)] p-3">
          <p className="font-bold">DIOT — {fmtMonthLong(data.month)}</p>
          {!data.invoicesAvailable ? (
            <p className="text-sm text-[var(--dim)] mt-1">Facturas no disponibles: falta aplicar la migración en la base de datos (add-invoices.sql).</p>
          ) : (
            <p className="text-sm text-[var(--dim)] mt-1">La información DIOT no está disponible en esta versión de la aplicación.</p>
          )}
        </div>
      </div>
    );
  }

  // Renglones efectivos: la elección 0% / exento en la vista resuelve
  // un renglón cuyo único motivo es la tasa por confirmar, cuando las
  // facturas sin tasa no traen IVA (entonces 0% y exento solo mueven la
  // base, sin perder IVA). Cualquier otro motivo deja el renglón fuera
  // del archivo hasta resolverse.
  const effective = d.rows.map((row) => {
    const key = rowKey(row);
    const choice = rateChoice[key];
    const choiceFixes = row.reasons.length === 1 && row.reasons[0] === "tasa_por_confirmar" && row.unresolvedCount > 0 && row.unresolvedVat === 0 && choice != null;
    const effectiveReasons = choiceFixes ? [] : row.reasons;
    return {
      ...row,
      key,
      choiceFixes,
      effectiveReasons,
      ready: effectiveReasons.length === 0,
      value0: row.value0 + (choiceFixes && choice === "0" ? row.unresolvedBase : 0),
      valueExempt: row.valueExempt + (choiceFixes && choice === "exento" ? row.unresolvedBase : 0),
    };
  });
  const t = d.totals;
  const ready = effective.filter((r) => r.ready);
  const review = effective.filter((r) => !r.ready);
  const selectorsDisabled = !d.providersAvailable || savingKey != null;

  function handleDownload() {
    setDownloadError(false);
    if (ready.length === 0) return;
    const rows: DiotFileRow[] = ready.map((r) => ({
      issuerRfc: r.issuerRfc, operationType: r.operationType, thirdPartyType: r.thirdPartyType,
      value16: r.value16, vat16: r.vat16, valueBorderN: r.valueBorderN, vatBorderN: r.vatBorderN,
      valueBorderS: r.valueBorderS, vatBorderS: r.vatBorderS,
      value0: r.value0, valueExempt: r.valueExempt, withheld: r.withheld,
      manifest: manifest[r.key] ?? "01",
    }));
    const ok = downloadDiotFile(data.month, rows);
    if (!ok) { setDownloadError(true); return; }
    logUsageEvent(householdId, "analisis", "exportar_diot");
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">DIOT — {fmtMonthLong(data.month)}</p>
        <p className="text-sm mt-1">Proveedores {t.providers} · Facturas {t.invoices}</p>
        <p className="text-sm">IVA trasladado {money2(t.transferred)} · IVA retenido {money2(t.withheld)}</p>
        <p className="text-sm">IVA acreditable {money2(t.creditable)} <span className="text-[var(--dim)]">(trasladado − retenido)</span></p>
        <p className="text-sm">Archivo: {ready.length} {ready.length === 1 ? "renglón" : "renglones"} · 54 campos</p>
        {!d.taxRateAvailable && <p className="text-sm text-[var(--dim)] mt-2">Falta aplicar add-invoices-tax-rate.sql: las tasas se derivan del IVA y del gasto ligado.</p>}
        {!d.providersAvailable && <p className="text-sm text-[var(--dim)] mt-2">Falta aplicar add-diot-providers.sql: la operación es 85 por defecto y los ajustes no se guardan.</p>}
      </div>

      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">Por proveedor</p>
        {effective.length === 0 ? (
          <p className="text-sm text-[var(--dim)] mt-1">Sin facturas en el mes.</p>
        ) : (
          <table className="w-full mt-2 text-sm">
            <thead><tr className="text-left text-[var(--dim)]"><th className="font-semibold py-1">Proveedor</th><th className="font-semibold py-1">Operación</th><th className="font-semibold py-1 text-right">Base 16%</th><th className="font-semibold py-1 text-right">IVA acreditable</th><th className="font-semibold py-1 text-right">Retenido</th><th className="font-semibold py-1">Estado</th></tr></thead>
            <tbody>
              {effective.map((r) => (
                <tr key={r.key} className="border-t border-[var(--border)] align-top">
                  <td className="py-1 pr-2">
                    <span className="font-semibold">{r.issuerName || r.issuerRfc}</span><br />
                    <span className="text-xs text-[var(--dim)]">{r.issuerRfc}</span>
                    {r.valueBorderN > 0 && <><br /><span className="text-xs text-[var(--dim)]">Base 8% norte {money2(r.valueBorderN)}</span></>}
                    {r.valueBorderS > 0 && <><br /><span className="text-xs text-[var(--dim)]">Base 8% sur {money2(r.valueBorderS)}</span></>}
                    {r.value0 > 0 && <><br /><span className="text-xs text-[var(--dim)]">Base 0% {money2(r.value0)}</span></>}
                    {r.valueExempt > 0 && <><br /><span className="text-xs text-[var(--dim)]">Exento {money2(r.valueExempt)}</span></>}
                    {r.assumedPaidCount > 0 && <><br /><span className="text-xs text-[var(--dim)]">Sin método de pago registrado: se tomó como pagada; revíselo.</span></>}
                    {r.unresolvedCount > 0 && r.unresolvedVat === 0 && (
                      <span className="block mt-1">
                        <span className="text-xs">Tasa por confirmar: {money2(r.unresolvedBase)} en {r.unresolvedCount} {r.unresolvedCount === 1 ? "factura" : "facturas"} — ¿0% o exento?</span>{" "}
                        <button type="button" aria-label={`Tasa 0% para ${r.issuerRfc}`} disabled={savingKey != null} onClick={() => setRateChoice((m) => ({ ...m, [r.key]: "0" }))} className={`px-2 py-0.5 rounded-full border text-xs font-bold ${rateChoice[r.key] === "0" ? "bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)]" : "border-[var(--border)]"}`}>0%</button>{" "}
                        <button type="button" aria-label={`Exento para ${r.issuerRfc}`} disabled={savingKey != null} onClick={() => setRateChoice((m) => ({ ...m, [r.key]: "exento" }))} className={`px-2 py-0.5 rounded-full border text-xs font-bold ${rateChoice[r.key] === "exento" ? "bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)]" : "border-[var(--border)]"}`}>Exento</button>
                      </span>
                    )}
                  </td>
                  <td className="py-1 pr-2">
                    <select aria-label={`Tipo de tercero de ${r.issuerRfc}`} value={r.thirdPartyType} disabled={selectorsDisabled} onChange={(e) => void saveProvider(r, { thirdPartyType: e.target.value })} className="text-sm bg-transparent border border-[var(--border)] rounded px-1 py-0.5 max-w-full">
                      <option value="04">04 · Nacional</option>
                      <option value="15">15 · Global</option>
                    </select>
                    <span className="block mt-1">
                      {r.thirdPartyType === "15" ? (
                        <span className="text-xs">87 · Global</span>
                      ) : (
                        <select aria-label={`Tipo de operación de ${r.issuerRfc}`} value={r.operationType} disabled={selectorsDisabled} onChange={(e) => void saveProvider(r, { operationType: e.target.value })} className="text-sm bg-transparent border border-[var(--border)] rounded px-1 py-0.5 max-w-full">
                          <option value="02">02 · Bienes</option>
                          <option value="03">03 · Servicios</option>
                          <option value="06">06 · Renta</option>
                          <option value="08">08 · Otros</option>
                          <option value="85">85 · Otros</option>
                        </select>
                      )}
                    </span>
                    {(r.valueBorderN > 0 || r.valueBorderS > 0 || r.unplaced8Count > 0) && (
                      <span className="block mt-1">
                        <select aria-label={`Región fronteriza de ${r.issuerRfc}`} value={r.borderRegion ?? ""} disabled={selectorsDisabled} onChange={(e) => void saveProvider(r, { borderRegion: e.target.value === "" ? null : e.target.value })} className="text-sm bg-transparent border border-[var(--border)] rounded px-1 py-0.5 max-w-full">
                          <option value="">Elegir región</option>
                          <option value="N">Norte</option>
                          <option value="S">Sur</option>
                        </select>
                      </span>
                    )}
                  </td>
                  <td className="py-1 text-right">{money2(r.value16)}</td>
                  <td className="py-1 text-right font-semibold">{money2(r.vat16 + r.vatBorderN + r.vatBorderS)}</td>
                  <td className="py-1 text-right">{money2(r.withheld)}</td>
                  <td className="py-1">
                    {r.ready ? <span className="font-semibold">Listo</span> : <><span className="font-semibold">Por revisar</span><br /><span className="text-xs text-[var(--dim)]">{r.effectiveReasons.map((x) => REASON_LABEL[x]).join(" · ")}</span></>}
                    <span className="block mt-1">
                      <select aria-label={`Manifiesto de ${r.issuerRfc}`} value={manifest[r.key] ?? "01"} onChange={(e) => setManifest((m) => ({ ...m, [r.key]: e.target.value as "01" | "02" }))} className="text-sm bg-transparent border border-[var(--border)] rounded px-1 py-0.5 max-w-full">
                        <option value="01">Manifiesto: Sí</option>
                        <option value="02">Manifiesto: No</option>
                      </select>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">Por revisar</p>
        {review.length === 0 ? (
          <p className="text-sm text-[var(--dim)] mt-1">Sin renglones por revisar.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {review.map((r) => (
              <li key={r.key} className="text-sm">
                <span className="flex justify-between gap-2"><span className="font-semibold">{r.issuerName || r.issuerRfc}</span><span>{r.issuerRfc}</span></span>
                <span className="text-xs text-[var(--dim)]">{r.effectiveReasons.map((x) => REASON_LABEL[x]).join(" · ")}</span>
                {r.unplaced8Count > 0 && <span className="text-xs block">Región por elegir: {money2(r.unplaced8Base)} en {r.unplaced8Count} {r.unplaced8Count === 1 ? "factura" : "facturas"} al 8%.</span>}
                {r.unresolvedCount > 0 && r.unresolvedVat !== 0 && <span className="text-xs block">La tasa no se puede confirmar aquí: la factura trae IVA y su tasa no está en el XML ni en el gasto ligado.</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">Pendientes de pago (PPD)</p>
        {d.pendingPpd.length === 0 ? (
          <p className="text-sm text-[var(--dim)] mt-1">Sin facturas pendientes de pago.</p>
        ) : (
          <>
            <ul className="mt-2 space-y-2">
              {d.pendingPpd.map((p, i) => (
                <li key={`${p.issuerRfc}-${p.issuedDate}-${i}`} className="text-sm">
                  <span className="flex justify-between gap-2"><span className="font-semibold">{p.issuerName || p.issuerRfc}</span><span>{money2(p.total)}</span></span>
                  <span className="text-xs text-[var(--dim)]">{p.issuerRfc} · {fmtShortDate(p.issuedDate)}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-[var(--dim)] mt-2">Van en el mes en que se paguen, con su complemento de pago.</p>
          </>
        )}
      </div>

      <div className="rounded-xl border border-[var(--border)] p-3">
        <button
          type="button"
          onClick={handleDownload}
          disabled={ready.length === 0}
          className={`px-3 py-1.5 rounded-full border text-sm font-bold ${ready.length === 0 ? "border-[var(--border)] opacity-50" : "bg-[var(--accent)] text-[var(--accent-text)] border-[var(--accent)]"}`}
        >
          {t.invoices === 0
            ? "Sin facturas en el mes"
            : ready.length === 0
              ? "Descargar archivo DIOT (.txt) — sin renglones listos"
              : `Descargar archivo DIOT (.txt) — ${ready.length} ${ready.length === 1 ? "renglón" : "renglones"}${review.length > 0 ? ` · ${review.length} por revisar` : ""}`}
        </button>
        {downloadError && <p className="text-sm text-[var(--red)] mt-2">No se pudo generar el archivo. Revise los renglones por revisar.</p>}
        {saveError && <p className="text-sm text-[var(--red)] mt-2">{saveError}</p>}
        <p className="text-xs text-[var(--dim)] mt-2">Este archivo es para subirlo en el portal del SAT. La app no envía nada al SAT: la presentación es suya o de su contador. Esto no es una declaración: solo agrupa las facturas del mes por proveedor.</p>
        <p className="text-xs text-[var(--dim)] mt-2">Se toma el mes de la factura como mes de pago. Las facturas en parcialidades (PPD) van en el mes en que se paguen.</p>
        <p className="text-xs text-[var(--dim)] mt-2">El IEPS no entra en la DIOT: no es IVA y el archivo no tiene campo para él.</p>
      </div>

      <div className="rounded-xl border border-[var(--border)] p-3">
        <p className="font-bold">¿Está obligado a presentar la DIOT?</p>
        <p className="text-sm text-[var(--dim)] mt-1">Quedan relevados de presentar la DIOT las personas físicas y morales en RESICO, y las personas físicas con actividades empresariales, profesionales o arrendamiento cuyos ingresos totales del ejercicio inmediato anterior no excedieron de $4,000,000.00 (o que inician actividades y estiman no excederlos). La app no verifica si usted está obligado o relevado: no guarda su régimen ni sus ingresos del ejercicio anterior. Si está relevado, no necesita el archivo.</p>
        <p className="text-sm text-[var(--dim)] mt-2">Si parte de su IVA no es acreditable, ajústelo con su contador antes de subir el archivo: en esta versión todo el IVA va como acreditable.</p>
      </div>
    </div>
  );
}
