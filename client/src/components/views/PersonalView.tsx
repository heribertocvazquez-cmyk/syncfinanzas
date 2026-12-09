// PersonalView: vista del módulo «Personal» — antes era JSX en
// línea en App.tsx (rama effTab==="personal"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { Suspense } from "react";
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { HomeTandasCard } from "../HomeTandasCard";
import { OcrDetail } from "../OcrDetail";
import { fxLabel } from "../../lib/currency";
import { money, money2, todayISO } from "../../lib/format";
import { DEFAULT_MOVEMENTS_FILTER } from "../../lib/movementsFilter";
import { fmtMonthShort, requiredAccountNotice } from "../../lib/movementsList";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function PersonalView({ ctx }: { ctx: any }) {
  const {
  BarsFallback,
  CategoryChart,
  DONUT_PALETTE_INICIO,
  DonutFallback,
  Help,
  MonthlyChart,
  accOptionLabel,
  activeGoalPlans,
  allTandas,
  appliedRulePers,
  applyRuleTo,
  catDetail,
  createCat,
  data,
  fmtMonth,
  getAccName,
  getCatName,
  goTab,
  hhCur,
  isModuleOff,
  micIcon,
  monthSetAside,
  monthShortfall,
  newCatName,
  ocrBusyPers,
  ocrDetailPers,
  ocrErrDetailPers,
  ocrErrorPers,
  ocrLabelPers,
  ocrNewCatName,
  ocrNoticePers,
  ocrProgressPers,
  openTandaDetail,
  persAccount,
  persAccountError,
  persAmt,
  persCat,
  persConcept,
  persMore,
  persReceipt,
  persReview,
  persStep,
  pickAndReadReceipt,
  pickReceipt,
  runOcr,
  s,
  salaryInput,
  savePersExp,
  saveSalary,
  scrollFormTop,
  setAppliedRulePers,
  setCatDetail,
  setConfirmReverseId,
  setIncExpDetail,
  setMvFilters,
  setNewCatName,
  setOcrDetailPers,
  setOcrErrDetailPers,
  setOcrErrorPers,
  setOcrLabelPers,
  setOcrNewCatName,
  setOcrNoticePers,
  setPersAccount,
  setPersAccountError,
  setPersAmt,
  setPersCat,
  setPersConcept,
  setPersMore,
  setPersReceipt,
  setPersStep,
  setReceiptView,
  setSalaryInput,
  startVoice,
  voiceBusyPers,
  voiceErrorPers,
  voiceNoticePers,
  } = ctx;
  return (
          <section className="space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Personal</h2>
              <p className="text-[13px] text-[var(--dim)]">Su sueldo y sus gastos del día.</p>
            </div>
            {/* Héroe plano: cifra grande sin cáscara ni franja de acento. */}
            <div>
              <p className="text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Restante de su sueldo · {fmtMonth(s.currentMonth).toUpperCase()}</p>
              <p className="font-display text-4xl font-extrabold leading-tight mt-1 whitespace-nowrap">{money2(data.personal.remaining)}</p>
              <p className="text-sm text-[var(--dim)] mt-1">Sueldo {money2(data.personal.salary)} − gastado {money2(data.personal.monthSpent)}.</p>
              {activeGoalPlans.length>0 && !isModuleOff("metas") && <p className="text-sm mt-2">Te queda del mes: <b className="whitespace-nowrap">{money(Math.round((data.personal.remaining - monthSetAside)*100)/100)}</b>{monthShortfall>0 && <> · Te falta ahorrar este mes: <b className="whitespace-nowrap">{money(monthShortfall)}</b></>}</p>}
              <div className="grid grid-cols-3 mt-3 text-center divide-x divide-[var(--border)]">
                <div className="py-2"><p className="text-[11px] font-semibold tracking-wide uppercase text-[var(--dim)]">Sueldo mensual</p><p className="font-display font-bold whitespace-nowrap text-[var(--green)]">{money(data.personal.salary)}</p></div>
                <div className="py-2"><p className="text-[11px] font-semibold tracking-wide uppercase text-[var(--dim)]">Total gastado</p><p className="font-display font-bold whitespace-nowrap text-[var(--red)]">{money(data.personal.monthSpent)}</p></div>
                <div className="py-2"><p className="text-[11px] font-semibold tracking-wide uppercase text-[var(--dim)]">Gastos de hoy</p><p className="font-display font-bold whitespace-nowrap">{money(data.personal.todaySpent)}</p></div>
              </div>
            </div>
            <div className="grid md:grid-cols-2 gap-4 md:gap-6 items-start">
              <div className="space-y-3">
                <form className="space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault();saveSalary.mutate();}}>
                  <h2 className="font-display font-bold text-lg">Su sueldo mensual</h2>
                  <div><Label htmlFor="salary">Sueldo mensual ($)</Label><input id="salary" aria-label="Sueldo mensual personal" type="number" min="0" className={inputCls} placeholder={String(data.personal.salary||"")} value={salaryInput} onChange={e=>setSalaryInput(e.target.value)} /></div>
                  <button className={btnPrimary+" w-full"} disabled={saveSalary.isPending || !salaryInput}>Guardar sueldo</button>
                  {data.personal.salary===0 && <Help>Registre su sueldo para ver su saldo restante.</Help>}
                </form>
                {/* Paso 3: el gasto del día es un movimiento; con Movimientos
                    apagado no se muestra el formulario (el sueldo sigue). */}
                {!isModuleOff("movimientos") && (<form id="pers-exp-form" className="space-y-2 scroll-mt-28" onSubmit={(e:FormEvent)=>{e.preventDefault(); if(persStep<3){ if(persStep===1 && !persAmt) return; setPersStep(persStep+1); scrollFormTop("pers-exp-form"); } else { const notice=requiredAccountNotice("expense",persAccount); if(notice){ setPersAccountError(notice); return; } savePersExp.mutate(); }}}>
                  <h2 className="font-display font-bold text-lg">Gasto del día</h2>
                  <p className="text-xs text-[var(--dim)]">Paso {persStep} de 3</p>
                  <div className="h-1.5 bg-[var(--surface2)] rounded-full overflow-hidden" aria-hidden="true"><div className="h-full bg-[var(--gold)] rounded-full" style={{width:`${persStep*33.33}%`}} /></div>
                  {ocrNoticePers && <p className="text-xs text-[var(--green)]">{ocrNoticePers}</p>}
                  {persStep===1 && <>
                  <div className="border border-dashed border-[var(--gold)] rounded-2xl p-3 bg-[var(--surface2)]">
                    <p className="text-sm font-bold">¿Tiene el comprobante?</p>
                    <p className="text-xs text-[var(--dim)]">Suba la foto y la app lee el importe, el concepto y la categoría. Puede revisar y corregir todo antes de guardar.</p>
                    <label className={btnPrimary+" w-full mt-2 text-center cursor-pointer"} aria-label="Subir foto del comprobante al empezar">Subir foto del comprobante<input type="file" accept="image/*" className="hidden" aria-label="Archivo del comprobante" onChange={e=>{ const f=e.target.files?.[0]; void pickAndReadReceipt(f,"pers"); e.target.value=""; }} /></label>
                    {persReceipt && <div className="flex items-center gap-2 mt-2"><img src={persReceipt.preview} alt="Vista previa de la foto del comprobante" className="w-11 h-11 object-cover rounded-xl border border-[var(--border)]" /><button type="button" aria-label="Quitar foto del comprobante" className="text-xs underline text-[var(--red)]" onClick={()=>{setPersReceipt(null);setOcrDetailPers(null);setOcrLabelPers("");setOcrNoticePers("");setOcrErrorPers("");setOcrErrDetailPers("");}}>Quitar foto</button></div>}
                    {persReceipt && <div className="mt-2">
                      <button type="button" aria-label="Leer el comprobante de nuevo y llenar el gasto del día" className={btnGhost+" w-full"} disabled={ocrBusyPers} onClick={()=>void runOcr("pers")}>{ocrBusyPers?"Leyendo el comprobante…":"Leer el comprobante de nuevo"}</button>
                      {ocrProgressPers && <p className="text-xs text-[var(--dim)] mt-1">{ocrProgressPers}</p>}
                      {ocrErrorPers && <p className="text-xs text-[var(--red)] mt-1">{ocrErrorPers}</p>}
                      {ocrErrDetailPers && <p className="text-xs text-[var(--dim)] mt-1">Detalle: {ocrErrDetailPers}</p>}
                      <p className="text-xs text-[var(--dim)] mt-1">La lectura se hace en su dispositivo, sin costo.</p>
                    </div>}
                  </div>
                  <div><Label htmlFor="pers-amt">Importe ($)</Label><input id="pers-amt" aria-label="Importe del gasto del día" type="number" min="0.01" step="0.01" required className={inputCls+" text-xl font-bold py-2"} value={persAmt} onChange={e=>setPersAmt(e.target.value)} /></div>
                  <button type="button" className={btnPrimary+" w-full"} disabled={!persAmt} onClick={()=>{setPersStep(2); scrollFormTop("pers-exp-form");}}>Siguiente</button>
                  </>}
                  {persStep===2 && <>
                  <div><Label htmlFor="pers-cat">Tipo de gasto</Label><select id="pers-cat" aria-label="Tipo de gasto del día" className={inputCls} value={persCat} onChange={e=>{setPersCat(e.target.value);setAppliedRulePers(null);}}><option value="">Sin categoría</option>{data.categories.filter((c: any)=>c.kind==="expense"&&c.isActive===1).map((c: any)=><option key={c.id} value={c.id}>{c.name}</option>)}{!isModuleOff("categorias") && <option value="__new__">+ Nueva categoría…</option>}</select></div>
                  {persCat==="__new__" && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]">
                    <p className="text-sm">Escriba el nombre de la categoría nueva.</p>
                    <div className="flex gap-2 mt-2"><input aria-label="Nombre de la categoría nueva" placeholder="Ej. Barbería" maxLength={40} className={inputCls} value={newCatName} onChange={e=>setNewCatName(e.target.value)} /><button type="button" aria-label="Crear la categoría y usarla" className={btnPrimary} disabled={!newCatName.trim() || createCat.isPending} onClick={()=>createCat.mutate({target:"pers",name:newCatName.trim(),kind:"expense"})}>{createCat.isPending?"Creando…":"Crear y usar"}</button></div>
                    <button type="button" className="text-xs underline mt-2" onClick={()=>{setPersCat("");setNewCatName("");}}>Cancelar</button>
                    {createCat.error && <p className="text-xs text-[var(--red)] mt-1">{String(createCat.error)}</p>}
                  </div>}
                  {ocrLabelPers && persCat==="" && !isModuleOff("categorias") && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]">
                    <p className="text-sm">La categoría sugerida «{ocrLabelPers}» no está en su hogar. Puede crearla ya ajustada a este ticket.</p>
                    <div className="flex gap-2 mt-2"><input aria-label="Nombre de la categoría nueva" className={inputCls} value={ocrNewCatName} onChange={e=>setOcrNewCatName(e.target.value)} /><button type="button" aria-label="Crear la categoría sugerida y usarla" className={btnPrimary} disabled={!ocrNewCatName.trim() || createCat.isPending} onClick={()=>createCat.mutate({target:"pers",name:ocrNewCatName.trim(),kind:"expense"})}>{createCat.isPending?"Creando…":"Crear y usar"}</button></div>
                    <button type="button" className="text-xs underline mt-2" onClick={()=>setOcrLabelPers("")}>Omitir, elegiré otra</button>
                    {createCat.error && <p className="text-xs text-[var(--red)] mt-1">{String(createCat.error)}</p>}
                  </div>}
                  <div className="flex gap-2"><button type="button" className={btnGhost+" flex-1"} onClick={()=>{setPersStep(1); scrollFormTop("pers-exp-form");}}>Atrás</button><button type="button" className={btnPrimary+" flex-1"} disabled={persCat==="__new__"} onClick={()=>{setPersStep(3); scrollFormTop("pers-exp-form");}}>Siguiente</button></div>
                  </>}
                  {persStep===3 && <>
                  <div><Label htmlFor="pers-concept">Concepto del gasto</Label><div className="flex gap-2"><input id="pers-concept" aria-label="Concepto del gasto del día" className={inputCls+" flex-1"} value={persConcept} onChange={e=>{setPersConcept(e.target.value);applyRuleTo(e.target.value,"pers");}} placeholder="Ej. Alimentos, transporte, café…" /><button type="button" aria-label={voiceBusyPers?"Escuchando…":"Dictar el gasto por voz"} title="Dictar por voz" className="shrink-0 w-11 rounded-xl border border-[var(--border)] bg-[var(--surface2)] flex items-center justify-center" disabled={voiceBusyPers} onClick={()=>startVoice("pers")}>{micIcon}</button></div>
                  {voiceBusyPers && <p className="text-xs text-[var(--dim)] mt-1">Escuchando… Diga, por ejemplo, «gasté 320 en el súper».</p>}
                  {voiceErrorPers && <p className="text-xs text-[var(--red)] mt-1">{voiceErrorPers}</p>}
                  {voiceNoticePers && <p className="text-xs text-[var(--green)] mt-1">{voiceNoticePers}</p>}
                  {appliedRulePers && <p className="text-xs text-[var(--dim)] mt-1">Regla aplicada: «{appliedRulePers.keyword}» → {appliedRulePers.categoryName}. Puede cambiarla en el paso 2.</p>}</div>
                  <div><Label htmlFor="pers-account">¿De dónde se descuenta?</Label><select id="pers-account" aria-label="Cuenta del gasto del día" className={inputCls} value={persAccount} onChange={e=>{setPersAccount(e.target.value); setPersAccountError("");}}><option value="">Seleccione la cuenta</option>{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>
                  {persAccountError && <p className="text-sm text-[var(--red)]">{persAccountError}</p>}
                  <div>
                    <button type="button" aria-expanded={persMore} aria-label={persMore?"Ocultar más opciones del gasto del día":"Mostrar más opciones del gasto del día"} onClick={()=>setPersMore((o: any)=>!o)} className="w-full text-left text-sm font-bold text-[var(--dim)] border border-[var(--border)] rounded-xl px-3 py-2.5">{persMore?"▾ Ocultar más opciones":"▸ Más opciones: comprobante"}</button>
                    {persMore && (<div className="space-y-2 mt-3">
                  <div><Label htmlFor="pers-receipt">Foto del comprobante (opcional)</Label><input id="pers-receipt" aria-label="Adjuntar foto del comprobante del gasto del día" type="file" accept="image/*" className="w-full text-sm" onChange={e=>{ void pickReceipt(e.target.files?.[0], setPersReceipt); }} />{persReceipt && <img src={persReceipt.preview} alt="Vista previa del comprobante del gasto del día" className="w-11 h-11 object-cover rounded-xl border border-[var(--border)] mt-2" />}<p className="text-xs text-[var(--dim)] mt-1">Se guarda como comprobante.</p>
                  {persReceipt && <div className="mt-2">
                    <button type="button" aria-label="Leer el comprobante y llenar el gasto del día" className={btnPrimary+" w-full"} disabled={ocrBusyPers} onClick={()=>void runOcr("pers")}>{ocrBusyPers?"Leyendo el comprobante…":"Leer el comprobante"}</button>
                    {ocrProgressPers && <p className="text-xs text-[var(--dim)] mt-1">{ocrProgressPers}</p>}
                    {ocrErrorPers && <p className="text-xs text-[var(--red)] mt-1">{ocrErrorPers}</p>}
                    {ocrErrDetailPers && <p className="text-xs text-[var(--dim)] mt-1">Detalle: {ocrErrDetailPers}</p>}
                    {ocrNoticePers && <p className="text-xs text-[var(--green)] mt-1">{ocrNoticePers}</p>}
                    {ocrDetailPers && <OcrDetail detail={ocrDetailPers} />}
                    <p className="text-xs text-[var(--dim)] mt-1">La lectura se hace en su dispositivo, sin costo.</p>
                  </div>}</div>
                    </div>)}
                  </div>
                  {persReview.length>0 && <div className="border border-[var(--gold)] rounded-2xl p-3 bg-[var(--surface2)]">
                    <p className="text-sm font-bold">Revisión de Mike</p>
                    {persReview.map((w: any,i: any)=><p key={i} className="text-sm mt-1">{w}</p>)}
                    <p className="text-xs text-[var(--dim)] mt-1">Es solo un aviso: puede guardar de todos modos.</p>
                  </div>}
                  <div className="flex gap-2"><button type="button" className={btnGhost+" flex-1"} onClick={()=>{setPersStep(2); scrollFormTop("pers-exp-form");}}>Atrás</button><button className={btnPrimary+" flex-1"} disabled={savePersExp.isPending || !persAmt}>Finalizar</button></div>
                  <p className="text-xs text-[var(--dim)]">Se guarda hoy, en privado.</p>
                  </>}
                </form>)}
              </div>
              <div className="space-y-3">
                <div>
                  <h2 className="font-display font-bold text-lg">Gasto por categoría · <span className="whitespace-nowrap"><svg className="inline-block align-[-2px] text-[var(--dim)]" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> {fmtMonthShort(s.currentMonth)}</span></h2>
                                    <Suspense fallback={DonutFallback}><CategoryChart data={data.personal.byCategory} detailOpen={catDetail!==null} palette={DONUT_PALETTE_INICIO} large reserveLine minIconPct={5} onSelect={(d: any)=>setCatDetail({categoryId:d.categoryId,name:d.name,total:d.total,month:s.currentMonth,pct:d.pct})} /></Suspense>
                  <p className="text-sm mt-3 border-t border-[var(--border)] pt-2">Gastado en el mes: <b className="whitespace-nowrap">{money2(data.personal.monthSpent)}</b> · Restante: <b className="whitespace-nowrap">{money2(data.personal.remaining)}</b></p>
                </div>
                <div>
                  <h2 className="font-display font-bold text-lg">Ingresos vs gastos · 3 meses atrás</h2>
                  <Suspense fallback={BarsFallback}><MonthlyChart series={s.monthlySeries} currentMonth={s.currentMonth} todayMonth={todayISO().slice(0,7)} inicio onSelect={(kind: any,month: any,label: any)=>setIncExpDetail({kind,month,label})} /></Suspense>
                </div>
                {/* Paso 3: con Tandas apagado no se muestra la tarjeta. */}
                {!isModuleOff("tandas") && <HomeTandasCard tandas={allTandas} onOpenDetail={openTandaDetail} onGoTandas={()=>goTab("tandas")} />}
                {data.personal.todayMovements.length===0 ? (
                <div>
                  <h2 className="font-display font-bold text-lg">Gastos del día ({data.personal.todayCount})</h2>
                  <p className="text-sm text-[var(--dim)] mt-2">Hoy no se han registrado gastos.</p>
                  <p className="text-sm mt-2">Total de hoy: <b className="whitespace-nowrap">{money2(data.personal.todaySpent)}</b></p>
                </div>
                ) : (
                <CollapsibleCard
                  flat
                  title={<h2 className="font-display font-bold text-lg">Gastos del día ({data.personal.todayCount})</h2>}
                  below={<>                  <p className="text-sm mt-2">Total de hoy: <b className="whitespace-nowrap">{money2(data.personal.todaySpent)}</b></p></>}
                >
                  {data.personal.todayMovements.map((m: any)=>{ const full=data.movements.find((x: any)=>x.id===m.id); return (
                    <div key={m.id} className="flex justify-between gap-2 py-2 border-b border-[var(--border)] last:border-0 text-sm"><span className="min-w-0">{m.concept}<span className="block text-xs text-[var(--dim)]">{getCatName(m.categoryId)}{full?` · ${getAccName(full.accountId)}`:""}</span>{full?.receiptUrl && <button aria-label={`Ver foto del comprobante de ${m.concept}`} className="text-xs underline font-bold block" onClick={()=>setReceiptView(full.receiptUrl)}>Ver comprobante</button>}{!isModuleOff("movimientos") && <button aria-label={`Reversar el gasto ${m.concept}`} className="text-xs underline font-bold block" onClick={()=>{setConfirmReverseId(m.id);setMvFilters(DEFAULT_MOVEMENTS_FILTER);goTab("movimientos");}}>Reversar</button>}</span><span className="flex items-center gap-2">{full?.receiptUrl && <img loading="lazy" decoding="async" src={full.receiptUrl} alt={`Foto del comprobante de ${m.concept}`} className="w-8 h-8 object-cover rounded-lg border border-[var(--border)]" />}<b className="whitespace-nowrap shrink-0">−{fxLabel(full?.originalAmount, full?.originalCurrency, m.amount, hhCur) ?? money2(m.amount)}</b></span></div>
                  ); })}
                </CollapsibleCard>
                )}
              </div>
            </div>
          </section>
        );
}
