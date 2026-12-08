// CuentasView: vista del módulo «Cuentas» — antes era JSX en
// línea en App.tsx (rama effTab==="cuentas"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { accountSummaryRows } from "../../lib/accountSummary";
import { sumCashCounts } from "../../lib/cardSummaries";
import { CURRENCIES, fxLabel, previewEquivalent } from "../../lib/currency";
import { fmtDate, money, money2 } from "../../lib/format";
import { Label, btnDanger, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function CuentasView({ ctx }: { ctx: any }) {
  const {
  Help,
  TYPE_LABEL,
  accCreateOpen,
  accCurrencyEffective,
  accCurrencyPendingSql,
  accFormName,
  accInit,
  accNotice,
  accRate,
  accSummaryOpen,
  accType,
  accVis,
  accountSummaries,
  ccCounted,
  ccError,
  ccExpanded,
  ccNote,
  ccOpen,
  ccQuery,
  data,
  delAcc,
  deleteAccountPreviewId,
  editingAcc,
  focusField,
  hhCur,
  isAdmin,
  s,
  saveAcc,
  saveCc,
  setAccCreateOpen,
  setAccCurrency,
  setAccFormName,
  setAccInit,
  setAccSummaryOpen,
  setAccType,
  setAccVis,
  setCcCounted,
  setCcError,
  setCcExpanded,
  setCcNote,
  setCcOpen,
  setDeleteAccountPreviewId,
  setEditingAcc,
  setShowAccPreview,
  showAccPreview,
  unassignedFunds,
  } = ctx;
  return (<>
          <section className="space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Cuentas</h2>
              <p className="text-[13px] text-[var(--dim)]">Cuentas con saldo automático y arqueo de cuentas.</p>
            </div>
            {!accCreateOpen ? (
            <button type="button" aria-expanded={accCreateOpen} aria-label="Crear una cuenta nueva" className="flex items-center gap-2 py-1 text-left [touch-action:manipulation]" onClick={()=>setAccCreateOpen(true)}>
              <span aria-hidden="true" className="text-xl leading-none font-bold text-[var(--accent)]">+</span>
              <span className="font-semibold text-sm">Nueva cuenta</span>
            </button>
            ) : (
            <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display font-bold text-lg">{showAccPreview ? (editingAcc?"Revise antes de guardar":"Revise antes de crear") : (editingAcc?"Editar cuenta":"Nueva cuenta")}</h3>
              <button type="button" aria-label="Cerrar el formulario de cuenta" className="text-2xl leading-none font-bold text-[var(--text)] shrink-0 w-11 h-11 flex items-center justify-center [touch-action:manipulation]" onClick={()=>{setAccCreateOpen(false);setEditingAcc(null);setAccCurrency("");setShowAccPreview(false);}}>−</button>
            </div>
            {showAccPreview ? (
              <div className="space-y-2">
                {(()=>{ const orig=editingAcc!=null?data.accounts.find((a: any)=>a.id===editingAcc):undefined; const initVal=Number(accInit)||0; const initFx = accCurrencyEffective!==hhCur && accRate ? fxLabel(initVal, accCurrencyEffective, previewEquivalent(initVal, accRate) ?? initVal, hhCur) : null; const rows=[{label:"Nombre",old:orig?.name,val:accFormName},{label:"Tipo",old:orig?(TYPE_LABEL[orig.type]||orig.type):undefined,val:TYPE_LABEL[accType]},{label:"Visibilidad",old:orig?(orig.visibility==="shared"?"Compartida":"Privada"):undefined,val:accVis==="shared"?"Compartida":"Privada"},{label:"Moneda",old:orig?.currency,val:accCurrencyEffective},{label:"Saldo inicial",old:orig?(fxLabel(orig.initialBalanceOriginal, orig.currency, orig.initialBalance, hhCur) ?? money2(orig.initialBalance)):undefined,val:initFx ?? money2(initVal)}]; return (<div className="divide-y divide-[var(--border)]">{rows.map(r=>{ const changed=r.old!==undefined&&r.old!==r.val; return (<div key={r.label} className={`py-2 flex justify-between gap-2 ${changed?"bg-[var(--surface2)] rounded-lg px-2":""}`}><span className="text-sm text-[var(--dim)]">{r.label}</span><span className={`text-sm font-bold text-right ${changed?"text-[var(--accent)]":""}`}>{changed?`${r.old} → ${r.val}`:r.val}</span></div>); })}</div>); })()}
                <button type="button" className={btnPrimary+" w-full"} disabled={saveAcc.isPending} onClick={()=>saveAcc.mutate()}>{saveAcc.isPending?"Guardando…":editingAcc?"Guardar cambios":"Crear cuenta"}</button>
                <button type="button" className={btnGhost+" w-full"} onClick={()=>setShowAccPreview(false)}>Corregir</button>
                <p className="text-xs text-[var(--dim)]">Si algo no coincide, «Corregir» vuelve al formulario con los datos tal como estaban.</p>
                {saveAcc.error && <p className="text-sm text-[var(--red)]">{String(saveAcc.error)}</p>}
              </div>
            ) : (
            <form className="space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault();setShowAccPreview(true);}}>
              <Help>Se captura una sola vez.</Help>
              <div><Label htmlFor="acc-name">Nombre</Label><input id="acc-name" aria-label="Nombre de la cuenta" required className={inputCls} value={accFormName} onChange={e=>setAccFormName(e.target.value)} placeholder="Ej. Nómina Banorte" /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="acc-type">Tipo</Label><select id="acc-type" aria-label="Tipo de cuenta" className={inputCls} value={accType} onChange={e=>setAccType(e.target.value as typeof accType)}><option value="bank">Bancaria</option><option value="cash">Efectivo</option><option value="credit">Tarjeta de crédito</option><option value="investment">Inversión</option><option value="loan">Préstamo</option></select></div>
                <div><Label htmlFor="acc-vis">Visibilidad</Label><select id="acc-vis" aria-label="Visibilidad de la cuenta" className={inputCls} value={accVis} onChange={e=>setAccVis(e.target.value as "private"|"shared")}><option value="shared">Compartida</option><option value="private">Privada</option></select></div>
              </div>
              <div><Label htmlFor="acc-currency">Moneda de la cuenta</Label><select id="acc-currency" aria-label="Moneda de la cuenta" className={inputCls} value={accCurrencyEffective} onChange={e=>setAccCurrency(e.target.value)}>{CURRENCIES.map(c=><option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}</select></div>
              {accNotice && <p className="text-xs text-[var(--dim)]">{accNotice}</p>}
              {accCurrencyPendingSql && <p className="text-sm text-[var(--red)]">La moneda de la cuenta se guardará cuando se ejecute el SQL pendiente (supabase/exchange-rates.sql).</p>}
              <div><Label htmlFor="acc-init">Saldo inicial ({accCurrencyEffective})</Label><input id="acc-init" aria-label="Saldo inicial" type="number" step="0.01" className={inputCls} value={accInit} onChange={e=>setAccInit(e.target.value)} /></div>
              <button className={btnPrimary+" w-full"}>{editingAcc?"Revisar cambios":"Revisar"}</button>
              {editingAcc && <button type="button" className={btnGhost+" w-full"} onClick={()=>{setEditingAcc(null);setAccCurrency("");setAccCreateOpen(false);}}>Cancelar</button>}
            </form>)}
            </>
            )}
            <div className="divide-y divide-[var(--border)]">
              {data.accounts.map((a: any)=>{ const accSum=accountSummaries.find((x: any)=>x.accountId===a.id); const accMovs=data.movements.filter((m: any)=>!m.isReversed&&m.reversalOfId==null&&(m.accountId===a.id||m.toAccountId===a.id)); const accFx = fxLabel(a.nativeBalance, a.currency, a.balance, hhCur); const accInitFx = fxLabel(a.initialBalanceOriginal, a.currency, a.initialBalance, hhCur); return <div key={a.id} className="py-3"><p className="font-display font-bold text-lg">{a.name}</p><p className="text-xs text-[var(--dim)]">{TYPE_LABEL[a.type]||a.type} · {a.visibility==="shared"?"Compartida":"Privada"} · Inicial {accInitFx ?? money(a.initialBalance)}</p><p className={accFx ? "font-display text-base font-extrabold mt-2" : "font-display text-xl font-extrabold mt-2 whitespace-nowrap"}>{accFx ?? money2(a.balance)}</p><div className="mt-2 flex gap-2"><button aria-label={`Editar cuenta ${a.name}`} className="text-xs underline" onClick={()=>{setShowAccPreview(false);setAccCreateOpen(true);setEditingAcc(a.id);setAccFormName(a.name);setAccType(a.type as typeof accType);setAccVis(a.visibility as "private"|"shared");setAccInit(String(a.initialBalanceOriginal ?? a.initialBalance));setAccCurrency(a.currency ?? hhCur);}}>Editar</button>{deleteAccountPreviewId!==a.id && (<button aria-label={`Eliminar cuenta ${a.name}`} className="text-xs underline text-[var(--red)]" onClick={()=>setDeleteAccountPreviewId(a.id)}>Eliminar</button>)}</div>{deleteAccountPreviewId===a.id && (<div className="mt-3 border border-[var(--gold)] rounded-2xl p-4 bg-[var(--surface2)] space-y-2" aria-label={`Revisión de la eliminación de la cuenta ${a.name}`}><p className="font-display font-bold text-sm">Revise antes de eliminar</p><div className="divide-y divide-[var(--border)]">{[{label:"Cuenta",val:a.name,changed:false},{label:"Saldo actual",val:accFx ?? money2(a.balance),changed:true},{label:"Saldo inicial",val:accInitFx ?? money(a.initialBalance),changed:false},{label:"Movimientos en este mes",val:String(accMovs.length),changed:false}].map(r=>(<div key={r.label} className="py-2 flex justify-between gap-2"><span className="text-sm text-[var(--dim)]">{r.label}</span><span className={`text-sm font-bold text-right ${r.changed?"text-[var(--accent)]":""}`}>{r.val}</span></div>))}</div><p className="text-sm text-[var(--dim)]">{TYPE_LABEL[a.type]||a.type} · {a.visibility==="shared"?"Compartida":"Privada"}</p><p className="text-sm font-semibold">Qué pasa al eliminar:</p><p className="text-sm">La cuenta se elimina y no se puede recuperar.</p><p className="text-sm">Sus movimientos no se borran: quedarán como «Sin cuenta».</p><p className="text-sm">Su saldo de {accFx ?? money2(a.balance)} sale del total del hogar.</p>{data.accounts.length===1 && (<p className="text-sm text-[var(--red)]">Es la única cuenta del hogar: sin cuentas no se podrán guardar gastos nuevos hasta crear otra.</p>)}<div className="flex gap-2"><button type="button" aria-label={`Confirmar la eliminación de la cuenta ${a.name}`} className={btnDanger+" flex-1"} disabled={delAcc.isPending} onClick={()=>delAcc.mutate(a.id)}>{delAcc.isPending?"Eliminando…":"Eliminar"}</button><button type="button" aria-label={`Cancelar la eliminación de la cuenta ${a.name}`} className={btnGhost} onClick={()=>setDeleteAccountPreviewId(null)}>Cancelar</button></div></div>)}{accSum && <><button type="button" aria-label={`Ver resumen de la cuenta ${a.name}`} aria-expanded={accSummaryOpen[a.id] ?? false} className="text-xs underline mt-2" onClick={()=>setAccSummaryOpen((o: any)=>({...o,[a.id]:!(o[a.id] ?? false)}))}>{(accSummaryOpen[a.id] ?? false)?"Ocultar resumen":"Ver resumen"}</button>{(accSummaryOpen[a.id] ?? false) && <div className="mt-2 border-t border-[var(--border)] pt-2 text-sm space-y-1">{accountSummaryRows(accSum).map(r=>(<div key={r.key} className="flex justify-between gap-2"><span className={r.key==="balance"?"font-bold":"text-[var(--dim)]"}>{r.label}</span><b className="whitespace-nowrap">{r.sign<0?"−":""}{money2(r.amount)}</b></div>))}{unassignedFunds>0 && <p className="text-xs text-[var(--dim)]">Las aportaciones sin cuenta ({money(unassignedFunds)} apartado) no se asignan a ninguna cuenta.</p>}</div>}</>}</div>; })}
              {data.accounts.length===0 && <div className="text-center"><p className="font-display font-bold text-lg">Sin cuentas</p><p className="text-sm text-[var(--dim)] mt-1">Cree su primera cuenta.</p><button type="button" aria-label="+ Agregar cuenta" className={btnPrimary+" mt-3"} onClick={()=>{setAccCreateOpen(true); window.setTimeout(()=>focusField("acc-name"),60);}}>+ Agregar cuenta</button></div>}
            </div>
          </section>
          {isAdmin && (
            <div className="mt-6">
              <button type="button" aria-label={ccOpen?"Cerrar el arqueo de cuentas":"Abrir el arqueo de cuentas"} className={btnPrimary} onClick={()=>{ setCcOpen(!ccOpen); setCcError(""); }}>{ccOpen?"Cerrar arqueo":"Arqueo de cuentas"}</button>
              {ccOpen && (()=>{ const useSalary=s.hasSalaryIncome===1; const rows=[{key:"cash",name:"Efectivo",app:useSalary?s.salaryRemaining:s.unassignedNet,detail:useSalary?`Sueldo ${money(s.salaryIncome)} - Gastado ${money(s.salarySpent)} = Restante ${money2(s.salaryRemaining)}`:`En la app: ${money2(s.unassignedNet)}`,note:useSalary?undefined:"Registre el ingreso en Perfiles para comparar con el restante del sueldo."},...data.accounts.map((a: any)=>({key:`acc-${a.id}`,name:a.name,app:a.balance,detail:`En la app: ${money2(a.balance)}`,note:undefined as string|undefined}))]; const countedRows=rows.filter(r=>{const v=ccCounted[r.key]; return v!=null&&v!==""&&Number(v)>=0&&!Number.isNaN(Number(v));}); const totalApp=Math.round(countedRows.reduce((x,r)=>x+r.app,0)*100)/100; const totalCounted=Math.round(countedRows.reduce((x,r)=>x+Number(ccCounted[r.key]),0)*100)/100; const totalDiff=Math.round((totalCounted-totalApp)*100)/100; return (
              <div className="mt-3">
                <h2 className="font-display font-bold text-lg">Arqueo de cuentas</h2>
                <p className="text-sm text-[var(--dim)] mt-1">Anote lo que contó en físico. El renglón de efectivo compara el restante del sueldo con lo contado. El arqueo no cambia los saldos, solo muestra la diferencia para revisarla después.</p>
                <div className="divide-y divide-[var(--border)] mt-2">
                  {rows.map(r=>{ const v=ccCounted[r.key]??""; const n=Number(v); const has=v!==""&&!Number.isNaN(n)&&n>=0; const d=has?Math.round((n-r.app)*100)/100:0; return (
                  <div key={r.key} className="py-2.5 grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_auto_auto_auto] gap-2 items-center">
                    <div><p className="font-semibold text-sm">{r.name}</p><p className="text-xs text-[var(--dim)]">{r.detail}</p>{r.note && <p className="text-xs text-[var(--dim)] mt-0.5">{r.note}</p>}</div>
                    <div><Label htmlFor={`cc-${r.key}`}>Contado ($)</Label><input id={`cc-${r.key}`} aria-label={`Cantidad contada en ${r.name}`} type="number" min="0" step="0.01" className={inputCls+" w-32"} value={v} onChange={e=>setCcCounted({...ccCounted,[r.key]:e.target.value})} placeholder="0.00" /></div>
                    <div className="sm:text-right">{!has ? <span className="text-xs text-[var(--dim)]">Sin contar</span> : d===0 ? <span className="text-xs font-bold text-[var(--green)]">Sin diferencia</span> : <span className={`text-xs font-bold ${d<0?"text-[var(--red)]":"text-[var(--green)]"}`}>{d<0?`Falta ${money2(-d)}`:`Sobra ${money2(d)}`}</span>}</div>
                  </div>); })}
                </div>
                <div className="flex flex-wrap gap-4 text-sm mt-2 pt-2 border-t border-[var(--border)]"><span>En la app: <b className="whitespace-nowrap">{money2(totalApp)}</b></span><span>Contado: <b className="whitespace-nowrap">{money2(totalCounted)}</b></span><span>Diferencia: {countedRows.length===0 ? <b className="text-[var(--dim)]">Sin contar</b> : totalDiff===0 ? <b className="text-[var(--green)]">Sin diferencia</b> : <b className={totalDiff<0?"text-[var(--red)]":"text-[var(--green)]"}>{totalDiff<0?`Falta ${money2(-totalDiff)}`:`Sobra ${money2(totalDiff)}`}</b>}</span></div>
                <div className="mt-3"><Label htmlFor="cc-note">Nota (opcional)</Label><input id="cc-note" aria-label="Nota del arqueo, opcional" className={inputCls} value={ccNote} onChange={e=>setCcNote(e.target.value)} placeholder="Ej. Arqueo de cierre de mes" /></div>
                {ccError && <p className="text-sm text-[var(--red)] mt-2" role="alert">{ccError}</p>}
                <div className="flex gap-2 mt-3"><button type="button" className={btnPrimary} disabled={saveCc.isPending} onClick={()=>saveCc.mutate()}>{saveCc.isPending?"Guardando…":"Guardar arqueo"}</button><button type="button" className={btnGhost} onClick={()=>{ setCcOpen(false); setCcError(""); }}>Cancelar</button></div>
              </div>); })()}
              {ccQuery.isPending ? (
              <div className="mt-3">
                <h3 className="font-display font-bold text-lg">Historial de arqueos</h3>
                <p className="text-sm text-[var(--dim)] mt-2">Cargando arqueos…</p>
              </div>
              ) : ccQuery.error ? (
              <div className="mt-3">
                <h3 className="font-display font-bold text-lg">Historial de arqueos</h3>
                <p className="text-sm text-[var(--red)] mt-2">No se pudieron cargar los arqueos.</p>
              </div>
              ) : !ccQuery.data || ccQuery.data.counts.length===0 ? (
              <div className="mt-3">
                <h3 className="font-display font-bold text-lg">Historial de arqueos</h3>
                <p className="text-sm text-[var(--dim)] mt-2">Sin arqueos guardados todavía.</p>
              </div>
              ) : (
              <CollapsibleCard flat className="mt-3" title={<h3 className="font-display font-bold text-lg">Historial de arqueos</h3>} above={(()=>{ const cs = sumCashCounts(ccQuery.data.counts); return <p className="text-sm text-[var(--dim)] mt-1">{cs.total} {cs.total===1?"arqueo":"arqueos"} · {cs.withDiff} con diferencia{cs.netDiff===0 ? "" : cs.netDiff<0 ? ` · Faltan ${money2(-cs.netDiff)}` : ` · Sobran ${money2(cs.netDiff)}`}</p>; })()}>
                <div className="divide-y divide-[var(--border)] mt-2">
                  {ccQuery.data.counts.map((c: any)=>(
                    <div key={c.id} className="py-3">
                      <div className="flex justify-between gap-2 items-start"><div><p className="font-display font-bold text-sm">Arqueo · {fmtDate(c.createdAt.slice(0,10))}</p><p className="text-xs text-[var(--dim)]">{c.createdByName}{c.note?` · ${c.note}`:""}</p><p className="text-xs text-[var(--dim)] mt-1">En la app {money2(c.totalApp)} · Contado {money2(c.totalCounted)}</p></div><p className={`font-display font-extrabold shrink-0 ${c.totalDiff===0?"text-[var(--green)]":c.totalDiff<0?"text-[var(--red)]":"text-[var(--green)]"}`}>{c.totalDiff===0?"Sin diferencia":c.totalDiff<0?`Falta ${money2(-c.totalDiff)}`:`Sobra ${money2(c.totalDiff)}`}</p></div>
                      <button type="button" aria-label={`Ver detalle del arqueo del ${fmtDate(c.createdAt.slice(0,10))}`} className="text-xs underline mt-2" onClick={()=>setCcExpanded(ccExpanded===c.id?null:c.id)}>{ccExpanded===c.id?"Ocultar detalle":"Ver detalle"}</button>
                      {ccExpanded===c.id && <div className="divide-y divide-[var(--border)] mt-2">{c.lines.map((l: any)=>(<div key={l.accountId??"cash"} className="py-2 flex flex-wrap justify-between gap-2 text-sm"><span>{l.accountName}</span><span className="text-[var(--dim)]">App {money2(l.appBalance)} · Contado {money2(l.countedAmount)} · {l.difference===0?<b className="text-[var(--green)]">Sin diferencia</b>:l.difference<0?<b className="whitespace-nowrap text-[var(--red)]">Falta {money2(-l.difference)}</b>:<b className="whitespace-nowrap text-[var(--green)]">Sobra {money2(l.difference)}</b>}</span></div>))}</div>}
                    </div>
                  ))}</div>
              </CollapsibleCard>
              )}
            </div>
          )}
        </>);
}
