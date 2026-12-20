// MetasView: vista del módulo «Metas» — antes era JSX en
// línea en App.tsx (rama effTab==="metas"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { fmtDate, money, money2 } from "../../lib/format";
import { goalRefundPreview, planCumulativeContributed, planMonthShortfall, planPriorSurplus } from "../../lib/goalMonth";
import { contributionBalanceNotice, requiredGoalAccountNotice, requiredGoalReturnAccountNotice, requiredInitialAccountNotice } from "../../lib/movementsList";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function MetasView({ ctx }: { ctx: any }) {
  const {
  accOptionLabel,
  acceptAdj,
  acceptPlan,
  addGoal,
  adjAnalysis,
  adjCuts,
  adjError,
  adjGoalId,
  adjPropCuts,
  analyzeAdj,
  analyzePlan,
  confirmDelGoalId,
  contributionFxPreview,
  data,
  delGoal,
  fmtMonth,
  fundAccountBalance,
  focusField,
  goalAdd,
  goalAddAcc,
  goalAddAccError,
  goalCreateOpen,
  goalDate,
  goalDueDay,
  goalFormError,
  goalImportance,
  goalInitialAcc,
  goalMonthly,
  goalMonths,
  goalName,
  goalSaved,
  goalTarget,
  goalWithdrawPreviewId,
  impEditGoalId,
  importanceLabel,
  openBudgetForm,
  planError,
  planGoalId,
  planInitialAcc,
  planInitialAccError,
  planMonths,
  planResult,
  proposeAdj,
  rejectAdj,
  renderImpEditor,
  s,
  saveGoalWithPlan,
  setAdjAnalysis,
  setAdjCuts,
  setAdjError,
  setAdjGoalId,
  setAdjPropCuts,
  setConfirmDelGoalId,
  setGoalAdd,
  setGoalAddAcc,
  setGoalAddAccError,
  setGoalCreateOpen,
  setGoalDate,
  setGoalDueDay,
  setGoalFormError,
  setGoalImportance,
  setGoalInitialAcc,
  setGoalMonthly,
  setGoalMonths,
  setGoalName,
  setGoalSaved,
  setGoalTarget,
  setGoalWithdrawPreviewId,
  setImpEditGoalId,
  setImpEditValue,
  setPlanError,
  setPlanGoalId,
  setPlanInitialAcc,
  setPlanInitialAccError,
  setPlanMonths,
  setPlanResult,
  setPlanWizardOpen,
  setWithdrawGoalAcc,
  setWithdrawGoalAccError,
  setWithdrawGoalAmt,
  setWithdrawGoalId,
  withdrawGoal,
  withdrawGoalAcc,
  withdrawGoalAccError,
  withdrawGoalAmt,
  withdrawGoalId,
  } = ctx;
  return (
          <section className="space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Metas</h2>
              <p className="text-[13px] text-[var(--dim)]">Ahorro con fecha.</p>
            </div>
            {data.goals.length>0 && <p className="text-sm text-[var(--dim)]">{data.goals.length} {data.goals.length===1?"meta":"metas"} · {money(data.goals.reduce((s: any,g: any)=>s+g.savedAmount,0))} ahorrado de {money(data.goals.reduce((s: any,g: any)=>s+g.targetAmount,0))}</p>}
            {!goalCreateOpen ? (
            <button type="button" aria-expanded={goalCreateOpen} aria-label="Crear una meta nueva" className="flex items-center gap-2 py-1 text-left [touch-action:manipulation]" onClick={()=>setGoalCreateOpen(true)}>
              <span aria-hidden="true" className="text-xl leading-none font-bold text-[var(--accent)]">+</span>
              <span className="font-semibold text-sm">Nueva meta</span>
            </button>
            ) : (
            <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display font-bold text-lg">Nueva meta</h3>
              <button type="button" aria-label="Cerrar el formulario de nueva meta" className="text-2xl leading-none font-bold text-[var(--text)] shrink-0 w-11 h-11 flex items-center justify-center [touch-action:manipulation]" onClick={()=>setGoalCreateOpen(false)}>−</button>
            </div>
            <form className="space-y-3" onSubmit={(e:FormEvent)=>{e.preventDefault(); if(!goalName||!(Number(goalTarget)>0)) return; const months=Number(goalMonths); if(!months||months<1||months>120){ setGoalFormError("Escriba el plazo en meses (1 a 120)."); return; } const due=Number(goalDueDay); if(goalDueDay && (due<1||due>28)){ setGoalFormError("El día del mes debe ser entre 1 y 28."); return; } const saved=Number(goalSaved)||0; if(saved>0){ const notice=requiredInitialAccountNotice(goalInitialAcc); if(notice){ setGoalFormError(notice); return; } } setGoalFormError(""); saveGoalWithPlan.mutate();}}>
              <div className="grid md:grid-cols-4 gap-2 items-end">
              <div><Label htmlFor="goal-name">Nombre de la meta</Label><input id="goal-name" aria-label="Nombre de la meta" required className={inputCls} value={goalName} onChange={e=>setGoalName(e.target.value)} placeholder="Ej. Vacaciones" /></div>
              <div><Label htmlFor="goal-target">Monto objetivo ($)</Label><input id="goal-target" aria-label="Monto objetivo de la meta" type="number" min="1" required className={inputCls} value={goalTarget} onChange={e=>setGoalTarget(e.target.value)} /></div>
              <div><Label htmlFor="goal-saved">Ya ahorrado ($)</Label><input id="goal-saved" aria-label="Ya ahorrado en la meta" type="number" min="0" className={inputCls} value={goalSaved} onChange={e=>{setGoalSaved(e.target.value);setGoalFormError("");}} /></div>
              <div><Label htmlFor="goal-date">Fecha objetivo</Label><input id="goal-date" aria-label="Fecha objetivo de la meta" type="date" className={inputCls} value={goalDate} onChange={e=>setGoalDate(e.target.value)} /></div>
              </div>
              <div><Label htmlFor="goal-importance">Importancia (1 a 5)</Label><select id="goal-importance" aria-label="Importancia de la meta, de 1 a 5" className={inputCls} value={goalImportance} onChange={e=>setGoalImportance(e.target.value)}>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} — {importanceLabel(n)}</option>)}</select><p className="text-xs text-[var(--dim)] mt-1">Con 5, la meta se fija arriba de Inicio.</p></div>
              <div className="rounded-2xl bg-[var(--surface2)] p-3 space-y-2">
                <p className="font-display font-bold text-sm">Plan de ahorro</p>
                <p className="text-xs text-[var(--dim)]">Toda meta nace con su plan: el dinero se aparta en un fondo separado y usted recibe avisos de cada aportación.</p>
                <div className="grid md:grid-cols-3 gap-2 items-end">
                  <div><Label htmlFor="goal-monthly">Aporte mensual ($)</Label><input id="goal-monthly" aria-label="Aporte mensual del plan" type="number" min="1" className={inputCls} value={goalMonthly} onChange={e=>setGoalMonthly(e.target.value)} placeholder="Se calcula del plazo" /></div>
                  <div><Label htmlFor="goal-months">Plazo (meses)</Label><input id="goal-months" aria-label="Plazo del plan en meses" type="number" min="1" max="120" required className={inputCls} value={goalMonths} onChange={e=>setGoalMonths(e.target.value)} placeholder="Ej. 12" /></div>
                  <div><Label htmlFor="goal-dueday">Día del mes</Label><input id="goal-dueday" aria-label="Día del mes del aporte" type="number" min="1" max="28" className={inputCls} value={goalDueDay} onChange={e=>setGoalDueDay(e.target.value)} placeholder={`Día ${data.household.cutoffDay}`} /></div>
                </div>
                {(Number(goalSaved)||0)>0 && <div><Label htmlFor="goal-initial-acc">¿De qué cuenta es ese dinero?</Label><select id="goal-initial-acc" aria-label="Cuenta de donde es el dinero ya ahorrado" className={inputCls} value={goalInitialAcc} onChange={e=>{setGoalInitialAcc(e.target.value);setGoalFormError("");}}><option value="">Seleccione la cuenta</option>{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>}
              </div>
              {goalFormError && <p className="text-sm text-[var(--red)]">{goalFormError}</p>}
              <button className={btnPrimary} disabled={saveGoalWithPlan.isPending}>{saveGoalWithPlan.isPending?"Guardando…":"Crear meta con plan"}</button>
            </form>
            </>
            )}
            <button type="button" className={btnPrimary+" w-full mb-4"} onClick={()=>setPlanWizardOpen(true)}>Arma su plan financiero</button>
            {analyzePlan.isPending && <p className="text-sm text-[var(--dim)] mt-3">Calculando el plan…</p>}
            {planError && <p className="text-sm text-[var(--red)] mt-3">{planError}</p>}
            {planResult && planGoalId!==null && (()=>{ const g=data.goals.find((x: any)=>x.id===planGoalId); if(!g) return null; const r=planResult; return (
            <CollapsibleCard flat className="mt-3" defaultOpen title={<h2 className="font-display font-bold text-lg">Plan de ahorro · {g.name}</h2>}>
              <p className="text-sm mt-1">Aporte mensual: <b className="whitespace-nowrap">{money(r.monthlyAmount)}</b> durante <b>{r.months} meses</b> · día {r.dueDay} de cada mes.</p>
              <p className="text-sm text-[var(--dim)] mt-1">Ingreso mensual {money(r.income)} · Compromisos fijos {money(r.fixedCommitments)} · Gasto promedio {money(r.avgMonthlyExpense)} · Sobrante {money(r.surplus)}.</p>
              {r.feasible
                ? <p className="text-sm mt-2 text-[var(--green)] font-semibold">Sí le alcanza. Después del aporte sobran {money(r.surplus - r.monthlyAmount)} al mes.</p>
                : <><p className="text-sm mt-2 text-[var(--red)] font-semibold">No alcanza con {money(r.monthlyAmount)} al mes. Faltan {money(r.monthlyAmount - r.surplus)} al mes.</p>
                  {r.cutSuggestions.length>0 && <div className="mt-2"><p className="text-sm font-semibold">De dónde puede salir:</p>{r.cutSuggestions.map((c: any)=><p key={c.categoryId??c.name} className="text-sm text-[var(--dim)]">· {c.name}: gasta {money(c.avgMonthly)} al mes. Recortar {money(c.suggestedCut)}.</p>)}</div>}
                  {r.extendedMonths>0 && <p className="text-sm mt-2">O alargue el plazo a {r.extendedMonths} meses, con {money(r.extendedMonthly)} al mes.</p>}</>}
              <div className="flex flex-wrap gap-2 items-end mt-3">
                <div><Label htmlFor="plan-months">Plazo (meses)</Label><input id="plan-months" aria-label="Plazo del plan en meses" type="number" min="1" max="120" className={inputCls} value={planMonths} onChange={e=>setPlanMonths(e.target.value)} /></div>
                {g.savedAmount>0 && <div><Label htmlFor="plan-initial-acc">¿De qué cuenta es ese dinero?</Label><select id="plan-initial-acc" aria-label="Cuenta de donde es el dinero ya ahorrado" className={inputCls} value={planInitialAcc} onChange={e=>{setPlanInitialAcc(e.target.value);setPlanInitialAccError("");}}><option value="">Seleccione la cuenta</option>{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>}
                <button type="button" className={btnGhost} onClick={()=>analyzePlan.mutate({goalId:g.id,months:Number(planMonths)||undefined})}>Recalcular</button>
                <button type="button" className={btnPrimary} onClick={()=>{ if(g.savedAmount>0){ const notice=requiredInitialAccountNotice(planInitialAcc); if(notice){ setPlanInitialAccError(notice); return; } } acceptPlan.mutate({goalId:g.id,monthlyAmount:r.monthlyAmount,months:r.months,dueDay:r.dueDay,initialAccountId:planInitialAcc?Number(planInitialAcc):null}); }}>Aceptar plan</button>
                {r.extendedMonths>0 && <button type="button" className={btnPrimary} onClick={()=>{ if(g.savedAmount>0){ const notice=requiredInitialAccountNotice(planInitialAcc); if(notice){ setPlanInitialAccError(notice); return; } } acceptPlan.mutate({goalId:g.id,monthlyAmount:r.extendedMonthly,months:r.extendedMonths,dueDay:r.dueDay,initialAccountId:planInitialAcc?Number(planInitialAcc):null}); }}>Aceptar con {r.extendedMonths} meses</button>}
                <button type="button" className={btnGhost} onClick={()=>{setPlanResult(null);setPlanGoalId(null);setPlanError("");setPlanInitialAcc("");setPlanInitialAccError("");}}>Cerrar</button>
              </div>
              {planInitialAccError && <p className="text-sm text-[var(--red)] mt-2">{planInitialAccError}</p>}
              <p className="text-xs text-[var(--dim)] mt-2">Al aceptar, el dinero se aparta en un fondo separado de la meta y usted recibe avisos de cada aportación.</p>
            </CollapsibleCard>); })()}
            {adjError && <p className="text-sm text-[var(--red)] mt-3">{adjError}</p>}
            {adjAnalysis && adjGoalId!==null && (()=>{ const g=data.goals.find((x: any)=>x.id===adjGoalId); if(!g) return null; const a=adjAnalysis; return (
            <CollapsibleCard flat className="mt-3" defaultOpen title={<h2 className="font-display font-bold text-lg">Ajuste de gastos · {g.name} · {fmtMonth(a.month)}</h2>}>
              {(()=>{ const plan=data.goalPlans.find((p: any)=>p.goalId===g.id); if(!plan) return null; const short=planMonthShortfall(plan,data.fundMovements,s.currentMonth); return <p className="text-sm mt-1">El plan pide <b className="whitespace-nowrap">{money(plan.monthlyAmount)}</b>/mes y este mes lleva <b className="whitespace-nowrap">{money(plan.contributedThisMonth)}</b> aportado. Te falta ahorrar este mes: <b className="whitespace-nowrap">{money(short)}</b></p>; })()}
              {a.noBudget.length>0 && <><p className="text-sm mt-2 font-semibold">Sin presupuesto este mes:</p>{a.noBudget.map((nb: any)=>(<div key={nb.categoryId} className="mt-1"><p className="text-sm text-[var(--dim)]">· {nb.name}: {money(nb.spent)} este mes · promedio {money(nb.avg3)}.</p>{nb.avg3>0 && nb.spent>nb.avg3 ? <p className="text-sm mt-1 font-semibold text-[var(--gold-text)]">Recomendación: bajarlo a {money(nb.avg3)} libera {money(nb.spent-nb.avg3)} para la meta. Límite sugerido para monitorearlo: {money(nb.suggested)}.</p> : <p className="text-sm mt-1 text-[var(--dim)]">Límite sugerido para monitorearlo: {money(nb.suggested)}.</p>}<button type="button" className={btnPrimary+" mt-1"} onClick={()=>openBudgetForm(nb.categoryId,a.month,nb.suggested)}>Crear presupuesto para {nb.name}</button></div>))}</>}
              {a.totalOver>0 ? <>
                <p className="text-sm mt-1"><b>{a.overruns[0]?.name}</b> se pasó <b className="whitespace-nowrap text-[var(--red)]">{money(a.totalOver)}</b> de su presupuesto.</p>
                <p className="text-sm mt-2 font-semibold">De dónde se recorta:</p>
                {a.cuts.map((c: any)=><div key={c.budgetId} className="flex items-center gap-2 mt-1"><p className="text-sm flex-1">· {c.name}: margen {money(c.slack)}.</p><input aria-label={`Recortar de ${c.name}`} type="number" min="0" max={c.slack} className={inputCls+" w-28"} value={adjCuts[c.budgetId]??String(c.cut)} onChange={e=>setAdjCuts({...adjCuts,[c.budgetId]:e.target.value})} /><span className="text-xs text-[var(--dim)]">queda en {money(Math.max(0, c.newBudget + c.cut - (Number(adjCuts[c.budgetId]??c.cut)||0)))}</span></div>)}
                {a.uncovered>0 && <p className="text-sm mt-1 text-[var(--red)]">Faltan {money(a.uncovered)} aun con los recortes.</p>}
                <p className="text-sm mt-1">{a.extendedMonths>0 ? `Su aportación cambia a ${money(a.newMonthlyAmount)} al mes y el plazo se alarga a ${a.extendedMonths} meses.` : a.monthlyDelta>0 ? `Su aportación sube a ${money(a.newMonthlyAmount)} al mes.` : "Su aportación a la meta no cambia."}</p>
                <p className="text-sm mt-1">{a.coversAll ? "Con este ajuste, sus gastos fijos, sus presupuestos y su aportación quedan cubiertos." : "Aun con este ajuste no alcanza para cubrir todo: se propone alargar el plazo de la meta."}</p>
              </> : <p className="text-sm mt-1 text-[var(--green)] font-semibold">Este mes ninguna categoría se pasó de su presupuesto.</p>}
              {a.totalSurplus>0 && <><p className="text-sm mt-2 font-semibold">Sobrante del mes:</p>{a.surplus.map((s: any)=><p key={s.budgetId} className="text-sm text-[var(--dim)]">· {s.name}: sobran {money(s.slack)}.</p>)}<p className="text-sm mt-1">Puede mover {money(a.totalSurplus)} al fondo de la meta.</p></>}
              <div className="flex flex-wrap gap-2 mt-3">
                {a.totalOver>0 && <button type="button" className={btnPrimary} onClick={()=>proposeAdj.mutate({goalId:g.id,kind:"recorte",cuts:a.cuts.map((c: any)=>({budgetId:c.budgetId,amount:Number(adjCuts[c.budgetId]??c.cut)||0}))})}>Proponer ajuste</button>}
                {a.totalSurplus>0 && <button type="button" className={btnPrimary} onClick={()=>proposeAdj.mutate({goalId:g.id,kind:"sobrante",cuts:a.surplus.map((s: any)=>({budgetId:s.budgetId,amount:s.slack}))})}>Proponer mover sobrante</button>}
                <button type="button" className={btnGhost} onClick={()=>{setAdjAnalysis(null);setAdjGoalId(null);setAdjError("");}}>Cerrar</button>
              </div>
              <p className="text-xs text-[var(--dim)] mt-2">Al proponer, se envía un aviso con la campanita antes de mover nada. Nada se aplica sin que usted lo acepte.</p>
            </CollapsibleCard>); })()}
            <div className="grid sm:grid-cols-2 gap-4 md:gap-6 mt-4 md:mt-6">
              {data.goals.map((g: any)=>{ const plan=data.goalPlans.find((p: any)=>p.goalId===g.id); const monthsLeft=g.targetDate?Math.max(1,Math.round((new Date(g.targetDate).getTime()-Date.now())/(1000*60*60*24*30))):null; const need=monthsLeft?Math.ceil((g.targetAmount-g.savedAmount)/monthsLeft):null; const pShort=plan?planMonthShortfall(plan,data.fundMovements,s.currentMonth):0; const pPrior=plan?planPriorSurplus(plan,data.fundMovements,s.currentMonth):0; const pCum=plan?planCumulativeContributed(plan,data.fundMovements):0; return <CollapsibleCard flat key={g.id} title={<p className="font-display font-bold text-lg">{g.name}{!plan && <span className="ml-2 text-xs font-semibold text-[var(--gold-text)]">Sin plan</span>} <span className="text-xs font-normal text-[var(--dim)]">{g.visibility==="shared"?"Compartida":"Privada"}</span></p>} above={<p className="text-sm text-[var(--dim)] mt-1">{money(g.savedAmount)} de {money(g.targetAmount)} · {g.pct}%{(()=>{ const nl=need!==null && need>0 ? need : plan ? plan.monthlyAmount : null; return nl!==null ? ` · faltan ${money(nl)}/mes` : ""; })()}</p>} toggleLabel={`la meta ${g.name}`} defaultOpen={data.spendingAdjustments.some((a: any)=>a.goalId===g.id && a.status==="propuesto")}><p className="text-sm mt-1"><span className="font-semibold">★ {g.importance ?? 3} de 5</span><button type="button" aria-label={`Cambiar la importancia de ${g.name}`} className="text-xs underline font-bold ml-1" onClick={()=>{setImpEditGoalId(impEditGoalId===g.id?null:g.id); setImpEditValue(String(g.importance ?? 3));}}>Cambiar</button></p>{impEditGoalId===g.id && renderImpEditor(g)}<div className="h-2 bg-[var(--surface2)] rounded-full mt-2"><div className="h-full bg-[var(--green)] rounded-full" style={{width:`${g.pct}%`}} /></div>{g.targetDate && <p className="text-xs text-[var(--dim)] mt-1">Meta {fmtDate(g.targetDate)}{need!==null && need>0?` · faltan ${money(need)}/mes`:""}</p>}{plan && <><div className="flex gap-2 mt-3"><input aria-label={`Abonar a ${g.name}`} type="number" placeholder="$ Abonar" className={inputCls} value={goalAdd[g.id]||""} onChange={e=>setGoalAdd({...goalAdd,[g.id]:e.target.value})} /><button aria-label={`Abonar a la meta ${g.name}`} className={btnPrimary} onClick={()=>{ const amt=Number(goalAdd[g.id])||0; if(amt<=0) return; const notice=requiredGoalAccountNotice(goalAddAcc[g.id]); if(notice){ setGoalAddAccError((a: any)=>({...a,[g.id]:notice})); return; } const accM=data.accounts.find((a: any)=>a.id===Number(goalAddAcc[g.id])); const balNoticeM=accM?contributionBalanceNotice(fundAccountBalance(accM), amt):null; if(balNoticeM){ setGoalAddAccError((a: any)=>({...a,[g.id]:balNoticeM})); return; } addGoal.mutate({id:g.id,amount:amt,accountId:Number(goalAddAcc[g.id])}); }}>Abonar</button><button type="button" aria-label={`Retirar de la meta ${g.name}`} className={btnGhost} onClick={()=>{setWithdrawGoalId(withdrawGoalId===g.id?null:g.id);setWithdrawGoalAmt("");setWithdrawGoalAcc("");setWithdrawGoalAccError("");}}>Retirar</button></div><div className="mt-2"><Label htmlFor={`goal-add-acc-${g.id}`}>¿De dónde se descuenta?</Label><select id={`goal-add-acc-${g.id}`} aria-label={`Cuenta de donde se descuenta el abono a ${g.name}`} className={inputCls} value={goalAddAcc[g.id]||""} onChange={e=>{setGoalAddAcc({...goalAddAcc,[g.id]:e.target.value});setGoalAddAccError((a: any)=>({...a,[g.id]:""}));}}><option value="">Seleccione la cuenta</option>{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>{(()=>{ const acc=data.accounts.find((a: any)=>a.id===Number(goalAddAcc[g.id])); return acc ? <p className="text-xs text-[var(--dim)] mt-1">Disponible en {acc.name}: {money2(fundAccountBalance(acc))}</p> : null; })()}{(()=>{ const pv = contributionFxPreview(goalAdd[g.id]||"", goalAddAcc[g.id]||""); return pv ? <p className="text-xs text-[var(--dim)] mt-1">{pv}</p> : null; })()}{goalAddAccError[g.id] && <p className="text-sm text-[var(--red)] mt-1">{goalAddAccError[g.id]}</p>}{addGoal.error && <p className="text-sm text-[var(--red)] mt-1">{String(addGoal.error)}</p>}{withdrawGoalId===g.id && goalWithdrawPreviewId!==g.id && (<form className="mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)] space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault(); const amt=Number(withdrawGoalAmt); if(!amt||amt<=0) return; const notice=requiredGoalReturnAccountNotice(withdrawGoalAcc); if(notice){ setWithdrawGoalAccError(notice); return; } setGoalWithdrawPreviewId(g.id);}}><p className="font-display font-bold text-sm">Retirar de {g.name}</p><div><Label htmlFor={`wg-amt-${g.id}`}>Importe ($)</Label><input id={`wg-amt-${g.id}`} autoFocus aria-label={`Importe a retirar de la meta ${g.name}`} type="number" min="0.01" step="0.01" required className={inputCls+" text-lg font-bold"} value={withdrawGoalAmt} onChange={e=>setWithdrawGoalAmt(e.target.value)} /></div><div><Label htmlFor={`wg-acc-${g.id}`}>¿A qué cuenta vuelve?</Label><select id={`wg-acc-${g.id}`} aria-label="Cuenta a la que vuelve el dinero retirado de la meta" className={inputCls} value={withdrawGoalAcc} onChange={e=>{setWithdrawGoalAcc(e.target.value);setWithdrawGoalAccError("");}}><option value="">Seleccione la cuenta</option>{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>{withdrawGoalAccError && <p className="text-sm text-[var(--red)]">{withdrawGoalAccError}</p>}{withdrawGoal.error && <p className="text-sm text-[var(--red)]">{String(withdrawGoal.error)}</p>}<div className="flex gap-2"><button className={btnPrimary+" flex-1"} disabled={withdrawGoal.isPending||!withdrawGoalAmt}>{withdrawGoal.isPending?"Guardando…":"Guardar retiro"}</button><button type="button" className={btnGhost} onClick={()=>setWithdrawGoalId(null)}>Cancelar</button></div></form>)}{goalWithdrawPreviewId===g.id && (<div className="mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)] space-y-2" aria-label={`Revisión del retiro de la meta ${g.name}`}><p className="font-display font-bold text-sm">Revise antes de retirar</p><div className="divide-y divide-[var(--border)]">{[{label:"Meta",val:g.name,changed:false},{label:"Importe a retirar",val:money2(Number(withdrawGoalAmt)||0),changed:false},{label:"Vuelve a la cuenta",val:data.accounts.find((a: any)=>a.id===Number(withdrawGoalAcc))?.name ?? "—",changed:false},{label:"Ahorrado",val:`${money2(g.savedAmount)} → ${money2(g.savedAmount-(Number(withdrawGoalAmt)||0))}`,changed:true}].map(r=>(<div key={r.label} className="py-2 flex justify-between gap-2"><span className="text-sm text-[var(--dim)]">{r.label}</span><span className={`text-sm font-bold text-right ${r.changed?"text-[var(--accent)]":""}`}>{r.val}</span></div>))}</div>{(g.savedAmount-(Number(withdrawGoalAmt)||0))<0 && <p className="text-sm text-[var(--red)]">El retiro deja la meta en negativo.</p>}<div className="flex gap-2"><button type="button" aria-label={`Confirmar el retiro de la meta ${g.name}`} className={btnPrimary+" flex-1"} disabled={withdrawGoal.isPending} onClick={()=>{ withdrawGoal.mutate({id:g.id,amount:Number(withdrawGoalAmt)||0,accountId:Number(withdrawGoalAcc)}); }}>{withdrawGoal.isPending?"Guardando…":"Retirar"}</button><button type="button" aria-label={`Corregir el retiro de la meta ${g.name}`} className={btnGhost} onClick={()=>setGoalWithdrawPreviewId(null)}>Corregir</button></div></div>)}</>}{plan ? <div className="mt-3 rounded-2xl bg-[var(--surface2)] p-3"><p className="font-display font-bold text-sm">Plan de ahorro · {money(plan.monthlyAmount)}/mes · día {plan.dueDay}</p><p className="text-xs text-[var(--dim)] mt-1">Este mes: {money(plan.contributedThisMonth)} de {money(plan.monthlyAmount)} · Esperado hasta hoy: {money(plan.expectedByNow)}</p><div className="h-2 bg-[var(--surface)] rounded-full mt-2"><div className="h-full bg-[var(--gold)] rounded-full" style={{width:`${Math.min(100, plan.monthlyAmount>0? Math.round(plan.contributedThisMonth/plan.monthlyAmount*100):0)}%`}} /></div><p className="text-xs mt-1">{plan.status==="cumplido" ? "Meta cumplida." : plan.atRisk ? <span className="text-[var(--red)] font-semibold">En riesgo: con el ritmo actual se cumpliría después de la fecha.</span> : plan.onTrack ? `Al corriente. Se cumple en ${fmtMonth(plan.projectedDate)}.` : `Atrasado. Se cumple en ${fmtMonth(plan.projectedDate)}.`}</p>{plan.status!=="cumplido" && (plan.monthsByPlan ?? 0)>0 && <p className="text-xs mt-1">Llegas en {plan.monthsByPlan} {(plan.monthsByPlan ?? 0)===1?"mes":"meses"}{g.savedAmount>0 && (plan.monthsFromZero ?? 0)>0 ? ` · Desde cero: ${plan.monthsFromZero} meses` : ""}</p>}{plan.status!=="cumplido" && <p className="text-xs mt-1">Acumulado: {money(pCum)} de {money(plan.expectedByNow)} esperado hasta hoy.</p>}{plan.status!=="cumplido" && pPrior>0 && <p className="text-xs mt-1">Llevas {money(pPrior)} adelantado de meses anteriores.</p>}{plan.status!=="cumplido" && pShort>0 && <p className="text-xs mt-1">Te falta ahorrar este mes: <b className="whitespace-nowrap">{money(pShort)}</b></p>}<button type="button" aria-label={`Revisar ajuste de gastos de ${g.name}`} className={btnGhost+" mt-2 ml-2"} onClick={()=>analyzeAdj.mutate(g.id)}>Revisar ajuste</button>
{data.spendingAdjustments.filter((a: any)=>a.goalId===g.id && a.status==="propuesto").map((a: any)=>(
<div key={a.id} className="mt-3 rounded-2xl border border-[var(--gold)] bg-[var(--surface2)] p-3">
<p className="font-display font-bold text-sm">{a.kind==="recorte" ? "Ajuste de gastos propuesto" : "Sobrante para su meta"} · {fmtMonth(a.month)}</p>
{a.kind==="recorte" ? <>
<p className="text-xs mt-1"><b>{a.overCategoryName}</b> se pasó <b className="whitespace-nowrap text-[var(--red)]">{money(a.overAmount)}</b> de su presupuesto.</p>
{a.cuts.map((c: any)=>(
<div key={c.budgetId??c.name} className="flex items-center gap-2 mt-1"><p className="text-xs flex-1">· {c.name}</p><input aria-label={`Recortar de ${c.name}`} type="number" min="0" className={inputCls+" w-24"} value={adjPropCuts[a.id]?.[c.budgetId??0]??String(c.amount)} onChange={e=>setAdjPropCuts({...adjPropCuts,[a.id]:{...(adjPropCuts[a.id]||{}),[c.budgetId??0]:e.target.value}})} /></div>
))}
<p className="text-xs mt-1">{a.newMonthlyAmount!=null && a.newMonthlyAmount!==plan.monthlyAmount ? `Su aportación cambia a ${money(a.newMonthlyAmount)} al mes.` : "Su aportación a la meta no cambia."}{a.extendedMonths>0 ? ` El plazo se alarga a ${a.extendedMonths} meses.` : ""}</p>
<p className="text-xs mt-1">{a.coversAll ? "Con este ajuste, sus gastos fijos, sus presupuestos y su aportación quedan cubiertos." : "Aun con este ajuste no alcanza para cubrir todo: se propone alargar el plazo de la meta."}</p>
<p className="text-xs mt-1 text-[var(--dim)]">Si no lo acepta, la meta se atrasará. {a.note}</p>
</> : <>
<p className="text-xs mt-1">Este mes gastó menos de lo planeado: sobran <b className="whitespace-nowrap">{money(a.overAmount)}</b> ({a.cuts.map((c: any)=>`${c.name} ${money(c.amount)}`).join(", ")}).</p>
<p className="text-xs mt-1">Puede mover ese sobrante al fondo de la meta para llegar antes. Nada se mueve sin que usted lo acepte.</p>
</>}
<div className="flex gap-2 mt-2">
<button type="button" className={btnPrimary} onClick={()=>acceptAdj.mutate({id:a.id,cuts:a.cuts.filter((c: any)=>c.budgetId!=null).map((c: any)=>({budgetId:c.budgetId as number,amount:Number(adjPropCuts[a.id]?.[c.budgetId as number]??c.amount)||0}))})}>{a.kind==="recorte" ? "Aceptar ajuste" : "Mover a la meta"}</button>
<button type="button" className={btnGhost} onClick={()=>rejectAdj.mutate(a.id)}>Rechazar</button>
</div>
</div>
))}
</div> : <button type="button" aria-label={`Armar plan de ahorro para ${g.name}`} className={btnGhost+" mt-3"} onClick={()=>analyzePlan.mutate({goalId:g.id})}>Armar plan de ahorro</button>}<button aria-label={`Eliminar meta ${g.name}`} className="text-xs underline text-[var(--red)] mt-2" onClick={()=>setConfirmDelGoalId(confirmDelGoalId===g.id?null:g.id)}>Eliminar</button>{confirmDelGoalId===g.id && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="text-xs">¿Está seguro de eliminar esta meta?</p><p className="text-xs text-[var(--dim)] mt-1">«{g.name}» por <b className="whitespace-nowrap">{money2(g.targetAmount)}</b>. Esta acción no se puede deshacer.</p>{(()=>{ const refund=goalRefundPreview(g.id,data.goalPlans,data.fundMovements,data.accounts); if(refund.lines.length>0) return <p className="text-xs mt-1">Se regresan {refund.lines.map(l=>`${money2(l.amount)} a ${l.accountName}`).join(", ")}.{refund.unassigned>0 ? ` Quedan ${money2(refund.unassigned)} sin cuenta asignada en el fondo, que se puede retirar en Fondos.` : ""}</p>; if(refund.unassigned>0) return <p className="text-xs mt-1">Quedan {money2(refund.unassigned)} sin cuenta asignada en el fondo, que se puede retirar en Fondos.</p>; return <p className="text-xs mt-1">No tiene dinero ahorrado que devolver.</p>; })()}<div className="flex gap-2 mt-2"><button type="button" aria-label={`Confirmar la eliminación de la meta ${g.name}`} className={btnPrimary} disabled={delGoal.isPending} onClick={()=>delGoal.mutate(g.id)}>{delGoal.isPending?"Eliminando…":"Eliminar"}</button><button type="button" aria-label="Cancelar la eliminación de la meta" className={btnGhost} onClick={()=>setConfirmDelGoalId(null)}>Cancelar</button></div></div>}</CollapsibleCard>; })}
              {data.goals.length===0 && <div className="text-center"><p className="font-display font-bold text-lg">Sin metas</p><p className="text-sm text-[var(--dim)] mt-1">Cree su primera meta.</p><button type="button" aria-label="+ Agregar meta" className={btnPrimary+" mt-3"} onClick={()=>{setGoalCreateOpen(true); window.setTimeout(()=>focusField("goal-target"),60);}}>+ Agregar meta</button></div>}
            </div>
          </section>
        );
}
