// PresupuestosView: vista del módulo «Presupuestos» — antes era JSX en
// línea en App.tsx (rama effTab==="presupuestos"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { fmtDate, money, todayISO } from "../../lib/format";
import { applicableBudget } from "../../lib/helpDynamic";
import { Label, btnDanger, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function PresupuestosView({ ctx }: { ctx: any }) {
  const {
  avg3Of,
  budAmount,
  budBackfill,
  budBackfillOpen,
  budCat,
  budCreateOpen,
  budEditId,
  budIncludePrior,
  budMonth,
  budPendingSql,
  budStartDate,
  budStartDatePendingSql,
  budSub,
  budVis,
  createCat,
  data,
  delBud,
  deleteBudgetPreviewId,
  focusField,
  getCatName,
  isModuleOff,
  monthNow,
  monthTotalOf,
  newCatName,
  nextHundredAbove,
  openBudgetEdit,
  openBudgetForm,
  saveBud,
  setBudAmount,
  setBudBackfillOpen,
  setBudCat,
  setBudCreateOpen,
  setBudEditId,
  setBudIncludePrior,
  setBudMonth,
  setBudPendingSql,
  setBudStartDate,
  setBudSub,
  setBudVis,
  setDeleteBudgetPreviewId,
  setNewCatName,
  setSnoozeRowAmt,
  setSnoozeRowOpen,
  snoozeMap,
  snoozeMut,
  snoozePendingSql,
  snoozeRowAmt,
  snoozeRowOpen,
  } = ctx;
  return (
          <section className="space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Presupuestos</h2>
              <p className="text-[13px] text-[var(--dim)]">Límites mensuales por categoría.</p>
            </div>
            {!budCreateOpen ? (
            <button type="button" aria-expanded={budCreateOpen} aria-label="Crear un presupuesto nuevo" className="flex items-center gap-2 py-1 text-left [touch-action:manipulation]" onClick={()=>setBudCreateOpen(true)}>
              <span aria-hidden="true" className="text-xl leading-none font-bold text-[var(--accent)]">+</span>
              <span className="font-semibold text-sm">Nuevo presupuesto</span>
            </button>
            ) : (
            <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display font-bold text-lg">{budEditId!=null?"Editar presupuesto":"Nuevo presupuesto"}</h3>
              <button type="button" aria-label="Cerrar el formulario de presupuesto" className="text-2xl leading-none font-bold text-[var(--text)] shrink-0 w-11 h-11 flex items-center justify-center [touch-action:manipulation]" onClick={()=>{setBudCreateOpen(false);setBudEditId(null);setBudAmount("");setBudSub("");setBudIncludePrior(false);setBudStartDate(todayISO());setBudBackfillOpen(false);}}>−</button>
            </div>
            <form className="grid md:grid-cols-5 gap-2 items-end" onSubmit={(e:FormEvent)=>{e.preventDefault();if(budCat==="__new__")return;setBudPendingSql(false);if(budBackfill.length>0){setBudBackfillOpen(true);return;}saveBud.mutate({});}}>
              <div><Label htmlFor="bud-cat">Categoría de gasto</Label><select id="bud-cat" aria-label="Categoría del presupuesto" required className={inputCls} disabled={budEditId!=null} value={budCat} onChange={e=>{setBudCat(e.target.value);setBudSub("");}}><option value="">Seleccione…</option>{data.categories.filter((c: any)=>c.kind==="expense"&&c.isActive===1).map((c: any)=><option key={c.id} value={c.id}>{c.name}</option>)}{budEditId==null && !isModuleOff("categorias") && <option value="__new__">+ Nueva categoría…</option>}</select></div>
              {budCat==="__new__" && budEditId==null && <div className="md:col-span-5 mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]">
              <p className="text-sm">Escriba el nombre de la categoría nueva.</p>
              <div className="flex gap-2 mt-2"><input aria-label="Nombre de la categoría nueva" placeholder="Ej. Barbería" maxLength={40} className={inputCls} value={newCatName} onChange={e=>setNewCatName(e.target.value)} /><button type="button" aria-label="Crear la categoría y usarla" className={btnPrimary} disabled={!newCatName.trim() || createCat.isPending} onClick={()=>createCat.mutate({target:"bud",name:newCatName.trim(),kind:"expense"})}>{createCat.isPending?"Creando…":"Crear y usar"}</button></div>
              <button type="button" className="text-xs underline mt-2" onClick={()=>{setBudCat("");setNewCatName("");}}>Cancelar</button>
              {createCat.error && <p className="text-xs text-[var(--red)] mt-1">{String(createCat.error)}</p>}
              </div>}
              <div><Label htmlFor="bud-sub">Subcategoría</Label><select id="bud-sub" aria-label="Subcategoría del presupuesto" className={inputCls} value={budSub} onChange={e=>setBudSub(e.target.value)} disabled={!budCat||budCat==="__new__"||budEditId!=null}><option value="">Toda la categoría</option>{(data.categories.find((c: any)=>c.id===Number(budCat))?.subcategories||[]).map((sb: any)=><option key={sb} value={sb}>{sb}</option>)}</select>{budSub==="" && budEditId==null && <p className="text-xs text-[var(--dim)] mt-1">Si elige una subcategoría, el límite aplica solo a esa parte de la categoría.</p>}</div>
              <div><Label htmlFor="bud-month">Mes</Label><input id="bud-month" aria-label="Mes del presupuesto" type="month" required className={inputCls} disabled={budEditId!=null} value={budMonth} onChange={e=>setBudMonth(e.target.value)} /></div>
              <div><Label htmlFor="bud-amount">Presupuestado ($)</Label><input id="bud-amount" aria-label="Monto presupuestado" type="number" min="0" required className={inputCls} value={budAmount} onChange={e=>setBudAmount(e.target.value)} /></div>
              <div><Label htmlFor="bud-vis">Visibilidad</Label><select id="bud-vis" aria-label="Visibilidad del presupuesto" className={inputCls} value={budVis} onChange={e=>setBudVis(e.target.value as "private"|"shared")}><option value="shared">Compartido</option><option value="private">Privado</option></select></div>
              <div className={budIncludePrior?"md:col-span-4":"md:col-span-2"}><Label htmlFor="bud-prior">Gastos ya capturados este mes</Label><select id="bud-prior" aria-label="Gastos ya capturados este mes" className={inputCls} value={budIncludePrior?"yes":"no"} onChange={e=>setBudIncludePrior(e.target.value==="yes")}><option value="no">No, empezar desde cero</option><option value="yes">Sí, incluirlos en el presupuesto</option></select></div>
              {!budIncludePrior && <div className="md:col-span-2"><Label htmlFor="bud-start">Fecha de inicio</Label><input id="bud-start" aria-label="Fecha de inicio del presupuesto" type="date" className={inputCls} value={budStartDate} onChange={e=>setBudStartDate(e.target.value)} /></div>}
              <button className={btnPrimary} disabled={saveBud.isPending || budCat==="__new__"}>{budEditId!=null?"Guardar cambios":"Crear presupuesto"}</button>{budEditId!=null && <button type="button" className={btnGhost} onClick={()=>{setBudCreateOpen(false);setBudEditId(null);setBudAmount("");setBudSub("");setBudIncludePrior(false);setBudStartDate(todayISO());setBudBackfillOpen(false);}}>Cancelar</button>}
            </form>
            {budBackfillOpen && budBackfill.length>0 && <div className="mt-3 border border-[var(--gold)] rounded-2xl p-4 bg-[var(--surface2)] space-y-2" aria-label="Revisión de los gastos ya registrados">
              <p className="font-display font-bold text-sm">Gastos ya registrados en este presupuesto</p>
              <p className="text-sm">Desde el {fmtDate(budStartDate)} se registraron estos gastos de {getCatName(Number(budCat))}{budSub ? ` · ${budSub}` : ""}. ¿Quieres agregarlos al presupuesto?</p>
              <div className="divide-y divide-[var(--border)]">{budBackfill.map((m: any)=>(<div key={m.id} className="py-2 flex justify-between gap-2"><span className="text-sm">{fmtDate(m.date)} · {m.concept}</span><span className="text-sm font-bold whitespace-nowrap">{money(m.amount)}</span></div>))}</div>
              <p className="text-sm font-bold">Total: {money(budBackfill.reduce((s: any,m: any)=>s+m.amount,0))}</p>
              <div className="flex gap-2">
                <button type="button" aria-label="Sí, agregar los gastos registrados al presupuesto" className={btnPrimary+" flex-1"} disabled={saveBud.isPending} onClick={()=>{setBudBackfillOpen(false);saveBud.mutate({});}}>Sí, agregarlos</button>
                <button type="button" aria-label="No, empezar el presupuesto limpio" className={btnGhost} disabled={saveBud.isPending} onClick={()=>{setBudBackfillOpen(false);saveBud.mutate({startDateOverride: todayISO()});}}>No, empezar limpio</button>
              </div>
            </div>}
            <p className="text-[13px] leading-snug text-[var(--dim)]">{budSub ? `Solo cuentan los gastos de ${budSub}. ` : "Cuentan los gastos de toda la categoría. "}{budIncludePrior ? "Los gastos ya capturados este mes se descuentan del presupuesto." : budStartDate!==todayISO() ? `Nace como nuevo: solo cuentan los gastos capturados desde el ${fmtDate(budStartDate)}.` : "Nace como nuevo: los gastos ya capturados este mes no se descuentan; solo cuentan los gastos que registre desde ahora."}</p>
            </>
            )}
            {budPendingSql && <p className="text-sm text-[var(--red)] mt-2">La subcategoría y la elección de gastos previos se guardarán cuando se ejecute el SQL pendiente (supabase/add-budget-subcategory.sql).</p>}
            {budStartDatePendingSql && <p className="text-sm text-[var(--red)] mt-2">La fecha de inicio se guardará cuando se ejecute el SQL pendiente (supabase/add-budget-start-date.sql).</p>}
            {(()=>{ const cur=monthNow(); const rows=data.categories.filter((c: any)=>c.kind==="expense"&&c.isActive===1).map((c: any)=>{ const total=monthTotalOf(c.id,cur) ?? 0; const a=avg3Of(c.id,cur); return { cat:c, total, avg:a.avg, monthsWithData:a.monthsWithData, suggested:Math.ceil(Math.max(total,a.avg)/100)*100, snoozed:snoozeMap.get(c.id) ?? null }; }).filter((r: any)=>r.total>=1 && !data.budgets.some((b: any)=>b.categoryId===r.cat.id && b.month===cur && b.subcategory==null)).sort((a: any,b: any)=>b.total-a.total); const subTotals=new Map<number, Map<string, number>>(); for(const m of (data.movements ?? [])){ if((m.type==="expense"||m.type==="debt_payment") && !m.isReversed && m.reversalOfId==null && typeof m.date==="string" && m.date.startsWith(cur) && m.categoryId!=null && m.subcategory){ const bySub=subTotals.get(m.categoryId) ?? new Map<string, number>(); bySub.set(m.subcategory,(bySub.get(m.subcategory) ?? 0)+m.amount); subTotals.set(m.categoryId,bySub); } } const subRows=[...subTotals.entries()].flatMap(([catId,bySub])=>[...bySub.entries()].map(([sub,total])=>({ cat:data.categories.find((c: any)=>c.id===catId), sub, total }))).filter((r: any)=>r.cat && r.cat.kind==="expense" && r.cat.isActive===1 && r.total>=1 && !data.budgets.some((b: any)=>b.categoryId===r.cat.id && b.month===cur && b.subcategory===r.sub)).sort((a: any,b: any)=>b.total-a.total); const totalRows=rows.length+subRows.length; if(totalRows===0) return null; return (
            <CollapsibleCard flat defaultOpen title={<h2 className="font-display font-bold text-lg">Categorías sin presupuesto este mes</h2>} above={<p className="text-sm text-[var(--dim)] mt-1">{totalRows} {totalRows===1?"categoría":"categorías"} con gasto y sin presupuesto · desde $1</p>} toggleLabel="categorías sin presupuesto">
              {rows.map((r: any)=>(<div key={r.cat.id} className="py-3 border-b border-[var(--border)] last:border-0">
                <p className="font-semibold">{r.cat.name}</p>
                <p className="text-sm text-[var(--dim)]">Total del mes {money(r.total)} · {r.monthsWithData>0 ? `Promedio ${r.monthsWithData===3?"3 meses":`de ${r.monthsWithData} ${r.monthsWithData===1?"mes":"meses"}`}: ${money(r.avg)}` : "Aún no hay promedio de meses anteriores"} · Límite sugerido {money(r.suggested)}</p>
                <div className="flex flex-wrap gap-2 mt-2">
                  <button type="button" className={btnPrimary} onClick={()=>openBudgetForm(r.cat.id,cur,r.suggested)}>Crear presupuesto</button>
                  <button type="button" className={btnGhost} onClick={()=>{ setSnoozeRowOpen((o: any)=>({...o,[r.cat.id]:!(o[r.cat.id] ?? false)})); setSnoozeRowAmt((a: any)=>({...a,[r.cat.id]:a[r.cat.id] ?? String(nextHundredAbove(r.total))})); }}>Avísame cuando llegue a…</button>
                </div>
                {r.snoozed!=null && !(snoozeRowOpen[r.cat.id] ?? false) && <p className="text-sm mt-2">Aviso guardado: le pregunto de nuevo cuando llegue a {money(r.snoozed)}. <button type="button" className="text-xs underline font-bold" onClick={()=>{ setSnoozeRowOpen((o: any)=>({...o,[r.cat.id]:true})); setSnoozeRowAmt((a: any)=>({...a,[r.cat.id]:String(r.snoozed)})); }}>Cambiar</button></p>}
                {(snoozeRowOpen[r.cat.id] ?? false) && (<div className="mt-2 flex flex-wrap gap-2 items-end">
                  <div><Label htmlFor={`snooze-row-${r.cat.id}`}>Avísame cuando llegue a ($)</Label><input id={`snooze-row-${r.cat.id}`} aria-label={`Avísame de nuevo de ${r.cat.name} cuando llegue a`} type="number" min="0" className={inputCls} value={snoozeRowAmt[r.cat.id] ?? ""} onChange={(e)=>setSnoozeRowAmt((a: any)=>({...a,[r.cat.id]:e.target.value}))} /></div>
                  <button type="button" className={btnPrimary} disabled={snoozeMut.isPending} onClick={()=>{ const v=Number(snoozeRowAmt[r.cat.id])||0; if(v<=0) return; snoozeMut.mutate({categoryId:r.cat.id,month:cur,nextThreshold:v}); setSnoozeRowOpen((o: any)=>({...o,[r.cat.id]:false})); }}>Guardar aviso</button>
                </div>)}
                {snoozePendingSql && <p className="text-xs text-[var(--red)] mt-2">La posposición se guardará cuando se ejecute el SQL pendiente (supabase/add-budget-suggestion-snooze.sql).</p>}
              </div>))}
              {subRows.map((r: any)=>(<div key={`${r.cat.id}::${r.sub}`} className="py-3 border-b border-[var(--border)] last:border-0">
                <p className="font-semibold">{r.cat.name} · {r.sub}</p>
                <p className="text-sm text-[var(--dim)]">Total del mes {money(r.total)} · Sin presupuesto en esta subcategoría</p>
                <div className="flex flex-wrap gap-2 mt-2">
                  <button type="button" className={btnPrimary} onClick={()=>openBudgetForm(r.cat.id,cur,Math.ceil(r.total/100)*100,r.sub)}>Crear presupuesto</button>
                </div>
              </div>))}
            </CollapsibleCard>); })()}
            <div className="divide-y divide-[var(--border)]">
              {data.budgets.map((b: any)=>{ const bName=`${getCatName(b.categoryId)}${b.subcategory?` · ${b.subcategory}`:""}`; const bMovs=data.movements.filter((m: any)=>(m.type==="expense"||m.type==="debt_payment")&&!m.isReversed&&m.reversalOfId==null&&applicableBudget(data,{type:m.type as "expense"|"debt_payment",amount:m.amount,categoryId:m.categoryId,concept:m.concept,date:m.date,subcategory:m.subcategory??null,budgetId:m.budgetId??null})?.id===b.id); const bHasGeneral=b.subcategory!=null&&data.budgets.some((x: any)=>x.categoryId===b.categoryId&&x.month===b.month&&x.subcategory==null); const bOthers=data.budgets.filter((x: any)=>x.id!==b.id&&x.categoryId===b.categoryId&&x.month===b.month); return <div key={b.id} className="py-3"><div className="flex justify-between"><b className="font-display">{getCatName(b.categoryId)}{b.subcategory?` · ${b.subcategory}`:""}</b><span className="text-xs bg-[var(--surface2)] rounded-full px-2 py-1">{b.month} · {b.visibility==="shared"?"Compartido":"Privado"}</span></div><p className="text-sm mt-2">Presupuestado <span className="whitespace-nowrap">{money(b.amount)}</span> · Gastado <span className="whitespace-nowrap">{money(b.spent)}</span> · {b.remaining<0?<b className="text-[var(--red)] whitespace-nowrap">Sobrepasado por {money(-b.remaining)}</b>:<b className="whitespace-nowrap">Restan {money(b.remaining)}</b>}</p><div className="h-2 bg-[var(--surface2)] rounded-full mt-2 overflow-hidden"><div className={`h-full ${b.pct>=100?"bg-[var(--red)]":b.pct>=80?"bg-[var(--gold)]":"bg-[var(--green)]"}`} style={{width:`${Math.min(100,b.pct)}%`}} /></div>{b.remaining<0?<p className="text-xs mt-1 font-bold text-[var(--red)]">Presupuesto excedido · {b.pct}% usado</p>:<p className="text-xs text-[var(--dim)] mt-1">{b.pct}% usado</p>}{!b.includePriorExpenses && <p className="text-xs text-[var(--dim)] mt-1">{b.startDate ? `Cuenta solo los gastos desde el ${fmtDate(b.startDate)}.` : "Cuenta solo los gastos desde su creación."}</p>}{deleteBudgetPreviewId===b.id ? (<div className="mt-3 border border-[var(--gold)] rounded-2xl p-4 bg-[var(--surface2)] space-y-2" aria-label={`Revisión de la eliminación del presupuesto de ${bName}`}><p className="font-display font-bold text-sm">Revise antes de eliminar</p><div className="divide-y divide-[var(--border)]">{[{label:"Presupuesto",val:bName,changed:false},{label:"Presupuestado",val:money(b.amount),changed:false},{label:"Gastado",val:money(b.spent),changed:false},{label:"Restan",val:b.remaining<0?`Sobrepasado por ${money(-b.remaining)}`:money(b.remaining),changed:true}].map(r=>(<div key={r.label} className="py-2 flex justify-between gap-2"><span className="text-sm text-[var(--dim)]">{r.label}</span><span className={`text-sm font-bold text-right ${r.changed?(b.remaining<0?"text-[var(--red)]":"text-[var(--accent)]"):""}`}>{r.val}</span></div>))}</div><p className="text-sm font-semibold">Qué les pasa a sus gastos:</p><p className="text-sm">No se borran.</p>{bMovs.length>0 ? (<p className="text-sm">{bHasGeneral?`Sus ${bMovs.length} ${bMovs.length===1?"gasto":"gastos"} (${money(b.spent)}) vuelven a contar en el presupuesto general de ${getCatName(b.categoryId)}, si lo hay.`:`Sus ${bMovs.length} ${bMovs.length===1?"gasto":"gastos"} (${money(b.spent)}) quedan sin presupuesto.`}</p>) : (<p className="text-sm">Este presupuesto no tiene gastos contados este mes.</p>)}{bOthers.length===0 ? (<p className="text-sm">La categoría quedará sin presupuesto este mes. Le podrá volver a salir el aviso para crear uno.</p>) : b.subcategory!=null ? (<p className="text-sm">La categoría seguirá con su presupuesto general de {getCatName(b.categoryId)}.</p>) : (<p className="text-sm">La categoría seguirá con su presupuesto de {bOthers[0]?.subcategory?`${getCatName(b.categoryId)} · ${bOthers[0].subcategory}`:getCatName(b.categoryId)}.</p>)}<div className="flex gap-2"><button type="button" aria-label={`Confirmar la eliminación del presupuesto de ${bName}`} className={btnDanger+" flex-1"} disabled={delBud.isPending} onClick={()=>delBud.mutate(b.id)}>{delBud.isPending?"Eliminando…":"Eliminar"}</button><button type="button" aria-label={`Cancelar la eliminación del presupuesto de ${bName}`} className={btnGhost} onClick={()=>setDeleteBudgetPreviewId(null)}>Cancelar</button></div></div>) : (<div className="flex gap-4 mt-1"><button type="button" aria-label={`Editar presupuesto de ${bName}`} className="text-xs underline" onClick={()=>openBudgetEdit(b)}>Editar</button><button type="button" aria-label={`Eliminar presupuesto de ${bName}`} className="text-xs underline text-[var(--red)]" onClick={()=>setDeleteBudgetPreviewId(b.id)}>Eliminar</button></div>)}</div>;})}
              {data.budgets.length===0 && <div className="text-center"><p className="font-display font-bold text-lg">Sin presupuestos</p><p className="text-sm text-[var(--dim)] mt-1">Uno por categoría o subcategoría y mes.</p><button type="button" aria-label="+ Agregar presupuesto" className={btnPrimary+" mt-3"} onClick={()=>{setBudCreateOpen(true); window.setTimeout(()=>focusField("bud-amount"),60);}}>+ Agregar presupuesto</button></div>}
            </div>
          </section>
        );
}
