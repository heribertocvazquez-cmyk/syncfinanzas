// PatrimonioView: vista del módulo «Patrimonio» — antes era JSX en
// línea en App.tsx (rama effTab==="patrimonio"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { money2 } from "../../lib/format";
import { Label, btnDanger, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function PatrimonioView({ ctx }: { ctx: any }) {
  const {
  clearPatForm,
  confirmDelPatId,
  data,
  delPat,
  dupPat,
  editingPatId,
  focusField,
  isAdmin,
  patCat,
  patKind,
  patName,
  patOwner,
  patValue,
  s,
  savePat,
  savePatNow,
  setConfirmDelPatId,
  setDupPat,
  setEditingPatId,
  setPatCat,
  setPatKind,
  setPatName,
  setPatOwner,
  setPatValue,
  submitPatForm,
  updatePatModule,
  } = ctx;
  return (
          <section>
            <div className="bg-[var(--accent)] text-[var(--accent-text)] rounded-2xl p-4 sm:p-5 flex flex-wrap gap-6">
              <div><p className="text-sm opacity-80">Patrimonio neto</p><p className="font-display text-2xl font-extrabold whitespace-nowrap">{money2(s.netWorth)}</p></div>
              <div><p className="text-sm opacity-80">Activos ({data.patrimony.filter((p: any)=>p.kind==="asset").length})</p><p className="font-display text-xl font-bold whitespace-nowrap">{money2(s.totalAssets)}</p></div>
              <div><p className="text-sm opacity-80">Pasivos ({data.patrimony.filter((p: any)=>p.kind==="liability").length})</p><p className="font-display text-xl font-bold whitespace-nowrap">{money2(s.totalLiabilities)}</p></div>
                          </div>
            <form className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5 grid md:grid-cols-6 gap-2 items-end mt-3" onSubmit={(e:FormEvent)=>{e.preventDefault();submitPatForm();}}>
              <div><Label htmlFor="pat-name">Nombre</Label><input id="pat-name" aria-label="Nombre de la partida de patrimonio" required className={inputCls} value={patName} onChange={e=>setPatName(e.target.value)} placeholder="Ej. Casa, Auto, Hipoteca" /></div>
              <div><Label htmlFor="pat-kind">Tipo</Label><select id="pat-kind" aria-label="Tipo de partida" className={inputCls} value={patKind} onChange={e=>setPatKind(e.target.value as "asset"|"liability")}><option value="asset">Activo</option><option value="liability">Pasivo</option></select></div>
              <div><Label htmlFor="pat-cat">Categoría</Label><input id="pat-cat" aria-label="Categoría de la partida" className={inputCls} value={patCat} onChange={e=>setPatCat(e.target.value)} placeholder="Inmueble, Vehículo…" /></div>
              <div><Label htmlFor="pat-value">Valor ($)</Label><input id="pat-value" aria-label="Valor de la partida" type="number" min="0" required className={inputCls} value={patValue} onChange={e=>setPatValue(e.target.value)} /></div>
              <div><Label htmlFor="pat-owner">Propietario</Label><input id="pat-owner" aria-label="Propietario de la partida" className={inputCls} value={patOwner} onChange={e=>setPatOwner(e.target.value)} placeholder="Compartido / nombre" /></div>
              {editingPatId!=null ? (<><button className={btnPrimary}>Guardar cambios</button><button type="button" className={btnGhost} onClick={()=>clearPatForm()}>Cancelar</button></>) : (<button className={btnPrimary}>Agregar</button>)}
            </form>
            {dupPat && <div className="mt-3 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]" aria-label={`Aviso de partida duplicada ${dupPat.name}`}><p className="text-xs">Ya existe un bien así. Si se agrega, duplicará el activo.</p><p className="text-xs text-[var(--dim)] mt-1">«{dupPat.name}» · {dupPat.category || "Sin categoría"} por <b className="whitespace-nowrap">{money2(dupPat.value)}</b> ya existe en el hogar.</p><div className="flex gap-2 mt-2"><button type="button" aria-label={`Agregar de todos modos ${dupPat.name}`} className={btnDanger} disabled={savePat.isPending || updatePatModule.isPending} onClick={()=>{ setDupPat(null); savePatNow(); }}>Agregar de todos modos</button><button type="button" aria-label={`Cancelar el agregado de ${dupPat.name}`} className={btnGhost} onClick={()=>setDupPat(null)}>Cancelar</button></div></div>}
            <div className="grid md:grid-cols-2 gap-4 md:gap-6 mt-4 md:mt-6">
              {(["asset","liability"] as const).map(k=>(
                data.patrimony.filter((p: any)=>p.kind===k).length===0 ? (
                <div key={k} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5"><h3 className="font-display font-bold text-lg">{k==="asset"?"Activos":"Pasivos"}</h3>
                  <p className="text-sm text-[var(--dim)] mt-2">Sin {k==="asset"?"activos":"pasivos"} registrados.</p><button type="button" aria-label="Agregar patrimonio" className={btnPrimary+" mt-2"} onClick={()=>focusField("pat-value")}>+ Agregar patrimonio</button>
                  <p className="font-display font-bold mt-2 text-right">Total: <span className="whitespace-nowrap">{money2(k==="asset"?s.totalAssets:s.totalLiabilities)}</span></p>
                </div>
                ) : (
                <CollapsibleCard key={k} title={<h3 className="font-display font-bold text-lg">{k==="asset"?"Activos":"Pasivos"}</h3>} below={<p className="font-display font-bold mt-2 text-right">{data.patrimony.filter((p: any)=>p.kind===k).length} {data.patrimony.filter((p: any)=>p.kind===k).length===1?"partida":"partidas"} · Total: <span className="whitespace-nowrap">{money2(k==="asset"?s.totalAssets:s.totalLiabilities)}</span></p>}>
                  {data.patrimony.filter((p: any)=>p.kind===k).map((p: any)=>{ const canDeletePat=isAdmin || p.createdByProfileId===undefined || (p.createdByProfileId!=null && p.createdByProfileId===data.myProfileId); return <div key={p.id} className="py-2 border-b border-[var(--border)] last:border-0 text-sm"><div className="flex justify-between gap-2"><span>{p.name}<span className="block text-xs text-[var(--dim)]">{p.category}{p.owner?` · ${p.owner}`:""}</span></span><span className="text-right"><b className="whitespace-nowrap">{money2(p.value)}</b><br/><button aria-label={`Editar ${p.name}`} className="text-xs underline" onClick={()=>{ setEditingPatId(p.id); setPatName(p.name); setPatKind(p.kind as "asset"|"liability"); setPatCat(p.category); setPatValue(String(p.value)); setPatOwner(p.owner ?? ""); setDupPat(null); setConfirmDelPatId(null); focusField("pat-name"); }}>Editar</button>{canDeletePat && <><span> · </span><button aria-label={`Eliminar ${p.name}`} className="text-xs underline text-[var(--red)]" onClick={()=>setConfirmDelPatId(confirmDelPatId===p.id?null:p.id)}>Eliminar</button></>}</span></div>{confirmDelPatId===p.id && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="text-xs">¿Está seguro de borrar «{p.name}» ({money2(p.value)})?</p><p className="text-xs text-[var(--dim)] mt-1">Esta acción no se puede deshacer.</p>{delPat.error && <p className="text-xs text-[var(--red)]">{String(delPat.error)}</p>}<div className="flex gap-2 mt-2"><button type="button" aria-label={`Confirmar el borrado de ${p.name}`} className={btnDanger} disabled={delPat.isPending} onClick={()=>delPat.mutate(p.id)}>Borrar</button><button type="button" aria-label={`Cancelar el borrado de ${p.name}`} className={btnGhost} onClick={()=>setConfirmDelPatId(null)}>Cancelar</button></div></div>}</div>; })}
                </CollapsibleCard>
                )
              ))}
            </div>
          </section>
        );
}
