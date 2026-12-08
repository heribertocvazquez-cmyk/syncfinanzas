// HogarView: vista del módulo «Hogar» — antes era JSX en
// línea en App.tsx (rama effTab==="hogar"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { CurrencyPicker } from "../CurrencyPicker";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
import { APP_VERSION } from "../../version";
import type { HouseholdCurrency } from "../../lib/currency";
export default function HogarView({ ctx }: { ctx: any }) {
  const {
  activityOpen,
  checkUpdatesManually,
  data,
  editCurrency,
  editName,
  fullName,
  hh,
  isAdmin,
  quickGuideOpen,
  resetAll,
  resetStep,
  resetWord,
  saveHh,
  setActivityOpen,
  setEditApproval,
  setEditContrib,
  setEditCurrency,
  setEditCutoff,
  setEditMode,
  setEditName,
  setEditThreshold,
  setQuickGuideOpen,
  setResetStep,
  setResetWord,
  setUpdatesOpen,
  updateCheckMsg,
  updateChecking,
  updatesOpen,
  } = ctx;
  return (
          <section className="max-w-2xl space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Hogar</h2>
              <p className="text-[13px] text-[var(--dim)]">Nombre, modo y reglas.</p>
            </div>
            <div className="divide-y divide-[var(--border)]">
            <form className="space-y-3" onSubmit={(e:FormEvent)=>{e.preventDefault();saveHh.mutate();}}>
              <h2 className="font-display font-bold text-lg">Hogar y ajustes</h2>
              <p className="text-sm text-[var(--dim)]">Cambie las reglas cuando quiera.</p>
              <div><Label htmlFor="edit-name">Nombre del hogar</Label><input id="edit-name" aria-label="Nombre del hogar editable" className={inputCls} defaultValue={hh.name} value={editName||undefined} placeholder={hh.name} onChange={e=>setEditName(e.target.value)} /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="edit-cutoff">Día de corte</Label><input id="edit-cutoff" aria-label="Día de corte editable" type="number" min="1" max="28" className={inputCls} defaultValue={hh.cutoffDay} onChange={e=>{setEditCutoff(e.target.value);}} /></div>
                <div><Label htmlFor="edit-threshold">Umbral de aprobación ($)</Label><input id="edit-threshold" aria-label="Umbral de aprobación editable" type="number" min="0" className={inputCls} defaultValue={hh.approvalThreshold} onChange={e=>setEditThreshold(e.target.value)} /></div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="edit-mode">Modo del espacio</Label><select id="edit-mode" aria-label="Modo Personal o Familiar editable" className={inputCls} defaultValue={hh.mode} onChange={e=>setEditMode(e.target.value as "personal"|"familiar")}><option value="familiar">Familiar</option><option value="personal">Personal</option></select></div>
                <div><Label htmlFor="edit-contrib">Regla de aportación</Label><select id="edit-contrib" aria-label="Regla de aportación editable" className={inputCls} defaultValue={hh.contributionRule} onChange={e=>setEditContrib(e.target.value as "equal"|"proportional")}><option value="equal">Partes iguales</option><option value="proportional">Proporcional al ingreso</option></select></div>
                <div><Label htmlFor="edit-approval">Regla de aprobación</Label><select id="edit-approval" aria-label="Regla de aprobación editable" className={inputCls} defaultValue={hh.approvalRule} onChange={e=>setEditApproval(e.target.value as "unanimous"|"majority")}><option value="unanimous">Unánime</option><option value="majority">Mayoría</option></select></div>
              </div>
              <div><Label htmlFor="moneda-hogar">Moneda del hogar</Label><CurrencyPicker value={editCurrency||(hh.currency as HouseholdCurrency)||"MXN"} onChange={setEditCurrency} disabled={!isAdmin} /><p className="text-xs text-[var(--dim)] mt-1">Todo el hogar queda en esta moneda.</p><p className="text-xs text-[var(--dim)]">Si el hogar ya tiene movimientos, cambiar la moneda solo cambia el símbolo. Los importes guardados no se convierten.</p></div>
              {!isAdmin && <p className="text-sm text-[var(--red)]">Solo el administrador cambia las reglas.</p>}
              <button className={btnPrimary} disabled={saveHh.isPending || !isAdmin} onClick={()=>{ if(!editName) setEditName(hh.name); }}>{saveHh.isPending?"Guardando…":"Guardar reglas"}</button>
              {saveHh.isSuccess && <p className="text-sm text-[var(--green)]">Reglas guardadas.</p>}
            </form>
            <CollapsibleCard flat
              toggleLabel="los miembros del hogar"
              title={<h3 className="font-display font-bold text-lg">Miembros del hogar ({data.profiles.length})</h3>}
            >
              {data.profiles.map((p: any)=><p key={p.id} className="text-sm py-1.5 border-b border-[var(--border)] last:border-0">{fullName(p)} · {p.role==="admin"?"Administrador del hogar":"Integrante"} · {p.kind==="adult"?"Adulto":"Dependiente"}{p.email?` · ${p.email}`:""}</p>)}
              <p className="text-xs text-[var(--dim)] mt-2">Invite en Perfiles → Invitaciones.</p>
            </CollapsibleCard>

            <CollapsibleCard flat
              open={activityOpen}
              onToggle={()=>setActivityOpen((v: any)=>!v)}
              toggleLabel="el registro de actividad reciente"
              title={<span><span className="font-display font-bold text-lg">Registro de actividad reciente</span><span className="block text-xs text-[var(--dim)] mt-0.5">Últimas 30 · {data.activity.length} registrada{data.activity.length===1?"":"s"}</span></span>}
            >
              {data.activity.length===0 ? <p className="text-sm text-[var(--dim)] mt-2">Aún no hay operaciones registradas.</p> : <div className="divide-y divide-[var(--border)] mt-2">
                {data.activity.map((a: any)=><div key={a.id} className="py-2 text-sm"><p><b>{a.action}</b>{a.detail?` — ${a.detail}`:""}</p><p className="text-xs text-[var(--dim)]">{new Date(a.createdAt).toLocaleString("es-MX",{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"})}</p></div>)}
              </div>}
            </CollapsibleCard>
            <CollapsibleCard flat
              open={quickGuideOpen}
              onToggle={()=>setQuickGuideOpen((v: any)=>!v)}
              toggleLabel="la guía rápida"
              title={<span className="font-display font-bold text-lg">Guía rápida</span>}
              above={<p className="text-sm text-[var(--dim)] mt-1">5 pasos</p>}
            >
              <ol className="list-decimal ml-5 text-sm space-y-1.5 mt-2 text-[var(--dim)]">
                <li>Cree sus cuentas en <b>Cuentas</b>, con el saldo actual.</li>
                <li>Agregue a su pareja en <b>Perfiles</b>.</li>
                <li>Registre ingresos y gastos en <b>Movimientos</b>.</li>
                <li>Cree los <b>Presupuestos</b> del mes.</li>
                <li>Aparte en <b>Fondos</b>, defina una <b>Meta</b> y registre su <b>Patrimonio</b>.</li>
              </ol>
            </CollapsibleCard>
            <CollapsibleCard flat
              open={updatesOpen}
              onToggle={()=>setUpdatesOpen((v: any)=>!v)}
              toggleLabel="las actualizaciones de la aplicación"
              title={<span><span className="font-display font-bold text-lg">Actualizaciones de la aplicación</span><span className="block text-xs text-[var(--dim)] mt-0.5">Versión: {APP_VERSION}</span></span>}
            >
              <p className="text-sm text-[var(--dim)] mt-2">Al actualizar no se cierra su sesión ni se borran sus datos.</p>
              <button type="button" className={btnGhost+" mt-2"} disabled={updateChecking} onClick={()=>{ void checkUpdatesManually(); }}>{updateChecking?"Revisando…":"Buscar actualizaciones"}</button>
              {updateCheckMsg && <p className="text-sm mt-2" role="status">{updateCheckMsg}</p>}
            </CollapsibleCard>
            <div className="pt-1">
              <button type="button" aria-label="Reiniciar la aplicación y borrar todos los datos" onClick={()=>{ setResetStep(1); setResetWord(""); }} className="text-xs text-[var(--dim)] underline">Reiniciar la aplicación</button>
              {resetStep>0 && (
                <div className="mt-2 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5 space-y-3" role="dialog" aria-label="Confirmación para reiniciar la aplicación">
                  <p className="text-xs font-bold text-[var(--dim)]">Pregunta {resetStep} de 3</p>
                  {resetStep===1 && (
                    <>
                      <p className="text-sm">Se borrará todo de forma permanente: movimientos, cuentas, presupuestos, fondos, metas, acuerdos, patrimonio, tandas, invitaciones, perfiles, categorías y fotos, incluido su hogar. ¿Desea continuar?</p>
                      <div className="flex gap-2">
                        <button type="button" className={btnPrimary} onClick={()=>setResetStep(2)}>Sí, entiendo</button>
                        <button type="button" className={btnGhost} onClick={()=>setResetStep(0)}>Cancelar</button>
                      </div>
                    </>
                  )}
                  {resetStep===2 && (
                    <>
                      <p className="text-sm">Su hogar tiene {data.tandas.length} tanda(s) y {data.profiles.length} persona(s). Al reiniciar también se borrarán y no se podrán recuperar. ¿Está seguro?</p>
                      <div className="flex gap-2">
                        <button type="button" className={btnPrimary} onClick={()=>setResetStep(3)}>Sí, estoy seguro</button>
                        <button type="button" className={btnGhost} onClick={()=>setResetStep(0)}>Cancelar</button>
                      </div>
                    </>
                  )}
                  {resetStep===3 && (
                    <>
                      <p className="text-sm">Última confirmación. Para borrar todo, escriba REINICIAR.</p>
                      <div>
                        <Label htmlFor="reset-word">Escriba REINICIAR</Label>
                        <input id="reset-word" aria-label="Escriba REINICIAR para confirmar el reinicio" className={inputCls} value={resetWord} onChange={e=>setResetWord(e.target.value)} placeholder="REINICIAR" autoComplete="off" />
                      </div>
                      {resetAll.error && <p className="text-sm text-[var(--red)]">{String(resetAll.error)}</p>}
                      <div className="flex gap-2 flex-wrap">
                        <button type="button" aria-label="Confirmar: sí, borrar todo y reiniciar la aplicación" className="rounded-full border border-[var(--border)] px-5 py-2.5 text-sm font-bold disabled:opacity-50" disabled={resetWord.trim().toUpperCase()!=="REINICIAR" || resetAll.isPending} onClick={()=>resetAll.mutate()}>{resetAll.isPending?"Reiniciando…":"Sí, borrar todo"}</button>
                        <button type="button" aria-label="Cancelar el reinicio de la aplicación" className={btnGhost} onClick={()=>{ setResetStep(0); setResetWord(""); }}>Cancelar</button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
            </div>
          </section>
        );
}
