// CategoriasView: vista del módulo «Categorías» — antes era JSX en
// línea en App.tsx (rama effTab==="categorias"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
// M28 (2026-12-09): editar (solo el nombre) y archivar categorías.
// Archivar es isActive=0: la categoría sale de los selectores y de la
// lista, su historial se conserva, y se restaura desde «Archivadas».
// Solo el admin edita y archiva (el candado vive en el servidor).
import type { FormEvent } from "react";
import { CollapsibleCard } from "../CollapsibleCard";
import { categoryCounts } from "../../lib/cardSummaries";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function CategoriasView({ ctx }: { ctx: any }) {
  const {
  Help,
  addSub,
  archiveCat,
  archiveCatMut,
  archiveCount,
  catFormName,
  catFormOpen,
  catKind,
  catSubs,
  data,
  delRule,
  editCat,
  editCatName,
  editingCatId,
  isAdmin,
  newSubByCat,
  openCats,
  removeSub,
  restoreCatMut,
  ruleCat,
  ruleKeyword,
  rules,
  rulesQuery,
  saveCat,
  saveRule,
  setArchiveCat,
  setCatFormName,
  setCatFormOpen,
  setCatKind,
  setCatSubs,
  setEditCatName,
  setEditingCatId,
  setNewSubByCat,
  setOpenCats,
  setRuleCat,
  setRuleKeyword,
  } = ctx;
  const activeCats = data.categories.filter((c: any)=>c.isActive!==0);
  const archivedCats = data.categories.filter((c: any)=>c.isActive===0);
  const isTanda = (c: any)=>c.kind==="expense" && c.name.trim().toLowerCase()==="tanda";
  return (
          <section className="max-w-2xl space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Categorías</h2>
              <p className="text-[13px] text-[var(--dim)]">Categorías y subcategorías.</p>
            </div>
            <div>
              {!catFormOpen ? (
              <button type="button" aria-expanded={catFormOpen} aria-label="Crear una categoría nueva" className="flex items-center gap-2 py-1 text-left [touch-action:manipulation]" onClick={()=>setCatFormOpen(true)}>
                <span aria-hidden="true" className="text-xl leading-none font-bold text-[var(--accent)]">+</span>
                <span className="font-semibold text-sm">Nueva categoría</span>
              </button>
              ) : (
              <>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-display font-bold text-lg">Nueva categoría</h3>
                <button type="button" aria-label="Cerrar el formulario de nueva categoría" className="text-2xl leading-none font-bold text-[var(--text)] shrink-0 w-11 h-11 flex items-center justify-center [touch-action:manipulation]" onClick={()=>setCatFormOpen(false)}>−</button>
              </div>
              <form className="mt-2 space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault();saveCat.mutate();}}>
                <div><Label htmlFor="cat-name">Nueva categoría</Label><input id="cat-name" aria-label="Nombre de la nueva categoría" required className={inputCls} value={catFormName} onChange={e=>setCatFormName(e.target.value)} /></div>
                <div><Label htmlFor="cat-kind">Tipo</Label><select id="cat-kind" aria-label="Tipo de categoría" className={inputCls} value={catKind} onChange={e=>setCatKind(e.target.value as "income"|"expense")}><option value="expense">Gasto</option><option value="income">Ingreso</option></select></div>
                <div><Label htmlFor="cat-subs">Subcategorías (coma)</Label><input id="cat-subs" aria-label="Subcategorías separadas por coma" className={inputCls} value={catSubs} onChange={e=>setCatSubs(e.target.value)} placeholder="Súper, Mercado, Tienda" /></div>
                <button className={btnPrimary+" w-full"}>Crear categoría</button>
              </form>
              </>
              )}
            </div>
            <div><Help>La × quita una subcategoría agregada. Las iniciales no se pueden borrar.</Help></div>
            <div className="divide-y divide-[var(--border)]">
              {(["income","expense"] as const).map(k=>(
                activeCats.filter((c: any)=>c.kind===k).length===0 ? (
                <div key={k} className="py-2.5"><h3 className="font-display font-bold text-lg">{k==="income"?`Ingresos (${activeCats.filter((c: any)=>c.kind==="income").length})`:`Gastos (${activeCats.filter((c: any)=>c.kind==="expense").length})`}</h3>
                </div>
                ) : (
                <CollapsibleCard key={k} flat title={<h3 className="font-display font-bold text-lg">{k==="income"?`Ingresos (${activeCats.filter((c: any)=>c.kind==="income").length})`:`Gastos (${activeCats.filter((c: any)=>c.kind==="expense").length})`}</h3>} above={<p className="text-sm text-[var(--dim)] mt-1">{categoryCounts(activeCats,k).subCount} subcategorías</p>}>
                  {activeCats.filter((c: any)=>c.kind===k).map((c: any)=>{ const catOpen=openCats[c.id] ?? false; return (
                  <div key={c.id} className="border-b border-[var(--border)] last:border-0">
                    <button type="button" aria-expanded={catOpen} aria-label={`Ver subcategorías de ${c.name}`} className="flex w-full items-center gap-2 py-1.5 text-left [touch-action:manipulation]" onClick={()=>setOpenCats((o: any)=>({...o,[c.id]:!catOpen}))}>
                      <span className="min-w-0 flex-1 text-sm font-semibold">{c.name} {c.isSystem===1 && <span className="text-xs text-[var(--dim)] font-normal">· del sistema</span>}</span>
                      <span className="text-xs text-[var(--dim)] shrink-0">{c.subcategories.length} {c.subcategories.length===1?"subcategoría":"subcategorías"}</span>
                      <span aria-hidden="true" className={`text-lg leading-none transition-transform shrink-0 ${catOpen ? "rotate-90 text-[var(--accent)]" : "text-[var(--dim)]"}`}>›</span>
                    </button>
                    {catOpen && (<div className="pb-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {c.subcategories.map((sb: any)=>{ const isSeed=(c.seedSubcategories||[]).some((s: any)=>s.toLowerCase()===sb.toLowerCase()); return <span key={sb} className="inline-flex items-center gap-1 bg-[var(--surface2)] rounded-full pl-2.5 pr-1 py-1 text-xs font-semibold">{sb}{!isSeed && <button type="button" aria-label={`Eliminar subcategoría ${sb} de ${c.name}`} className="w-5 h-5 rounded-full bg-[var(--surface)] border border-[var(--border)] leading-none" onClick={()=>removeSub.mutate({categoryId:c.id,name:sb})}>×</button>}</span>; })}
                      {c.subcategories.length===0 && <span className="text-xs text-[var(--dim)]">Sin subcategorías</span>}
                    </div>
                    <div className="flex gap-2 mt-2"><input aria-label={`Nueva subcategoría para ${c.name}`} placeholder="Nueva subcategoría…" className={inputCls} value={newSubByCat[c.id]||""} onChange={e=>setNewSubByCat({...newSubByCat,[c.id]:e.target.value})} /><button type="button" aria-label={`Agregar subcategoría a ${c.name}`} className={btnGhost} disabled={!(newSubByCat[c.id]||"").trim() || addSub.isPending} onClick={()=>addSub.mutate({categoryId:c.id,name:(newSubByCat[c.id]||"").trim()},{onSuccess:()=>setNewSubByCat((p: any)=>({...p,[c.id]:""}))})}>Agregar</button></div>
                    {isAdmin && (<div className="flex gap-3 mt-2">
                      <button type="button" aria-label={`Editar la categoría ${c.name}`} className="text-xs underline" onClick={()=>{setEditingCatId(c.id);setEditCatName(c.name);setArchiveCat(null);}}>Editar</button>
                      {!isTanda(c) && <button type="button" aria-label={`Archivar la categoría ${c.name}`} className="text-xs underline text-[var(--red)]" disabled={archiveCount.isPending} onClick={()=>archiveCount.mutate({id:c.id,name:c.name,kind:c.kind,subcategories:c.subcategories})}>Archivar</button>}
                    </div>)}
                    {editingCatId===c.id && (<span className="flex gap-1 mt-2"><input aria-label="Editar nombre de la categoría" className={inputCls+" flex-1"} value={editCatName} onChange={e=>setEditCatName(e.target.value)} /><button type="button" aria-label="Guardar nombre editado" className={btnPrimary} disabled={editCat.isPending || !editCatName.trim()} onClick={()=>editCat.mutate({id:c.id,name:editCatName.trim(),kind:c.kind,subcategories:c.subcategories})}>Guardar</button><button type="button" aria-label="Cancelar la edición de la categoría" className={btnGhost} onClick={()=>{setEditingCatId(null);setEditCatName("");}}>Cancelar</button></span>)}
                    {archiveCat?.id===c.id && (<div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="text-xs">{archiveCat.movements>0||archiveCat.budgets>0?`«${archiveCat.name}» tiene ${archiveCat.movements} ${archiveCat.movements===1?"movimiento":"movimientos"} y ${archiveCat.budgets} ${archiveCat.budgets===1?"presupuesto":"presupuestos"}. Se archivará: ya no aparecerá al crear ${archiveCat.kind==="income"?"ingresos":"gastos"}, pero su historial se conserva. ¿Archivar categoría?`:`«${archiveCat.name}» no tiene movimientos ni presupuestos. ¿Archivarla? Ya no aparecerá al crear ${archiveCat.kind==="income"?"ingresos":"gastos"}.`}</p><div className="flex gap-2 mt-2"><button type="button" aria-label={`Confirmar archivar la categoría ${archiveCat.name}`} className={btnPrimary} disabled={archiveCatMut.isPending} onClick={()=>archiveCatMut.mutate({id:archiveCat.id,name:archiveCat.name,kind:archiveCat.kind,subcategories:archiveCat.subcategories})}>{archiveCatMut.isPending?"Archivando…":"Archivar"}</button><button type="button" aria-label="Cancelar archivar la categoría" className={btnGhost} onClick={()=>setArchiveCat(null)}>Cancelar</button></div></div>)}
                    </div>)}
                  </div>); })}
                </CollapsibleCard>
                )
              ))}
            </div>
            {archivedCats.length>0 && (
            <CollapsibleCard flat title={<h3 className="font-display font-bold text-lg">Archivadas ({archivedCats.length})</h3>} above={<p className="text-sm text-[var(--dim)] mt-1">No aparecen al crear gastos o ingresos. Su historial se conserva.</p>}>
              {archivedCats.map((c: any)=>(<div key={c.id} className="border-b border-[var(--border)] last:border-0 py-2 flex items-center gap-2">
                <span className="min-w-0 flex-1 text-sm font-semibold">{c.name} <span className="text-xs text-[var(--dim)] font-normal">{c.kind==="income"?"Ingreso":"Gasto"}{c.isSystem===1?" · del sistema":""}</span></span>
                <span className="text-xs text-[var(--dim)] shrink-0">{c.subcategories.length} {c.subcategories.length===1?"subcategoría":"subcategorías"}</span>
                {isAdmin && <button type="button" aria-label={`Restaurar la categoría ${c.name}`} className="text-xs underline shrink-0" disabled={restoreCatMut.isPending} onClick={()=>restoreCatMut.mutate({id:c.id,name:c.name,kind:c.kind,subcategories:c.subcategories})}>Restaurar</button>}
              </div>))}
            </CollapsibleCard>
            )}
            {(addSub.error || removeSub.error || editCat.error || archiveCount.error || archiveCatMut.error || restoreCatMut.error) && <p className="text-sm text-[var(--red)]">{String(editCat.error || archiveCount.error || archiveCatMut.error || restoreCatMut.error || addSub.error || removeSub.error)}</p>}
            {rulesQuery.isPending ? (
            <div className="border-t border-[var(--border)] pt-4">
              <h3 className="font-display font-bold text-lg">Reglas de auto-categorización</h3>
              <p className="text-sm text-[var(--dim)] mt-1">Si el concepto contiene una palabra, la app pone sola esa categoría. Ejemplo: «OXXO» → Alimentación.</p>
              <p className="text-sm text-[var(--dim)] mt-2">Cargando reglas…</p>
            </div>
            ) : rulesQuery.error ? (
            <div className="border-t border-[var(--border)] pt-4">
              <h3 className="font-display font-bold text-lg">Reglas de auto-categorización</h3>
              <p className="text-sm text-[var(--dim)] mt-1">Si el concepto contiene una palabra, la app pone sola esa categoría. Ejemplo: «OXXO» → Alimentación.</p>
              <p className="text-sm text-[var(--red)] mt-2">No se pudieron cargar las reglas. Si es la primera vez, ejecute supabase/category-rules.sql en Supabase.</p>
            </div>
            ) : rules.length===0 ? (
            <div className="border-t border-[var(--border)] pt-4">
              <h3 className="font-display font-bold text-lg">Reglas de auto-categorización</h3>
              <p className="text-sm text-[var(--dim)] mt-1">Si el concepto contiene una palabra, la app pone sola esa categoría. Ejemplo: «OXXO» → Alimentación.</p>
                <form className="grid md:grid-cols-[1fr_1fr_auto] gap-2 items-end mt-3" onSubmit={(e:FormEvent)=>{e.preventDefault(); if(!ruleKeyword.trim()||!ruleCat) return; saveRule.mutate({keyword:ruleKeyword.trim(),categoryId:Number(ruleCat)},{onSuccess:()=>{setRuleKeyword("");setRuleCat("");}});}}>
                  <div><Label htmlFor="rule-keyword">Palabra o frase</Label><input id="rule-keyword" aria-label="Palabra o frase de la regla" className={inputCls} value={ruleKeyword} onChange={e=>setRuleKeyword(e.target.value)} placeholder="Ej. OXXO" /></div>
                  <div><Label htmlFor="rule-cat">Categoría</Label><select id="rule-cat" aria-label="Categoría de la regla" className={inputCls} value={ruleCat} onChange={e=>setRuleCat(e.target.value)}><option value="">Seleccione…</option>{data.categories.filter((c: any)=>c.kind==="expense"&&c.isActive===1).map((c: any)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
                  <button className={btnPrimary} disabled={saveRule.isPending || !ruleKeyword.trim() || !ruleCat}>Agregar regla</button>
                </form>
                {saveRule.error && <p className="text-sm text-[var(--red)] mt-2">{String(saveRule.error)}</p>}
              <p className="text-sm text-[var(--dim)] mt-3">Sin reglas todavía.</p>
                {delRule.error && <p className="text-sm text-[var(--red)] mt-2">{String(delRule.error)}</p>}
            </div>
            ) : (
            <CollapsibleCard
              flat
              className="border-t border-[var(--border)] pt-4"
              title={<h3 className="font-display font-bold text-lg">Reglas de auto-categorización</h3>}
              above={<>
              <p className="text-sm text-[var(--dim)] mt-1">Si el concepto contiene una palabra, la app pone sola esa categoría. Ejemplo: «OXXO» → Alimentación.</p>
                <form className="grid md:grid-cols-[1fr_1fr_auto] gap-2 items-end mt-3" onSubmit={(e:FormEvent)=>{e.preventDefault(); if(!ruleKeyword.trim()||!ruleCat) return; saveRule.mutate({keyword:ruleKeyword.trim(),categoryId:Number(ruleCat)},{onSuccess:()=>{setRuleKeyword("");setRuleCat("");}});}}>
                  <div><Label htmlFor="rule-keyword">Palabra o frase</Label><input id="rule-keyword" aria-label="Palabra o frase de la regla" className={inputCls} value={ruleKeyword} onChange={e=>setRuleKeyword(e.target.value)} placeholder="Ej. OXXO" /></div>
                  <div><Label htmlFor="rule-cat">Categoría</Label><select id="rule-cat" aria-label="Categoría de la regla" className={inputCls} value={ruleCat} onChange={e=>setRuleCat(e.target.value)}><option value="">Seleccione…</option>{data.categories.filter((c: any)=>c.kind==="expense"&&c.isActive===1).map((c: any)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
                  <button className={btnPrimary} disabled={saveRule.isPending || !ruleKeyword.trim() || !ruleCat}>Agregar regla</button>
                </form>
                {saveRule.error && <p className="text-sm text-[var(--red)] mt-2">{String(saveRule.error)}</p>}
                <p className="text-sm text-[var(--dim)] mt-1">{rules.length} {rules.length===1?"regla":"reglas"}</p>
              </>}
            >
              <div className="divide-y divide-[var(--border)] mt-2">{rules.map((r: any)=>{ const canDeleteRule=isAdmin || r.createdByProfileId===undefined || (r.createdByProfileId!=null && r.createdByProfileId===data.myProfileId); return (<div key={r.id} className="py-2 flex justify-between gap-2 text-sm"><span>Si el concepto contiene «<b>{r.keyword}</b>» → <b>{r.categoryName}</b>{r.isActive===0 && <span className="text-xs text-[var(--dim)]"> · pausada</span>}</span>{canDeleteRule && <button type="button" aria-label={`Eliminar la regla ${r.keyword}`} className="text-xs underline text-[var(--red)] shrink-0" disabled={delRule.isPending} onClick={()=>delRule.mutate(r.id)}>Eliminar</button>}</div>); })}</div>
                {delRule.error && <p className="text-sm text-[var(--red)] mt-2">{String(delRule.error)}</p>}
            </CollapsibleCard>
            )}
          </section>
        );
}
