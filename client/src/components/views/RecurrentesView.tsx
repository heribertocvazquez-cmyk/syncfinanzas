// RecurrentesView: vista del módulo «Gastos recurrentes» — antes era JSX en
// línea en App.tsx (rama effTab==="recurrentes"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { fmtDate, money, todayISO } from "../../lib/format";
import { Label, btnDanger, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function RecurrentesView({ ctx }: { ctx: any }) {
  const {
  accOptionLabel,
  confirmRecOcc,
  data,
  delRecRule,
  openRecForm,
  recAccount,
  recAmount,
  recCat,
  recConcept,
  recDay,
  recDelId,
  recEditId,
  recEnd,
  recFormOpen,
  recFreq,
  recFreqLabel,
  recOrigin,
  recPending,
  recRules,
  recRulesQuery,
  recStart,
  recVis,
  recWeekday,
  recWhenText,
  saveRecRule,
  setRecAccount,
  setRecActive,
  setRecAmount,
  setRecCat,
  setRecConcept,
  setRecDay,
  setRecDelId,
  setRecEditId,
  setRecEnd,
  setRecFormOpen,
  setRecFreq,
  setRecOrigin,
  setRecStart,
  setRecVis,
  setRecWeekday,
  skipRecOcc,
  } = ctx;
  return (
          <section>
            {recRulesQuery.isPending ? (
              <p className="text-sm text-[var(--dim)]">Cargando gastos recurrentes…</p>
            ) : recRulesQuery.error ? (
              <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
                <h3 className="font-display font-bold text-lg">Gastos recurrentes</h3>
                <p className="text-sm text-[var(--red)] mt-1">No se pudieron cargar las reglas. Si es la primera vez, ejecute supabase/recurring-rules.sql en Supabase.</p>
              </div>
            ) : (<>
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
              <h3 className="font-display font-bold text-lg">Pendientes de confirmar</h3>
              <p className="text-sm text-[var(--dim)] mt-1">Cuando vence una fecha, llega un aviso a la campana. Confirme para registrar el gasto u omita solo esa fecha.</p>
              {recPending.length===0 ? (
                <p className="text-sm text-[var(--dim)] mt-3">Sin avisos pendientes.</p>
              ) : (
                <div className="divide-y divide-[var(--border)] mt-2">{recPending.map((pp: any)=>(<div key={pp.id} className="py-3">
                  <div className="flex justify-between gap-2"><p className="font-semibold text-sm">{pp.concept}</p><p className="font-semibold text-sm whitespace-nowrap">{money(pp.amount)}</p></div>
                  <p className="text-xs text-[var(--dim)] mt-0.5">{pp.dueDate===todayISO()?`Vence hoy`:`Venció el ${fmtDate(pp.dueDate)}`} · {pp.accountName ?? "Sin cuenta"}{pp.categoryName?` · ${pp.categoryName}`:""}</p>
                  <div className="flex gap-2 mt-2">
                    <button type="button" aria-label={`Confirmar ${pp.concept} de ${money(pp.amount)}`} className={btnPrimary} disabled={confirmRecOcc.isPending} onClick={()=>confirmRecOcc.mutate(pp.id)}>Confirmar</button>
                    <button type="button" aria-label={`Omitir ${pp.concept} de ${money(pp.amount)}`} className={btnGhost} disabled={skipRecOcc.isPending} onClick={()=>skipRecOcc.mutate(pp.id)}>Omitir</button>
                  </div>
                </div>))}</div>
              )}
              {(confirmRecOcc.error || skipRecOcc.error) && <p className="text-sm text-[var(--red)] mt-2">{String(confirmRecOcc.error || skipRecOcc.error)}</p>}
            </div>
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5 mt-3">
              <div className="flex justify-between items-start gap-2">
                <div><h3 className="font-display font-bold text-lg">Reglas</h3><p className="text-sm text-[var(--dim)] mt-1">Un gasto que se repite. La app nunca registra sola: avisa y usted confirma.</p></div>
                <button type="button" aria-label="Nueva regla de gasto recurrente" className={btnPrimary} onClick={()=>openRecForm()}>+ Nueva regla</button>
              </div>
              {recRules.length===0 ? (
                <p className="text-sm text-[var(--dim)] mt-3">Sin reglas todavía.</p>
              ) : (
                <div className="divide-y divide-[var(--border)] mt-2">{recRules.map((r: any)=>(<div key={r.id} className="py-3">
                  <div className="flex justify-between gap-2"><p className="font-semibold text-sm">{r.concept}</p><p className="font-semibold text-sm whitespace-nowrap">{money(r.amount)}</p></div>
                  <p className="text-xs text-[var(--dim)] mt-0.5">{r.accountName ?? "Sin cuenta"}{r.categoryName?` · ${r.categoryName}`:""} · {recWhenText(r)}</p>
                  <p className="text-xs text-[var(--dim)] mt-0.5">{r.nextDueDate?`Próxima: ${fmtDate(r.nextDueDate)}`:"Sin próximas fechas"} · {r.isActive===1?"Activa":"Pausada"}{r.needsReview?" · Revisar":""}</p>
                  {r.needsReview && <p className="text-xs text-[var(--red)] mt-1">La cuenta o la categoría de esta regla ya no existe. Corríjala para volver a recibir avisos.</p>}
                  <div className="flex flex-wrap gap-2 mt-2">
                    <button type="button" aria-label={r.isActive===1?`Pausar la regla ${r.concept}`:`Reanudar la regla ${r.concept}`} className={btnGhost} disabled={setRecActive.isPending} onClick={()=>setRecActive.mutate({id:r.id,isActive:r.isActive===1?0:1})}>{r.isActive===1?"Pausar":"Reanudar"}</button>
                    <button type="button" aria-label={`Editar la regla ${r.concept}`} className={btnGhost} onClick={()=>openRecForm(r)}>Editar</button>
                    {recDelId===r.id ? (<><button type="button" aria-label={`Confirmar eliminar la regla ${r.concept}`} className={btnDanger} disabled={delRecRule.isPending} onClick={()=>delRecRule.mutate(r.id)}>Sí, eliminar</button><button type="button" className={btnGhost} onClick={()=>setRecDelId(null)}>Cancelar</button></>) : (<button type="button" aria-label={`Eliminar la regla ${r.concept}`} className={btnGhost} onClick={()=>setRecDelId(r.id)}>Eliminar</button>)}
                  </div>
                </div>))}</div>
              )}
              {(delRecRule.error || setRecActive.error) && <p className="text-sm text-[var(--red)] mt-2">{String(delRecRule.error || setRecActive.error)}</p>}
            </div>
            {recFormOpen && (<form className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5 mt-3 space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault(); if(!recConcept.trim()||!recAmount||!recAccount) return; saveRecRule.mutate({id:recEditId??undefined,concept:recConcept.trim(),amount:Number(recAmount),accountId:Number(recAccount),categoryId:recCat?Number(recCat):null,frequency:recFreq,dayOfMonth:recFreq==="monthly"?Number(recDay):null,weekday:recFreq==="weekly"?Number(recWeekday):null,startDate:recStart,endDate:recEnd||null,visibility:recVis},{onSuccess:()=>{setRecFormOpen(false);setRecEditId(null);setRecOrigin(null);}});}}>
              <h3 className="font-display font-bold text-lg">{recEditId?"Editar regla":"Nueva regla"}</h3>
              {recOrigin!=null && <p className="text-sm text-[var(--accent)] font-bold">Datos tomados del gasto «{recOrigin}». Revise antes de crear la regla.</p>}
              <div><Label htmlFor="rec-concept">Concepto</Label><input id="rec-concept" aria-label="Concepto del gasto recurrente" required className={inputCls} value={recConcept} onChange={e=>setRecConcept(e.target.value)} placeholder="Ej. Renta" /></div>
              <div><Label htmlFor="rec-amount">Importe</Label><input id="rec-amount" aria-label="Importe del gasto recurrente" required type="number" min="0.01" step="0.01" inputMode="decimal" className={inputCls} value={recAmount} onChange={e=>setRecAmount(e.target.value)} placeholder="0.00" /></div>
              <div><Label htmlFor="rec-account">Cuenta</Label><select id="rec-account" aria-label="Cuenta del gasto recurrente" className={inputCls} value={recAccount} onChange={e=>setRecAccount(e.target.value)}><option value="">Seleccione la cuenta</option>{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>
              <div><Label htmlFor="rec-cat">Categoría</Label><select id="rec-cat" aria-label="Categoría del gasto recurrente" className={inputCls} value={recCat} onChange={e=>setRecCat(e.target.value)}><option value="">Sin categoría</option>{data.categories.filter((c: any)=>c.kind==="expense"&&c.isActive===1).map((c: any)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
              <div>
                <span className="text-xs font-semibold tracking-wide text-[var(--dim)] block mb-1">Frecuencia</span>
                <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Frecuencia del gasto recurrente">
                  {(["weekly","biweekly","monthly"] as const).map(f=>(<button key={f} type="button" aria-label={`Repetir cada ${f==="weekly"?"semana":f==="biweekly"?"quincena":"mes"}`} onClick={()=>setRecFreq(f)} className={`rounded-full py-2.5 text-[13px] font-bold ${recFreq===f?"bg-[var(--accent)] text-[var(--accent-text)]":"border border-[var(--border)]"}`}>{recFreqLabel(f)}</button>))}
                </div>
              </div>
              {recFreq==="monthly" && <div><Label htmlFor="rec-day">Día del mes</Label><input id="rec-day" aria-label="Día del mes del gasto recurrente" type="number" min={1} max={31} className={inputCls} value={recDay} onChange={e=>setRecDay(e.target.value)} /><p className="text-xs text-[var(--dim)] mt-1">Si el mes no tiene ese día, se ajusta al último día del mes.</p></div>}
              {recFreq==="weekly" && <div><Label htmlFor="rec-weekday">Día de la semana</Label><select id="rec-weekday" aria-label="Día de la semana del gasto recurrente" className={inputCls} value={recWeekday} onChange={e=>setRecWeekday(e.target.value)}>{["domingo","lunes","martes","miércoles","jueves","viernes","sábado"].map((w,i)=>(<option key={w} value={i}>{w}</option>))}</select></div>}
              {recFreq==="biweekly" && <p className="text-sm text-[var(--dim)]">Cada 14 días a partir de la fecha de inicio.</p>}
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="rec-start">Fecha de inicio</Label><input id="rec-start" aria-label="Fecha de inicio del gasto recurrente" type="date" required className={inputCls} value={recStart} onChange={e=>setRecStart(e.target.value)} /></div>
                <div><Label htmlFor="rec-end">Fecha de término (opcional)</Label><input id="rec-end" aria-label="Fecha de término del gasto recurrente" type="date" className={inputCls} value={recEnd} onChange={e=>setRecEnd(e.target.value)} /></div>
              </div>
              <div>
                <span className="text-xs font-semibold tracking-wide text-[var(--dim)] block mb-1">Visibilidad</span>
                <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Visibilidad del gasto recurrente">
                  <button type="button" aria-label="Gasto recurrente compartido" onClick={()=>setRecVis("shared")} className={`rounded-full py-2.5 text-[13px] font-bold ${recVis==="shared"?"bg-[var(--green)] text-[var(--bg)]":"border border-[var(--border)]"}`}>Compartido</button>
                  <button type="button" aria-label="Gasto recurrente privado" onClick={()=>setRecVis("private")} className={`rounded-full py-2.5 text-[13px] font-bold ${recVis==="private"?"bg-[var(--accent)] text-[var(--accent-text)]":"border border-[var(--border)]"}`}>Privado</button>
                </div>
              </div>
              {saveRecRule.error && <p className="text-sm text-[var(--red)]">{String(saveRecRule.error)}</p>}
              <div className="flex gap-2"><button type="button" className={btnGhost+" flex-1"} onClick={()=>{setRecFormOpen(false);setRecEditId(null);setRecOrigin(null);}}>Cancelar</button><button className={btnPrimary+" flex-1"} disabled={saveRecRule.isPending || !recConcept.trim() || !recAmount || !recAccount}>{saveRecRule.isPending?"Guardando…":recEditId?"Guardar cambios":"Crear regla"}</button></div>
            </form>)}
            </>)}
          </section>
        );
}
