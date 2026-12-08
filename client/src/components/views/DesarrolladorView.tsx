// DesarrolladorView: vista del módulo «Desarrollador» — antes era JSX en
// línea en App.tsx (rama effTab==="desarrollador"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { CollapsibleCard } from "../CollapsibleCard";
import { FeedbackReviewList } from "../FeedbackReview";
import { fmtDate } from "../../lib/format";
import { usageActionLabel, usageModuleLabel } from "../../lib/usageLog";
export default function DesarrolladorView({ ctx }: { ctx: any }) {
  const {
  appUsersQuery,
  data,
  devFeedbackOpen,
  devUsageOpen,
  devUsersOpen,
  fbQuery,
  fbSaveError,
  markOpinionNotifRead,
  setDevFeedbackOpen,
  setDevUsageOpen,
  setDevUsersOpen,
  setFbSaveError,
  setFbStatus,
  setUsageDetailUser,
  usageDetailUser,
  usageQuery,
  } = ctx;
  return (
          <section className="max-w-2xl space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Desarrollador</h2>
              <p className="text-[13px] text-[var(--dim)]">Herramientas del dueño de la app: opiniones de los testers y registro de usuarios.</p>
            </div>
            <div className="divide-y divide-[var(--border)]">
            <CollapsibleCard flat
              open={devFeedbackOpen}
              onToggle={()=>setDevFeedbackOpen((v: any)=>!v)}
              toggleLabel="las opiniones de los testers"
              title={<span><span className="font-display font-bold text-lg">Opiniones de testers</span><span className="block text-xs text-[var(--dim)] mt-0.5">{fbQuery.data ? `${fbQuery.data.feedback.length} opinion${fbQuery.data.feedback.length===1?"":"es"}` : "Opiniones enviadas desde el formulario público."}</span></span>}
            >
                <p className="text-xs text-[var(--dim)] mt-2">Solo las ve el dueño de la app.</p>
                {fbQuery.isPending ? <p className="text-sm text-[var(--dim)] mt-2">Cargando opiniones…</p>
                : fbQuery.error ? <p className="text-sm text-[var(--red)] mt-2">No se pudieron cargar las opiniones.</p>
                : !fbQuery.data || fbQuery.data.feedback.length===0 ? <p className="text-sm text-[var(--dim)] mt-2">Sin opiniones todavía. Cuando un tester envíe la suya, aparecerá aquí.</p>
                : <FeedbackReviewList items={fbQuery.data.feedback} busy={setFbStatus.isPending} onSave={(v)=>{ setFbSaveError(null); setFbStatus.mutate({ ...v, householdId: data!.household!.id }); }} saveError={fbSaveError} onOpen={()=>markOpinionNotifRead.mutate()} />}
            </CollapsibleCard>
            <CollapsibleCard flat
              open={devUsersOpen}
              onToggle={()=>setDevUsersOpen((v: any)=>!v)}
              toggleLabel="los usuarios de la app"
              title={<span><span className="font-display font-bold text-lg">Usuarios de la app</span><span className="block text-xs text-[var(--dim)] mt-0.5">{appUsersQuery.data ? `${appUsersQuery.data.total} usuario${appUsersQuery.data.total===1?"":"s"} han entrado` : "Quiénes han entrado a la app."}</span></span>}
            >
                <p className="text-xs text-[var(--dim)] mt-2">Solo lo ve el dueño de la app.</p>
                {appUsersQuery.isPending ? <p className="text-sm text-[var(--dim)] mt-2">Cargando usuarios…</p>
                : appUsersQuery.error ? <p className="text-sm text-[var(--red)] mt-2">No se pudieron cargar los usuarios.</p>
                : !appUsersQuery.data || appUsersQuery.data.total===0 ? <p className="text-sm text-[var(--dim)] mt-2">Sin usuarios todavía.</p>
                : <>
                  <p className="text-sm mt-2"><b>{appUsersQuery.data.total}</b> {appUsersQuery.data.total===1?"usuario ha entrado":"usuarios han entrado"} a la app.</p>
                  <div className="divide-y divide-[var(--border)] mt-2">
                    {appUsersQuery.data.users.map((u: any)=>(
                      <div key={u.id} className="py-2.5 text-sm">
                        <div className="flex justify-between gap-2"><b>{u.name || u.email || "Usuario"}</b><span className="text-xs text-[var(--dim)] shrink-0">{u.lastSignInAt?`Último acceso: ${fmtDate(u.lastSignInAt.slice(0,10))}`:"Sin accesos registrados"}</span></div>
                        {u.email && <p className="text-xs text-[var(--dim)]">{u.email}</p>}
                        <p className="text-xs text-[var(--dim)]">Registro: {fmtDate(u.createdAt.slice(0,10))}</p>
                      </div>
                    ))}
                  </div>
                </>}
            </CollapsibleCard>
            <CollapsibleCard flat
              open={devUsageOpen}
              onToggle={()=>setDevUsageOpen((v: any)=>!v)}
              toggleLabel="la analítica de uso"
              title={<span><span className="font-display font-bold text-lg">Analítica de uso</span><span className="block text-xs text-[var(--dim)] mt-0.5">Qué módulos y botones usan los testers durante la prueba.</span></span>}
            >
                <p className="text-xs text-[var(--dim)] mt-2">Solo la ve el dueño de la app. Solo se registran el módulo y el botón; no se guardan importes, conceptos, cuentas ni comprobantes.</p>
                {usageQuery.isPending ? <p className="text-sm text-[var(--dim)] mt-2">Cargando analítica…</p>
                : usageQuery.error ? <p className="text-sm text-[var(--red)] mt-2">No se pudo cargar la analítica.</p>
                : !usageQuery.data || usageQuery.data.tableMissing ? <p className="text-sm text-[var(--dim)] mt-2">Aún sin datos: falta correr supabase/add-usage-events.sql en casa. La app sigue funcionando igual.</p>
                : usageQuery.data.totals.length===0 ? <p className="text-sm text-[var(--dim)] mt-2">Sin eventos todavía. Cuando un tester entre a un módulo o guarde algo, aparecerá aquí.</p>
                : <>
                  <p className="text-sm font-bold mt-3">Botones más usados (todos)</p>
                  <div className="mt-1">
                    {usageQuery.data.totals.filter((t: any)=>t.action!=="ver_modulo").map((t: any)=>(
                      <div key={t.action} className="flex items-center gap-2 py-1 text-sm">
                        <span className="min-w-0 flex-1">{usageActionLabel(t.action)}</span>
                        <span className="shrink-0 h-2 rounded-full" style={{width: Math.max(8, Math.round(120*t.count/usageQuery.data!.totals.filter((x: any)=>x.action!=="ver_modulo").reduce((m: any,x: any)=>Math.max(m,x.count),1))), backgroundColor:"#00C2B5"}} />
                        <b className="shrink-0" style={{color:"#00C2B5"}}>{t.count}</b>
                      </div>
                    ))}
                  </div>
                  <p className="text-sm font-bold mt-4">Por usuario</p>
                  <div className="divide-y divide-[var(--border)] mt-1">
                    {usageQuery.data.users.map((u: any)=>{
                      const au=appUsersQuery.data?.users.find((x: any)=>x.id===u.userId);
                      const open=!!usageDetailUser[u.userId];
                      const evs=usageQuery.data!.events.filter((e: any)=>e.userId===u.userId).slice(0,20);
                      return (
                      <div key={u.userId} className="py-2.5 text-sm">
                        <div className="flex justify-between gap-2"><b>{au?.name || au?.email || "Usuario"}</b><span className="text-xs text-[var(--dim)] shrink-0">{u.total} evento{u.total===1?"":"s"}</span></div>
                        {au?.email && <p className="text-xs text-[var(--dim)]">{au.email}</p>}
                        <p className="text-xs text-[var(--dim)]">Módulos: {u.modules.map((m: any)=>`${usageModuleLabel(m.module)} ${m.count}`).join(" · ") || "—"}</p>
                        <p className="text-xs text-[var(--dim)]">Botones: {u.actions.filter((a: any)=>a.action!=="ver_modulo").map((a: any)=>`${usageActionLabel(a.action)} ${a.count}`).join(" · ") || "—"}</p>
                        <button type="button" className="text-xs font-bold mt-1" style={{color:"#00C2B5"}} aria-label={open?`Cerrar el detalle de ${au?.name || "este usuario"}`:`Ver el detalle de ${au?.name || "este usuario"}`} onClick={()=>setUsageDetailUser((prev: any)=>({...prev,[u.userId]:!prev[u.userId]}))}>{open?"Cerrar detalle":"Ver detalle"}</button>
                        {open && <div className="mt-1">
                          {evs.length===0 ? <p className="text-xs text-[var(--dim)]">Sin eventos.</p> : evs.map((e: any,i: any)=>(
                            <p key={i} className="text-xs py-0.5"><span className="text-[var(--dim)]">{fmtDate(e.createdAt.slice(0,10))} {e.createdAt.slice(11,16)}</span> · {usageModuleLabel(e.module)} · {usageActionLabel(e.action)}</p>
                          ))}
                        </div>}
                      </div>);
                    })}
                  </div>
                  <p className="text-xs text-[var(--dim)] mt-3">Se borra al terminar el piloto.</p>
                </>}
            </CollapsibleCard>
            </div>
          </section>
        );
}
