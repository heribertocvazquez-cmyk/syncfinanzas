// FondosView: vista del módulo «Fondos» — antes era JSX en
// línea en App.tsx (rama effTab==="fondos"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { fmtDate, money, money2 } from "../../lib/format";
import { fundNeedPerMonth } from "../../lib/goalMonth";
import { contributionBalanceNotice, requiredGoalAccountNotice, requiredGoalReturnAccountNotice } from "../../lib/movementsList";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function FondosView({ ctx }: { ctx: any }) {
  const {
  Help,
  accOptionLabel,
  confirmDelFundId,
  contributionFxPreview,
  data,
  delFund,
  fundAcc,
  fundAccError,
  fundAccountBalance,
  fundAmt,
  fundCardOpen,
  fundCreateError,
  fundCreateOpen,
  fundDate,
  fundDatePendingSql,
  fundEditDate,
  fundEditDatePendingSql,
  fundEditError,
  fundEditId,
  fundEditTarget,
  fundImpPendingSql,
  fundImportance,
  fundMode,
  fundMove,
  fundMoveWarn,
  fundName,
  fundTarget,
  fundTargetDateError,
  fundTargetWarning,
  fundWithdrawPreviewId,
  impEditFundId,
  importanceLabel,
  minFundTargetDate,
  renderFundImpEditor,
  renderFundPlan,
  saveFund,
  setConfirmDelFundId,
  setFundAcc,
  setFundAccError,
  setFundAmt,
  setFundCardOpen,
  setFundCreateError,
  setFundCreateOpen,
  setFundDate,
  setFundDetailId,
  setFundEditDate,
  setFundEditDatePendingSql,
  setFundEditError,
  setFundEditId,
  setFundEditTarget,
  setFundImportance,
  setFundMode,
  setFundMoveWarn,
  setFundName,
  setFundTarget,
  setFundWithdrawPreviewId,
  setImpEditFundId,
  setImpEditFundValue,
  updateFund,
  } = ctx;
  return (
          <section className="space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Fondos</h2>
              <p className="text-[13px] text-[var(--dim)]">Apartados en sus cuentas.</p>
            </div>
            {!fundCreateOpen ? (
            <button type="button" aria-expanded={fundCreateOpen} aria-label="Crear un fondo nuevo" className="flex items-center gap-2 py-1 text-left [touch-action:manipulation]" onClick={()=>setFundCreateOpen(true)}>
              <span aria-hidden="true" className="text-xl leading-none font-bold text-[var(--accent)]">+</span>
              <span className="font-semibold text-sm">Nuevo fondo</span>
            </button>
            ) : (
            <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display font-bold text-lg">Nuevo fondo</h3>
              <button type="button" aria-label="Cerrar el formulario de nuevo fondo" className="text-2xl leading-none font-bold text-[var(--text)] shrink-0 w-11 h-11 flex items-center justify-center [touch-action:manipulation]" onClick={()=>setFundCreateOpen(false)}>−</button>
            </div>
            <form className="mt-2 flex flex-wrap gap-2 items-end" onSubmit={(e:FormEvent)=>{e.preventDefault(); const t=fundTarget?Number(fundTarget):null; if(t!==null && !(t>0)){ setFundCreateError("Coloque un importe mayor a 0 para poder guardar."); return; } const de=fundTargetDateError(fundDate); if(de){ setFundCreateError(de); return; } setFundCreateError(""); saveFund.mutate();}}>
              <div className="flex-1 min-w-[180px]"><Label htmlFor="fund-name">Nombre del fondo</Label><input id="fund-name" aria-label="Nombre del fondo" required className={inputCls} value={fundName} onChange={e=>setFundName(e.target.value)} placeholder="Ej. Fondo de emergencia" /></div>
              <div><Label htmlFor="fund-target">Meta ($, opcional)</Label><input id="fund-target" aria-label="Meta del fondo" type="number" min="0" className={inputCls} value={fundTarget} onChange={e=>{setFundTarget(e.target.value);setFundCreateError("");}} /></div>
              <div><Label htmlFor="fund-date">Fecha límite (opcional)</Label><input id="fund-date" aria-label="Fecha límite del fondo" type="date" min={minFundTargetDate()} className={inputCls} value={fundDate} onChange={e=>{setFundDate(e.target.value);setFundCreateError("");}} /></div>
              <div><Label htmlFor="fund-importance">Importancia (1 a 5)</Label><select id="fund-importance" aria-label="Importancia del fondo, de 1 a 5" className={inputCls} value={fundImportance} onChange={e=>setFundImportance(e.target.value)}>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} — {importanceLabel(n)}</option>)}</select></div>
              <button className={btnPrimary}>Crear fondo</button>
            </form>
            {fundDatePendingSql && <p className="text-sm text-[var(--red)] mt-2">La fecha límite se guardará cuando se ejecute el SQL pendiente (supabase/add-funds-target-date.sql).</p>}
            {fundImpPendingSql && <p className="text-sm text-[var(--red)] mt-2">La importancia se guardará cuando se ejecute el SQL pendiente (supabase/add-funds-importance.sql).</p>}
            {fundCreateError && <p className="text-sm text-[var(--red)] mt-2">{fundCreateError}</p>}
            {saveFund.error && <p className="text-sm text-[var(--red)] mt-2">{String(saveFund.error)}</p>}
            </>
            )}
            <div><Help>El dinero sigue en su cuenta; no cuenta como disponible.</Help></div>
            <div className="grid sm:grid-cols-2 gap-4 md:gap-6">
              {data.funds.map((f: any)=>{ const mode=fundMode[f.id]??"contribution"; const accErr=fundAccError[f.id]||""; return <CollapsibleCard key={f.id} flat title={<h2 className="font-display font-bold text-lg">{f.name}</h2>} above={<><p className="font-display text-xl font-extrabold mt-1 whitespace-nowrap">{money2(f.balance)}</p>{f.targetAmount && <p className="text-xs text-[var(--dim)]">Meta {money(f.targetAmount)} · {Math.min(100,Math.round(f.balance/f.targetAmount*100))}%</p>}{f.targetDate && <p className="text-xs text-[var(--dim)] mt-1">Meta {fmtDate(f.targetDate)}{(()=>{const need=fundNeedPerMonth(f); return need!==null && need>0 ? ` · faltan ${money(need)}/mes` : "";})()}</p>}</>} open={fundCardOpen[f.id] ?? false} onToggle={()=>{ const wasOpen=fundCardOpen[f.id] ?? false; setFundCardOpen((o: any)=>({...o,[f.id]:!wasOpen})); if(wasOpen && impEditFundId===f.id) setImpEditFundId(null); }} toggleLabel={`fondo ${f.name}`}><p className="text-sm mt-2"><span className="font-semibold">★ {f.importance ?? 3} de 5</span><button type="button" aria-label={`Cambiar la importancia de ${f.name}`} className="text-xs underline font-bold ml-1" onClick={()=>{setImpEditFundId(impEditFundId===f.id?null:f.id); setImpEditFundValue(String(f.importance ?? 3));}}>Cambiar</button><button type="button" aria-label={`Editar el fondo ${f.name}`} className="text-xs underline font-bold ml-2" onClick={()=>{setFundEditId(fundEditId===f.id?null:f.id); setFundEditTarget(f.targetAmount!=null?String(f.targetAmount):""); setFundEditDate(f.targetDate ?? ""); setFundEditDatePendingSql(false); setFundEditError("");}}>Editar</button><button type="button" aria-label={`Ver el detalle del fondo ${f.name}`} className="text-xs underline font-bold ml-2" onClick={()=>setFundDetailId(f.id)}>Ver el detalle</button></p>{impEditFundId===f.id && renderFundImpEditor(f)}{fundEditId===f.id && (<form className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)] space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault(); const t=fundEditTarget?Number(fundEditTarget):null; if(t!==null && !(t>0)){ setFundEditError("Coloque un importe mayor a 0 para poder guardar."); return; } const de=fundTargetDateError(fundEditDate); if(de){ setFundEditError(de); return; } setFundEditError(""); updateFund.mutate({id:f.id,targetAmount:t,targetDate:fundEditDate});}}><div><Label htmlFor={`fund-edit-target-${f.id}`}>Meta ($, opcional)</Label><input id={`fund-edit-target-${f.id}`} aria-label={`Meta del fondo ${f.name}`} type="number" min="0" step="0.01" className={inputCls} value={fundEditTarget} onChange={e=>{setFundEditTarget(e.target.value);setFundEditError("");}} /></div><div><Label htmlFor={`fund-edit-date-${f.id}`}>Fecha límite (opcional)</Label><input id={`fund-edit-date-${f.id}`} aria-label={`Fecha límite del fondo ${f.name}`} type="date" min={minFundTargetDate()} className={inputCls} value={fundEditDate} onChange={e=>{setFundEditDate(e.target.value);setFundEditError("");}} /></div>{fundEditDatePendingSql && <p className="text-xs text-[var(--red)]">La fecha límite se guardará cuando se ejecute el SQL pendiente (supabase/add-funds-target-date.sql).</p>}{fundEditError && <p className="text-xs text-[var(--red)]">{fundEditError}</p>}{updateFund.error && <p className="text-xs text-[var(--red)]">{String(updateFund.error)}</p>}<div className="flex gap-2"><button type="submit" aria-label={`Guardar los cambios del fondo ${f.name}`} className={btnPrimary} disabled={updateFund.isPending}>{updateFund.isPending?"Guardando…":"Guardar"}</button><button type="button" aria-label="Cancelar la edición del fondo" className={btnGhost} onClick={()=>setFundEditId(null)}>Cancelar</button></div></form>)}{renderFundPlan(f, (amt: any, accId: any) => { setFundMode({ ...fundMode, [f.id]: "contribution" }); setFundAmt({ ...fundAmt, [f.id]: String(amt) }); setFundAcc({ ...fundAcc, [f.id]: accId != null ? String(accId) : "" }); setFundAccError((a: any) => ({ ...a, [f.id]: "" })); })}<div className="flex gap-2 mt-3"><button type="button" aria-label={`Aportar a ${f.name}`} aria-pressed={mode==="contribution"} className={mode==="contribution"?btnPrimary:btnGhost} onClick={()=>{setFundMode({...fundMode,[f.id]:"contribution"});setFundAccError((a: any)=>({...a,[f.id]:""}));}}>Aportar</button><button type="button" aria-label={`Retirar de ${f.name}`} aria-pressed={mode==="withdrawal"} className={mode==="withdrawal"?btnPrimary:btnGhost} onClick={()=>{setFundMode({...fundMode,[f.id]:"withdrawal"});setFundAccError((a: any)=>({...a,[f.id]:""}));}}>Retirar</button></div><div className="mt-2"><Label htmlFor={`fund-amt-${f.id}`}>Importe ($)</Label><input id={`fund-amt-${f.id}`} aria-label={`Monto para ${f.name}`} type="number" min="0" placeholder="$ Monto" className={inputCls} value={fundAmt[f.id]||""} onChange={e=>{setFundAmt({...fundAmt,[f.id]:e.target.value});setFundMoveWarn((w: any)=>({...w,[f.id]:""}));}} /></div><div className="mt-2"><Label htmlFor={`fund-acc-${f.id}`}>{mode==="withdrawal"?"¿A qué cuenta vuelve?":"¿De dónde se descuenta?"}</Label><select id={`fund-acc-${f.id}`} aria-label={mode==="withdrawal"?`Cuenta a la que vuelve el dinero de ${f.name}`:`Cuenta de donde se descuenta el aporte a ${f.name}`} className={inputCls} value={fundAcc[f.id]||""} onChange={e=>{setFundAcc({...fundAcc,[f.id]:e.target.value});setFundAccError((a: any)=>({...a,[f.id]:""}));setFundMoveWarn((w: any)=>({...w,[f.id]:""}));}}><option value="">Seleccione la cuenta</option>{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>{(()=>{ const acc=mode==="contribution" ? data.accounts.find((a: any)=>a.id===Number(fundAcc[f.id])) : null; return acc ? <p className="text-xs text-[var(--dim)] mt-1">Disponible en {acc.name}: {money2(fundAccountBalance(acc))}</p> : null; })()}{(()=>{ const pv = mode==="contribution" ? contributionFxPreview(fundAmt[f.id]||"", fundAcc[f.id]||"") : null; return pv ? <p className="text-xs text-[var(--dim)] mt-1">{pv}</p> : null; })()}{(()=>{ const w = mode==="contribution" ? fundTargetWarning(f, Number(fundAmt[f.id])||0) : ""; return w ? <p className="text-xs text-[var(--gold-text)] mt-1">{w}</p> : null; })()}{accErr && <p className="text-sm text-[var(--red)] mt-1">{accErr}</p>}{fundMove.error && <p className="text-sm text-[var(--red)] mt-1">{String(fundMove.error)}</p>}{fundMoveWarn[f.id] && <p className="text-sm text-[var(--gold-text)] mt-1">{fundMoveWarn[f.id]}</p>}<div className="mt-3"><button aria-label={`Guardar movimiento de ${f.name}`} className={btnPrimary} disabled={fundMove.isPending} onClick={()=>{ const amt=Number(fundAmt[f.id])||0; if(amt<=0) return; const notice=mode==="withdrawal"?requiredGoalReturnAccountNotice(fundAcc[f.id]):requiredGoalAccountNotice(fundAcc[f.id]); if(notice){ setFundAccError((a: any)=>({...a,[f.id]:notice})); return; } const acc=data.accounts.find((a: any)=>a.id===Number(fundAcc[f.id])); const balNoticeF=mode==="contribution" && acc ? contributionBalanceNotice(fundAccountBalance(acc), amt) : null; if(balNoticeF){ setFundAccError((a: any)=>({...a,[f.id]:balNoticeF})); return; } if(mode==="withdrawal" && amt > f.balance){ setFundAccError((a: any)=>({...a,[f.id]:"No puede retirar más del saldo del fondo."})); return; } if(mode==="withdrawal"){ setFundWithdrawPreviewId(f.id); } else { fundMove.mutate({fundId:f.id,type:mode,amount:amt,accountId:Number(fundAcc[f.id])}); } }}>{fundMove.isPending?"Guardando…":"Guardar"}</button></div>{fundWithdrawPreviewId===f.id && (<div className="mt-3 border border-[var(--gold)] rounded-2xl p-4 bg-[var(--surface2)] space-y-2" aria-label={`Revisión del retiro de ${f.name}`}><p className="font-display font-bold text-sm">Revise antes de retirar</p><div className="divide-y divide-[var(--border)]">{[{label:"Fondo",val:f.name,changed:false},{label:"Importe a retirar",val:money2(Number(fundAmt[f.id])||0),changed:false},{label:"Vuelve a la cuenta",val:data.accounts.find((a: any)=>a.id===Number(fundAcc[f.id]))?.name ?? "—",changed:false},{label:"Saldo del fondo",val:`${money2(f.balance)} → ${money2(f.balance-(Number(fundAmt[f.id])||0))}`,changed:true}].map(r=>(<div key={r.label} className="py-2 flex justify-between gap-2"><span className="text-sm text-[var(--dim)]">{r.label}</span><span className={`text-sm font-bold text-right ${r.changed?"text-[var(--accent)]":""}`}>{r.val}</span></div>))}</div>{(f.balance-(Number(fundAmt[f.id])||0))<0 && <p className="text-sm text-[var(--red)]">El retiro deja el fondo en negativo.</p>}<div className="flex gap-2"><button type="button" aria-label={`Confirmar el retiro de ${f.name}`} className={btnPrimary+" flex-1"} disabled={fundMove.isPending || (Number(fundAmt[f.id])||0) > f.balance} onClick={()=>{ fundMove.mutate({fundId:f.id,type:"withdrawal",amount:Number(fundAmt[f.id])||0,accountId:Number(fundAcc[f.id])}); }}>{fundMove.isPending?"Guardando…":"Retirar"}</button><button type="button" aria-label={`Corregir el retiro de ${f.name}`} className={btnGhost} onClick={()=>setFundWithdrawPreviewId(null)}>Corregir</button></div></div>)}<button aria-label={`Eliminar fondo ${f.name}`} className="text-xs underline text-[var(--red)] mt-2" onClick={()=>setConfirmDelFundId(confirmDelFundId===f.id?null:f.id)}>Eliminar fondo</button>{confirmDelFundId===f.id && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="text-xs">¿Está seguro de eliminar este fondo?</p><p className="text-xs text-[var(--dim)] mt-1">«{f.name}» por <b className="whitespace-nowrap">{money2(f.balance)}</b>. Esta acción no se puede deshacer.</p><div className="flex gap-2 mt-2"><button type="button" aria-label={`Confirmar la eliminación del fondo ${f.name}`} className={btnPrimary} disabled={delFund.isPending} onClick={()=>delFund.mutate(f.id)}>{delFund.isPending?"Eliminando…":"Eliminar"}</button><button type="button" aria-label="Cancelar la eliminación del fondo" className={btnGhost} onClick={()=>setConfirmDelFundId(null)}>Cancelar</button></div></div>}</CollapsibleCard>; })}
              {data.funds.length===0 && <div className="text-center"><p className="font-display font-bold text-lg">Sin fondos</p><p className="text-sm text-[var(--dim)] mt-1">Cree el fondo de emergencia.</p></div>}
            </div>
          </section>
        );
}
