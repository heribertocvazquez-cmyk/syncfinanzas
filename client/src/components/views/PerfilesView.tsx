// PerfilesView: vista del módulo «Perfiles» — antes era JSX en
// línea en App.tsx (rama effTab==="perfiles"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { api } from "../../api";
import { CollapsibleCard } from "../CollapsibleCard";
import { GenericHouseholdInvite } from "../GenericHouseholdInvite";
import { HouseholdCode } from "../HouseholdCode";
import { JoinHouseholdByCode } from "../JoinHouseholdByCode";
import { JoinRequestRow } from "../JoinRequestRow";
import { invitationCounts } from "../../lib/cardSummaries";
import { money } from "../../lib/format";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function PerfilesView({ ctx }: { ctx: any }) {
  const {
  Help,
  acceptFirst,
  acceptLast,
  confirmDelInvId,
  confirmDeleteProfId,
  copiedLink,
  copyLink,
  createInv,
  data,
  delInv,
  delProf,
  editProfId,
  editProfLast,
  editProfName,
  fullName,
  hh,
  hhInvResult,
  invEmail2,
  invName2,
  inviteMessage,
  isAdmin,
  me,
  meEarly,
  myEmail,
  pickProfile,
  profCreateOpen,
  profEmail,
  profFixed,
  profIncome,
  profKind,
  profLast,
  profName,
  profType,
  resendInv,
  respondInv2,
  respondJoinReq,
  saveProf,
  saveProfEdit,
  setAcceptFirst,
  setAcceptLast,
  setConfirmDelInvId,
  setConfirmDeleteProfId,
  setEditProfId,
  setEditProfLast,
  setEditProfName,
  setInvEmail2,
  setInvName2,
  setProfCreateOpen,
  setProfEmail,
  setProfFixed,
  setProfIncome,
  setProfKind,
  setProfLast,
  setProfName,
  setProfType,
  } = ctx;
  return (
          <section className="space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Perfiles</h2>
              <p className="text-[13px] text-[var(--dim)]">Personas del hogar.</p>
            </div>
            <div className="grid md:grid-cols-[320px_1fr] gap-4 md:gap-6 items-start">
            <div style={{gridColumn:"1 / -1"}} className="bg-[var(--accent)] text-[var(--accent-text)] rounded-2xl p-4 sm:p-5 flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-[200px]"><p className="font-display font-bold text-lg">Perfil en uso</p><p className="text-xs opacity-80">Lo que ve en este dispositivo.</p></div>
              <select aria-label="Perfil actual en este dispositivo" className="rounded-xl bg-[var(--surface)] text-[var(--text)] px-3 py-2.5 font-semibold" value={me?me.id:""} onChange={e=>pickProfile(Number(e.target.value))}>
                {data.profiles.map((x: any)=><option key={x.id} value={x.id}>{fullName(x)} — {x.role==="admin"?"Administrador":"Integrante"}</option>)}
              </select>
              <span className="text-sm font-bold">{isAdmin?"Ve todo lo compartido.":"Ve lo compartido y sus privados."}</span>
            </div>
            {!profCreateOpen ? (
            <button type="button" aria-expanded={profCreateOpen} aria-label="Agregar una persona nueva" className="flex items-center gap-2 py-1 text-left [touch-action:manipulation]" onClick={()=>setProfCreateOpen(true)}>
              <span aria-hidden="true" className="text-xl leading-none font-bold text-[var(--accent)]">+</span>
              <span className="font-semibold text-sm">Nueva persona</span>
            </button>
            ) : (
            <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display font-bold text-lg">Agregar persona</h3>
              <button type="button" aria-label="Cerrar el formulario de nueva persona" className="text-2xl leading-none font-bold text-[var(--text)] shrink-0 w-11 h-11 flex items-center justify-center [touch-action:manipulation]" onClick={()=>setProfCreateOpen(false)}>−</button>
            </div>
            <form className="space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault();saveProf.mutate();}}>
              <div className="grid grid-cols-2 gap-2"><div><Label htmlFor="prof-name">Nombre</Label><input id="prof-name" aria-label="Nombre de la persona" required className={inputCls} value={profName} onChange={e=>setProfName(e.target.value)} /></div><div><Label htmlFor="prof-last">Apellido</Label><input id="prof-last" aria-label="Apellido de la persona" className={inputCls} value={profLast} onChange={e=>setProfLast(e.target.value)} /></div></div>
              <p className="text-xs text-[var(--dim)]">El nombre no se toma del correo.</p>
              <div><Label htmlFor="prof-kind">Tipo de perfil</Label><select id="prof-kind" aria-label="Tipo de perfil" className={inputCls} value={profKind} onChange={e=>setProfKind(e.target.value as "adult"|"dependent")}><option value="adult">Adulto</option><option value="dependent">Dependiente</option></select></div>
              {profKind==="dependent" && <div><Label htmlFor="prof-type">Relación</Label><select id="prof-type" aria-label="Relación del dependiente" className={inputCls} value={profType} onChange={e=>setProfType(e.target.value)}><option>Hijo/a menor</option><option>Hijo/a adulto</option><option>Padre/Madre</option><option>Otro dependiente</option></select></div>}
              {profKind==="adult" && <>
                <div><Label htmlFor="prof-email">Correo (para invitar)</Label><input id="prof-email" aria-label="Correo de la persona" type="email" className={inputCls} value={profEmail} onChange={e=>setProfEmail(e.target.value)} placeholder="pareja@correo.com" /></div>
                <div className="grid grid-cols-2 gap-2">
                  <div><Label htmlFor="prof-income">Ingreso neto mensual ($)</Label><input id="prof-income" aria-label="Ingreso neto mensual" type="number" min="0" className={inputCls} value={profIncome} onChange={e=>setProfIncome(e.target.value)} /></div>
                  <div><Label htmlFor="prof-fixed">Compromisos fijos ($)</Label><input id="prof-fixed" aria-label="Compromisos fijos mensuales" type="number" min="0" className={inputCls} value={profFixed} onChange={e=>setProfFixed(e.target.value)} /></div>
                </div>
                <Help><b>Capacidad</b> = ingreso − compromisos.</Help>
              </>}
              <button className={btnPrimary+" w-full"}>Agregar persona</button>
            </form>
            </>
            )}
            <div className="space-y-6">
              <div className="divide-y divide-[var(--border)]">
              {data.profiles.map((p: any)=>(
                <div key={p.id} className="py-3">
                  <p className="font-display font-bold text-lg">{fullName(p)} <span className="text-xs font-normal bg-[var(--surface2)] rounded-full px-2 py-0.5">{p.kind==="adult"?"Adulto":`Dependiente · ${p.dependentType||""}`}</span> <span className={`text-xs font-bold rounded-full px-2 py-0.5 ${p.role==="admin"?"bg-[var(--gold)] text-[#13262E]":"bg-[var(--surface2)]"}`}>{p.role==="admin"?"Administrador del hogar":"Integrante"}</span></p>
                  {p.kind==="adult" ? <p className="text-sm text-[var(--dim)]">Ingreso {money(p.monthlyIncome)} · Compromisos {money(p.fixedCommitments)} · <b className="text-[var(--text)] whitespace-nowrap">Capacidad {money(p.capacity)}</b>{p.email?` · ${p.email}`:""}</p> : <p className="text-sm text-[var(--dim)]">No aporta ni vota.</p>}
                  <div className="flex gap-3 mt-1">
                    <button aria-label={`Editar nombre de ${fullName(p)}`} className="text-xs underline" onClick={()=>{setEditProfId(p.id);setEditProfName(p.name);setEditProfLast(p.lastName||"");}}>Editar nombre</button>
                    {isAdmin && <button aria-label={`Eliminar perfil de ${fullName(p)}`} className="text-xs underline text-[var(--red)]" onClick={()=>setConfirmDeleteProfId(confirmDeleteProfId===p.id?null:p.id)}>Eliminar</button>}
                  </div>
                  {editProfId===p.id && <span className="flex gap-1 mt-2"><input aria-label="Editar nombre" className={inputCls+" w-28"} value={editProfName} onChange={e=>setEditProfName(e.target.value)} /><input aria-label="Editar apellido" className={inputCls+" w-28"} value={editProfLast} onChange={e=>setEditProfLast(e.target.value)} /><button aria-label="Guardar nombre editado" className={btnPrimary} onClick={()=>saveProfEdit.mutate()}>Guardar</button></span>}
                  {isAdmin && confirmDeleteProfId===p.id && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="text-xs">¿Está seguro de eliminar este perfil?</p><p className="text-xs text-[var(--dim)] mt-1">«{fullName(p)}». Esta acción no se puede deshacer.</p><div className="flex gap-2 mt-2"><button type="button" aria-label={`Confirmar la eliminación del perfil ${fullName(p)}`} className={btnPrimary} disabled={delProf.isPending} onClick={()=>delProf.mutate(p.id)}>{delProf.isPending?"Eliminando…":"Eliminar"}</button><button type="button" aria-label="Cancelar la eliminación del perfil" className={btnGhost} onClick={()=>setConfirmDeleteProfId(null)}>Cancelar</button></div></div>}
                </div>
              ))}
              </div>
              {data.profiles.length===0 && <div className="text-center"><p className="font-display font-bold text-lg">Sin perfiles</p><p className="text-sm text-[var(--dim)] mt-1">Agregue a los adultos del hogar.</p></div>}
              {data.invitations.length===0 ? (
              <div>
                <h3 className="font-display font-bold text-lg">Invitaciones al hogar</h3>
                <p className="text-sm text-[var(--dim)] mt-1">Enlace directo, un solo uso, 7 días.</p>
                {isAdmin ? <div className="flex flex-wrap gap-2 mt-3"><input aria-label="Correo del invitado" type="email" placeholder="correo@ejemplo.com" className={inputCls+" flex-1 min-w-[180px]"} value={invEmail2} onChange={e=>setInvEmail2(e.target.value)} /><input aria-label="Nombre del invitado opcional" placeholder="Nombre (opcional, lo confirma él/ella)" className={inputCls+" flex-1 min-w-[160px]"} value={invName2} onChange={e=>setInvName2(e.target.value)} /><button aria-label="Enviar invitación al hogar" className={btnPrimary} onClick={()=>createInv.mutate()} disabled={!invEmail2 || createInv.isPending}>Invitar</button></div> : <p className="text-sm mt-2">Solo el administrador envía invitaciones.</p>}
                {createInv.isSuccess && <p className="text-sm text-[var(--green)] mt-2">{(createInv.data as {reused?:boolean})?.reused?"Se reutilizó la invitación pendiente.":"Invitación pendiente."}</p>}
                {hhInvResult && (
                  <div className="text-sm space-y-2 mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)]">
                    <p className="font-bold">Enlace de invitación listo{hhInvResult.emailSent?" · también se envió el correo.":""}</p>
                    <p className="break-all bg-[var(--surface)] border border-[var(--border)] rounded-xl p-2 text-xs">{hhInvResult.inviteUrl}</p>
                    <div className="flex gap-2 flex-wrap">
                      <button type="button" className={btnPrimary+" flex-1"} onClick={()=>copyLink(inviteMessage(hhInvResult.inviteUrl))}>{copiedLink===inviteMessage(hhInvResult.inviteUrl)?"Invitación copiada":"Copiar invitación"}</button>
                      <a className={btnGhost+" flex-1 flex items-center justify-center text-center"} href={`https://wa.me/?text=${encodeURIComponent(inviteMessage(hhInvResult.inviteUrl))}`} target="_blank" rel="noreferrer">Compartir por WhatsApp</a>
                    </div>
                    {!hhInvResult.emailConfigured && <p className="text-xs text-[var(--dim)]">El correo no está configurado; comparta el enlace por WhatsApp.</p>}
                  </div>
                )}
                {createInv.error && <p className="text-sm text-[var(--red)] mt-2">{String(createInv.error)}</p>}
                <GenericHouseholdInvite householdId={hh.id} householdName={hh.name} isAdmin={isAdmin} api={api} copyLink={copyLink} copiedLink={copiedLink} />
                <HouseholdCode householdId={hh.id} householdName={hh.name} isAdmin={isAdmin} api={api} copyLink={copyLink} copiedLink={copiedLink} />
                <div className="divide-y divide-[var(--border)] mt-2">
                  <p className="text-sm text-[var(--dim)] py-2">Sin invitaciones registradas.</p>
                </div>
              </div>
              ) : (
              <CollapsibleCard
                flat
                title={<h3 className="font-display font-bold text-lg">Invitaciones al hogar</h3>}
                above={<>
                <p className="text-sm text-[var(--dim)] mt-1">Enlace directo, un solo uso, 7 días.</p>
                {isAdmin ? <div className="flex flex-wrap gap-2 mt-3"><input aria-label="Correo del invitado" type="email" placeholder="correo@ejemplo.com" className={inputCls+" flex-1 min-w-[180px]"} value={invEmail2} onChange={e=>setInvEmail2(e.target.value)} /><input aria-label="Nombre del invitado opcional" placeholder="Nombre (opcional, lo confirma él/ella)" className={inputCls+" flex-1 min-w-[160px]"} value={invName2} onChange={e=>setInvName2(e.target.value)} /><button aria-label="Enviar invitación al hogar" className={btnPrimary} onClick={()=>createInv.mutate()} disabled={!invEmail2 || createInv.isPending}>Invitar</button></div> : <p className="text-sm mt-2">Solo el administrador envía invitaciones.</p>}
                {createInv.isSuccess && <p className="text-sm text-[var(--green)] mt-2">{(createInv.data as {reused?:boolean})?.reused?"Se reutilizó la invitación pendiente.":"Invitación pendiente."}</p>}
                {hhInvResult && (
                  <div className="text-sm space-y-2 mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)]">
                    <p className="font-bold">Enlace de invitación listo{hhInvResult.emailSent?" · también se envió el correo.":""}</p>
                    <p className="break-all bg-[var(--surface)] border border-[var(--border)] rounded-xl p-2 text-xs">{hhInvResult.inviteUrl}</p>
                    <div className="flex gap-2 flex-wrap">
                      <button type="button" className={btnPrimary+" flex-1"} onClick={()=>copyLink(inviteMessage(hhInvResult.inviteUrl))}>{copiedLink===inviteMessage(hhInvResult.inviteUrl)?"Invitación copiada":"Copiar invitación"}</button>
                      <a className={btnGhost+" flex-1 flex items-center justify-center text-center"} href={`https://wa.me/?text=${encodeURIComponent(inviteMessage(hhInvResult.inviteUrl))}`} target="_blank" rel="noreferrer">Compartir por WhatsApp</a>
                    </div>
                    {!hhInvResult.emailConfigured && <p className="text-xs text-[var(--dim)]">El correo no está configurado; comparta el enlace por WhatsApp.</p>}
                  </div>
                )}
                {createInv.error && <p className="text-sm text-[var(--red)] mt-2">{String(createInv.error)}</p>}
                <GenericHouseholdInvite householdId={hh.id} householdName={hh.name} isAdmin={isAdmin} api={api} copyLink={copyLink} copiedLink={copiedLink} />
                <HouseholdCode householdId={hh.id} householdName={hh.name} isAdmin={isAdmin} api={api} copyLink={copyLink} copiedLink={copiedLink} />
                <p className="text-sm text-[var(--dim)] mt-1">{data.invitations.length} {data.invitations.length===1?"invitación":"invitaciones"} · {invitationCounts(data.invitations).pending} pendientes{data.invitations.filter((i: any)=>i.requested&&i.status==="pending").length>0 && <> · {data.invitations.filter((i: any)=>i.requested&&i.status==="pending").length} solicitudes</>}</p>
                </>}
              >
                <div className="divide-y divide-[var(--border)] mt-2">
                  {data.invitations.map((iv: any)=>(
                    iv.requested ? (
                      <JoinRequestRow key={iv.id} inv={iv} isAdmin={isAdmin} busy={respondJoinReq.isPending} householdName={hh.name} onRespond={(id,accept)=>respondJoinReq.mutate({id,accept})} onDelete={(id)=>delInv.mutate(id)} />
                    ) : (
                    <div key={iv.id} className="py-2.5 text-sm">
                      <div className="flex justify-between gap-2 flex-wrap"><span><b>{iv.email}</b>{iv.invitedName?` · ${iv.invitedName}`:""}</span><span className={`text-xs font-bold rounded-full px-2 py-0.5 ${iv.status==="accepted"?"bg-green-100 text-green-800":iv.status==="rejected"?"bg-red-100 text-red-800":"bg-[var(--surface2)]"}`}>{iv.status==="accepted"?"Aceptada":iv.status==="rejected"?"Rechazada":"Pendiente"}</span></div>
                      {iv.status==="pending" && <div className="mt-2 space-y-2">{(()=>{ const isInvitee = myEmail.trim().toLowerCase() !== "" && iv.email.trim().toLowerCase() === myEmail.trim().toLowerCase(); return isInvitee ? (<><div className="grid grid-cols-2 gap-2"><input aria-label={`Nombre de quien acepta ${iv.email}`} placeholder="Su nombre" className={inputCls} value={acceptFirst[iv.id]||iv.invitedName||""} onChange={e=>setAcceptFirst({...acceptFirst,[iv.id]:e.target.value})} /><input aria-label={`Apellido de quien acepta ${iv.email}`} placeholder="Su apellido" className={inputCls} value={acceptLast[iv.id]||""} onChange={e=>setAcceptLast({...acceptLast,[iv.id]:e.target.value})} /></div><div className="flex gap-2 flex-wrap"><button aria-label={`Aceptar invitación de ${iv.email}`} className={btnPrimary} onClick={()=>respondInv2.mutate({id:iv.id,accept:true})}>Aceptar y entrar</button><button aria-label={`Rechazar invitación de ${iv.email}`} className={btnGhost} onClick={()=>respondInv2.mutate({id:iv.id,accept:false})}>Rechazar</button>{isAdmin && <><button aria-label={`Reenviar invitación a ${iv.email}`} className="text-xs underline font-bold" onClick={()=>resendInv.mutate({kind:"household",invitationId:iv.id})} disabled={resendInv.isPending}>{resendInv.isPending?"Reenviando…":"Reenviar invitación"}</button><button aria-label={`Borrar invitación de ${iv.email}`} className="text-xs underline text-[var(--red)]" onClick={()=>setConfirmDelInvId(confirmDelInvId===iv.id?null:iv.id)}>Borrar</button></>}</div></>) : (<><p className="text-sm">Invitación enviada a {iv.invitedName?`${iv.invitedName} (${iv.email})`:iv.email} — pendiente de aceptar.</p>{isAdmin && <div className="flex gap-2 flex-wrap"><button aria-label={`Reenviar invitación a ${iv.email}`} className="text-xs underline font-bold" onClick={()=>resendInv.mutate({kind:"household",invitationId:iv.id})} disabled={resendInv.isPending}>{resendInv.isPending?"Reenviando…":"Reenviar invitación"}</button><button aria-label={`Borrar invitación de ${iv.email}`} className="text-xs underline text-[var(--red)]" onClick={()=>setConfirmDelInvId(confirmDelInvId===iv.id?null:iv.id)}>Borrar</button></div>}</>); })()}{confirmDelInvId===iv.id && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="text-xs">¿Está seguro de eliminar esta invitación?</p><p className="text-xs text-[var(--dim)] mt-1">El enlace dejará de funcionar. Esta acción no se puede deshacer.</p><div className="flex gap-2 mt-2"><button type="button" aria-label={`Confirmar la eliminación de la invitación de ${iv.email}`} className={btnPrimary} disabled={delInv.isPending} onClick={()=>delInv.mutate(iv.id)}>{delInv.isPending?"Eliminando…":"Eliminar"}</button><button type="button" aria-label="Cancelar la eliminación de la invitación" className={btnGhost} onClick={()=>setConfirmDelInvId(null)}>Cancelar</button></div></div>}</div>}
                    </div>
                    )
                  ))}
                </div>
              </CollapsibleCard>
              )}
              <JoinHouseholdByCode api={api} defaultFirstName={meEarly?.name ?? ""} defaultLastName={meEarly?.lastName ?? ""} />
              <div><h3 className="font-display font-bold text-lg">Fecha de corte del hogar: día {hh.cutoffDay}</h3><p className="text-sm text-[var(--dim)] mt-1">El mes se consulta por calendario; la fecha de corte está en Hogar.</p></div>
            </div>
            </div>
          </section>
        );
}
