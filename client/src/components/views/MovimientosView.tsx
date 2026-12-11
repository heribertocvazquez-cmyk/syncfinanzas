// MovimientosView: vista del módulo «Movimientos» — antes era JSX en
// línea en App.tsx (rama effTab==="movimientos"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { CollapsibleCard } from "../CollapsibleCard";
import { MovementsFilter } from "../MovementsFilter";
import { fmtDate, money, money2 } from "../../lib/format";
import { btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function MovimientosView({ ctx }: { ctx: any }) {
  const {
  catGroups,
  data,
  expandedMvCats,
  exportCsv,
  exportingCsv,
  filteredMovs,
  getCatName,
  handleImportFile,
  importError,
  importFileName,
  importMv,
  importOpen,
  importRows,
  monthsWithMovs,
  mvFilters,
  mvQuery,
  mvTotals,
  renderMvForm,
  renderMvPartRow,
  renderMvRow,
  revMv,
  setExpandedMvCats,
  setImportError,
  setImportFileName,
  setImportOpen,
  setImportRows,
  setMvFilters,
  } = ctx;
  return (
          <section className="space-y-6 pb-16">{/* pb-16: espacio inferior propio solo en Movimientos (decisión de Heriberto 2026-12-11): el relleno del main (80 px) deja solo ~13 px de aire sobre la barra de accesos rápidos (67 px) y el final de la lista quedaba pegado a ella. Con pb-16 el aire total es ~77 px. No tocar el relleno del main: los demás módulos conservan sus 13 px. */}
            <div>
              <h2 className="font-display font-bold text-[21px]">Movimientos</h2>
              <p className="text-[13px] text-[var(--dim)]">Registro con filtros y comprobantes.</p>
            </div>
            <div className="grid md:grid-cols-[340px_1fr] gap-4 md:gap-6 items-start">
            {renderMvForm(true)}
            <CollapsibleCard
              flat
              toggleLabel="movimientos"
              title={<h2 className="font-display font-bold text-lg">Movimientos</h2>}
              above={<p className="text-xs text-[var(--dim)] mt-1">{mvQuery.isPending ? "Cargando movimientos…" : `${mvTotals.total} movimientos · Entradas ${money(mvTotals.incomeTotal)} · Salidas ${money(mvTotals.expenseTotal)}`}</p>}
            >
              {/* El embudo vive dentro del contenido plegable: su panel es
                  absoluto y su ancho es min(320px, 100%) de su contenedor
                  relativo. La tarjeta nace cerrada con +/− (decisión de
                  Heriberto 2026-11-27, como Metas y Fondos); cerrada solo
                  se ven el título y el resumen. */}
              <MovementsFilter
                value={mvFilters}
                onChange={setMvFilters}
                accounts={data.accounts}
                subcategories={Array.from(new Set(data.categories.flatMap((c: any)=>c.subcategories))).sort() as string[]}
                monthsWithMovements={monthsWithMovs}
              />
              <div className="flex gap-2 flex-wrap mt-2">
                <button type="button" aria-label="Exportar los movimientos visibles a CSV" className={btnGhost} disabled={exportingCsv} onClick={exportCsv}>{exportingCsv?"Exportando…":"Exportar CSV"}</button>
                <button type="button" aria-label="Importar movimientos desde un archivo CSV" aria-expanded={importOpen} className={btnGhost} onClick={()=>{setImportOpen((o: any)=>!o); setImportError("");}}>{importOpen?"Cerrar importación":"Importar CSV"}</button>
              </div>
              {importOpen && (
                <div className="mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)] space-y-2">
                  <p className="font-display font-bold text-sm">Importar movimientos</p>
                  <p className="text-xs text-[var(--dim)]">Archivo CSV con columnas Fecha, Concepto e Importe (opcional: Tipo, Categoría, Cuenta). Se separan por coma o punto y coma.</p>
                  <input aria-label="Elegir archivo CSV para importar" type="file" accept=".csv,text/csv" className="w-full text-sm" onChange={e=>{ void handleImportFile(e.target.files?.[0]); e.target.value=""; }} />
                  {importFileName && <p className="text-xs text-[var(--dim)]">Archivo: {importFileName}</p>}
                  {importError && <p className="text-sm text-[var(--red)]">{importError}</p>}
                  {importRows && (
                    <>
                      <p className="text-sm"><b>{importRows.filter((r: any)=>r.include).length}</b> por importar · <b>{importRows.filter((r: any)=>r.duplicate).length}</b> posible(s) duplicado(s) no se importan.</p>
                      <div className="max-h-64 overflow-auto border border-[var(--border)] rounded-xl bg-[var(--surface)]">
                        <table className="w-full text-xs">
                          <thead><tr className="text-left border-b border-[var(--border)]"><th className="p-2">Fecha</th><th className="p-2">Concepto</th><th className="p-2">Importe</th><th className="p-2">Categoría</th><th className="p-2">Importar</th></tr></thead>
                          <tbody>
                            {importRows.map((r: any,i: any)=>(
                              <tr key={i} className={`border-b border-[var(--border)] last:border-0 ${r.duplicate?"opacity-60":""}`}>
                                <td className="p-2 whitespace-nowrap">{fmtDate(r.date)}</td>
                                <td className="p-2">{r.concept}{r.duplicate && <span className="block text-[var(--red)] font-bold">Posible duplicado</span>}</td>
                                <td className="p-2 whitespace-nowrap">{money2(r.amount)}</td>
                                <td className="p-2"><select aria-label={`Categoría de ${r.concept}`} className={inputCls+" text-xs py-1"} value={r.categoryId??""} onChange={e=>{ const v=e.target.value; setImportRows((rows: any)=>rows!.map((x: any,j: any)=>j===i?{...x,categoryId:v?Number(v):null,categoryName:v?getCatName(Number(v)):"Sin categoría"}:x)); }}><option value="">Sin categoría</option>{data.categories.filter((c: any)=>c.kind===(r.type==="income"?"income":"expense")&&c.isActive===1).map((c: any)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
                                <td className="p-2"><input type="checkbox" aria-label={`Importar ${r.concept}`} checked={r.include} onChange={e=>setImportRows((rows: any)=>rows!.map((x: any,j: any)=>j===i?{...x,include:e.target.checked}:x))} /></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="flex gap-2">
                        <button type="button" className={btnPrimary+" flex-1"} disabled={importMv.isPending || importRows.filter((r: any)=>r.include).length===0} onClick={()=>importMv.mutate(importRows)}>{importMv.isPending?"Importando…":`Importar ${importRows.filter((r: any)=>r.include).length} movimiento(s)`}</button>
                        <button type="button" className={btnGhost} onClick={()=>{setImportRows(null);setImportFileName("");}}>Cancelar</button>
                      </div>
                      {importMv.error && <p className="text-sm text-[var(--red)]">{String(importMv.error)}</p>}
                    </>
                  )}
                </div>
              )}
              {revMv.error && <p className="text-sm text-[var(--red)] mt-2">{String(revMv.error)}</p>}
              {revMv.isSuccess && <p className="text-sm text-[var(--green)] mt-2">Movimiento reversado.</p>}
              <div className="divide-y divide-[var(--border)] mt-2">
                <div className="divide-y divide-[var(--border)] mt-2">
                  {catGroups.map((cg: any)=>{
                    const cgOpen = expandedMvCats.has(cg.key);
                    return (
                    <div key={cg.key} className="py-2">
                      <button type="button" aria-expanded={cgOpen} aria-label={`${cgOpen?"Ocultar":"Ver"} los movimientos de ${cg.name}`} onClick={()=>setExpandedMvCats((prev: any)=>{ const next=new Set(prev); if(next.has(cg.key)) next.delete(cg.key); else next.add(cg.key); return next; })} className="w-full flex items-start justify-between gap-2 text-left">
                        <span className="min-w-0">
                          <span className="font-semibold text-sm block">{cgOpen?"▾":"▸"} {cg.name}</span>
                          <span className="text-xs text-[var(--dim)] block">{cg.kind==="income"?"Ingreso":"Gasto"} · {cg.count} {cg.count===1?"movimiento":"movimientos"}</span>
                        </span>
                        <span className="text-right shrink-0">
                          <span className="font-display font-bold block whitespace-nowrap">{cg.total<0?"−":cg.total>0?"+":""}{money2(Math.abs(cg.total))}</span>
                          <span className="text-xs text-[var(--dim)]">{cg.pct}%</span>
                        </span>
                      </button>
                      {cgOpen && (
                      <div className="mt-1 divide-y divide-[var(--border)]">
                        {cg.subs.map((sub: any)=>(
                        <div key={sub.key} className="divide-y divide-[var(--border)]">
                          <div className="flex justify-between gap-2 py-1 text-[13px]"><span className="font-semibold">{sub.name}</span><b className="whitespace-nowrap">{money2(Math.abs(sub.total))}</b></div>
                          {sub.rows.map((row: any)=>row.kind==="m"?renderMvRow(row.m):renderMvPartRow(row.g,row.p,row.first))}
                        </div>
                        ))}
                        {cg.direct.map((row: any)=>row.kind==="m"?renderMvRow(row.m):renderMvPartRow(row.g,row.p,row.first))}
                      </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              </div>
              {mvQuery.hasNextPage && <div className="mt-3 text-center"><button type="button" className={btnGhost} disabled={mvQuery.isFetchingNextPage} onClick={()=>mvQuery.fetchNextPage()}>{mvQuery.isFetchingNextPage?"Cargando más…":"Cargar más"}</button></div>}
              {mvQuery.isPending && <p className="text-sm text-[var(--dim)] mt-2">Cargando movimientos…</p>}
              {!mvQuery.isPending && filteredMovs.length===0 && <p className="text-sm text-[var(--dim)] mt-2">Sin movimientos con ese filtro. Cambie el filtro o registre el primero.</p>}
            </CollapsibleCard>
            </div>
          </section>
        );
}
