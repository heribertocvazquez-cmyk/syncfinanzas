// AcuerdosView: vista del módulo «Acuerdos» — antes era JSX en
// línea en App.tsx (rama effTab==="acuerdos"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import type { FormEvent } from "react";
import { Empty, Label, btnDanger, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function AcuerdosView({ ctx }: { ctx: any }) {
  const {
  agDesc,
  agFormOpen,
  agTitle,
  data,
  delAg,
  deleteAgreementPreviewId,
  fullName,
  hh,
  me,
  openAgs,
  rejectAgreementPreviewId,
  saveAg,
  setAgDesc,
  setAgFormOpen,
  setAgTitle,
  setDeleteAgreementPreviewId,
  setOpenAgs,
  setRejectAgreementPreviewId,
  setShowAgPreview,
  showAgPreview,
  voteAg,
  } = ctx;
  return (
          <section className="space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Acuerdos</h2>
              <p className="text-[13px] text-[var(--dim)]">Votos de gastos mayores.</p>
            </div>
            <div className="grid md:grid-cols-[320px_1fr] gap-4 md:gap-6 items-start">
            <div className="space-y-6">
              <div>
              {!agFormOpen ? (
              <button type="button" aria-expanded={agFormOpen} aria-label="Crear una propuesta nueva" className="flex items-center gap-2 py-1 text-left [touch-action:manipulation]" onClick={()=>setAgFormOpen(true)}>
                <span aria-hidden="true" className="text-xl leading-none font-bold text-[var(--accent)]">+</span>
                <span className="font-semibold text-sm">Nueva propuesta</span>
              </button>
              ) : (
              <>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-display font-bold text-lg">Nueva propuesta</h3>
                <button type="button" aria-label="Cerrar el formulario de nueva propuesta" className="text-2xl leading-none font-bold text-[var(--text)] shrink-0 w-11 h-11 flex items-center justify-center [touch-action:manipulation]" onClick={()=>setAgFormOpen(false)}>−</button>
              </div>
              <form className="mt-2 space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault();setShowAgPreview(true);}}>
                <div><Label htmlFor="ag-title">Título del acuerdo</Label><input id="ag-title" aria-label="Título del acuerdo" required className={inputCls} value={agTitle} onChange={e=>setAgTitle(e.target.value)} placeholder="Ej. Toda deuda nueva requiere aviso previo" /></div>
                <div><Label htmlFor="ag-desc">Descripción</Label><textarea id="ag-desc" aria-label="Descripción del acuerdo" className={inputCls} rows={3} value={agDesc} onChange={e=>setAgDesc(e.target.value)} /></div>
                {!showAgPreview && <button className={btnPrimary+" w-full"}>Proponer acuerdo</button>}
                {showAgPreview && <div aria-label="Revisión de la propuesta del acuerdo" className="mt-3 border border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="font-bold text-sm">Revise antes de proponer</p><div className="mt-2 space-y-1 text-sm"><p className="flex justify-between gap-2"><span>Título</span><b>{agTitle}</b></p>{agDesc && <p className="text-xs text-[var(--dim)]">{agDesc}</p>}<p className="flex justify-between gap-2"><span>Regla del hogar</span><b>{(data.household?.approvalRule||"unanimous")==="unanimous"?"Unánime":"Mayoría"}</b></p></div><p className="font-bold text-sm mt-3">Qué pasa al proponer:</p><p className="text-sm mt-1">El acuerdo queda como Propuesta, pendiente de votación.</p>{(data.household?.approvalRule||"unanimous")==="unanimous"?<p className="text-sm mt-1">Se aprueba solo si todos los adultos votan Sí; un solo No lo rechaza.</p>:<p className="text-sm mt-1">Se aprueba con {Math.floor(data.profiles.filter((p: any)=>p.kind==="adult").length/2)+1} votos Sí de {data.profiles.filter((p: any)=>p.kind==="adult").length} adultos; con {Math.floor(data.profiles.filter((p: any)=>p.kind==="adult").length/2)+1} votos No se rechaza.</p>}<p className="text-sm mt-1">Cada integrante adulto puede votar Sí o No.</p><div className="flex gap-2 mt-3"><button type="button" aria-label="Confirmar la propuesta del acuerdo" className={btnPrimary} disabled={saveAg.isPending} onClick={()=>saveAg.mutate()}>{saveAg.isPending?"Proponiendo…":"Proponer acuerdo"}</button><button type="button" aria-label="Corregir la propuesta del acuerdo" className={btnGhost} onClick={()=>setShowAgPreview(false)}>Corregir</button></div></div>}
              </form>
              </>
              )}
              </div>
              <div>
                <p className="text-sm">Vota como <b>{(()=>{ const ownAdult=data.profiles.find((pp: any)=>pp.id===(data.myProfileId ?? null) && pp.kind==="adult") ?? (me && me.kind==="adult" ? me : null); return ownAdult ? fullName(ownAdult) : "—"; })()}</b>.</p>
                <p className="text-xs text-[var(--dim)] mt-2">Regla del hogar: <b>{hh.approvalRule==="unanimous"?"Unánime":"Mayoría"}</b>. Cada quien vota con su propio perfil adulto.</p>
              </div>
              <div className="flex text-center text-sm divide-x divide-[var(--border)]">
                <div className="flex-1 py-2"><b className="font-display block text-lg">{data.agreements.filter((a: any)=>a.status==="proposal").length}</b>Propuestas</div>
                <div className="flex-1 py-2"><b className="font-display block text-lg">{data.agreements.filter((a: any)=>a.status==="approved").length}</b>Aprobados</div>
                <div className="flex-1 py-2"><b className="font-display block text-lg">{data.agreements.filter((a: any)=>a.status==="rejected").length}</b>Rechazados</div>
              </div>
            </div>
            <div className="divide-y divide-[var(--border)]">
              {data.agreements.map((a: any)=>{
                const adults=data.profiles.filter((p: any)=>p.kind==="adult");
                const myAdultId=(data.profiles.find((pp: any)=>pp.id===(data.myProfileId ?? null) && pp.kind==="adult") ?? (me && me.kind==="adult" ? me : null))?.id ?? null;
                const myVote=myAdultId==null?undefined:a.votes.find((v: any)=>v.profileId===myAdultId)?.vote;
                const myName=myAdultId==null?"Usted":data.profiles.find((p: any)=>p.id===myAdultId)?.name||"Usted";
                const approves=a.votes.filter((v: any)=>v.vote==="approve"&&v.profileId!==myAdultId).length;
                const rejects=a.votes.filter((v: any)=>v.vote==="reject"&&v.profileId!==myAdultId).length;
                const rule=data.household?.approvalRule||"unanimous";
                const need=Math.floor(adults.length/2)+1;
                const newRejects=rejects+1;
                const willReject=rule==="unanimous"?newRejects>0:newRejects>=need;
                const totalSi=approves+(myVote==="approve"?1:0);
                const totalNo=rejects+(myVote==="reject"?1:0);
                const votesLine=a.votes.length===0?"sin votos":a.votes.map((v: any)=>`${data.profiles.find((p: any)=>p.id===v.profileId)?.name||"Perfil"}: ${v.vote==="approve"?"Sí":"No"}`).join(" · ");
                const otherVotes=a.votes.filter((v: any)=>v.profileId!==myAdultId).map((v: any)=>`${data.profiles.find((p: any)=>p.id===v.profileId)?.name||"Perfil"}: ${v.vote==="approve"?"Sí":"No"}`).join(" · ");
                const voterLine=myVote?`${myName} ya votó ${myVote==="approve"?"Sí":"No"}.`:`${myName} aún no vota.`;
                const agOpen=openAgs[a.id] ?? false;
                const shortVotes=totalSi+totalNo===0?"sin votos":`${totalSi} Sí · ${totalNo} No`;
                return <div key={a.id} className="border-b border-[var(--border)] last:border-0">
                  <button type="button" aria-expanded={agOpen} aria-label={`Ver el acuerdo ${a.title}`} className="flex w-full items-center gap-2 py-1.5 text-left [touch-action:manipulation]" onClick={()=>setOpenAgs((o: any)=>({...o,[a.id]:!agOpen}))}>
                    <span className="min-w-0 flex-1"><span className="font-display font-bold block">{a.title}</span><span className="text-xs text-[var(--dim)] block">{shortVotes}</span></span>
                    <span className={`text-xs rounded-full px-2.5 py-1 font-bold shrink-0 ${a.status==="approved"?"bg-green-100 text-green-800":a.status==="rejected"?"bg-red-100 text-red-800":"bg-[var(--surface2)]"}`}>{a.status==="approved"?"Aprobado":a.status==="rejected"?"Rechazado":"Propuesta"}</span>
                    <span aria-hidden="true" className={`text-lg leading-none transition-transform shrink-0 ${agOpen ? "rotate-90 text-[var(--accent)]" : "text-[var(--dim)]"}`}>›</span>
                  </button>
                  {agOpen && (<div className="pb-2.5">
                    {a.description && <p className="text-sm text-[var(--dim)] mt-1">{a.description}</p>}
                    <p className="text-xs text-[var(--dim)] mt-2">Votos: {votesLine}</p>
                    <div className="flex gap-2 mt-3"><button aria-label={`Aprobar acuerdo ${a.title}`} className={btnPrimary} disabled={myAdultId==null} onClick={()=>voteAg.mutate({agreementId:a.id,vote:"approve"})}>Votar Sí</button><button aria-label={`Rechazar acuerdo ${a.title}`} className={btnGhost} disabled={myAdultId==null} onClick={()=>setRejectAgreementPreviewId(a.id)}>Votar No</button>{deleteAgreementPreviewId!==a.id && <button aria-label={`Eliminar acuerdo ${a.title}`} className="text-xs underline text-[var(--red)] ml-auto" onClick={()=>setDeleteAgreementPreviewId(a.id)}>Eliminar</button>}</div>
                    {myAdultId==null && <p className="text-xs text-[var(--dim)] mt-1">Sin perfil adulto no se puede votar.</p>}
                    {rejectAgreementPreviewId===a.id && <div aria-label={`Revisión del voto No al acuerdo ${a.title}`} className="mt-3 border border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="font-bold text-sm">Revise antes de votar No</p><div className="mt-2 space-y-1 text-sm"><p className="flex justify-between gap-2"><span>Acuerdo</span><b>{a.title}</b></p>{a.description && <p className="text-xs text-[var(--dim)]">{a.description}</p>}<p className="flex justify-between gap-2"><span>Vota como</span><b>{myName}</b></p><p className="flex justify-between gap-2"><span>Votos hasta ahora</span><b>{totalSi+totalNo===0?"sin votos":`${totalSi} Sí · ${totalNo} No`}</b></p><p className="text-xs text-[var(--dim)]">{otherVotes?`${otherVotes}. ${voterLine}`:voterLine}</p><p className="flex justify-between gap-2"><span>Regla del hogar</span><b>{rule==="unanimous"?"Unánime":"Mayoría"}</b></p></div><p className="font-bold text-sm mt-3">Qué pasa si vota No:</p>{willReject?(<><p className="text-sm mt-1">Su voto No rechaza el acuerdo de inmediato.</p><p className="text-sm mt-1">El acuerdo queda como Rechazado, no se borra.</p></>):(<><p className="text-sm mt-1">Con su voto son {newRejects} de {need} votos No para rechazarlo.</p><p className="text-sm mt-1">El acuerdo sigue como Propuesta.</p></>)}{myVote==="approve" && <p className="text-sm mt-1">Su voto cambia de Sí a No.</p>}<p className="text-sm mt-1">Su voto se puede cambiar después; el estado se recalcula.</p><div className="flex gap-2 mt-3"><button aria-label={`Confirmar el voto No al acuerdo ${a.title}`} className={btnDanger} disabled={voteAg.isPending} onClick={()=>voteAg.mutate({agreementId:a.id,vote:"reject"})}>{voteAg.isPending?"Votando…":"Votar No"}</button><button aria-label={`Cancelar el voto No al acuerdo ${a.title}`} className={btnGhost} onClick={()=>setRejectAgreementPreviewId(null)}>Cancelar</button></div></div>}
                    {deleteAgreementPreviewId===a.id && <div aria-label={`Revisión de la eliminación del acuerdo ${a.title}`} className="mt-3 border border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="font-bold text-sm">Revise antes de eliminar</p><div className="mt-2 space-y-1 text-sm"><p className="flex justify-between gap-2"><span>Acuerdo</span><b>{a.title}</b></p>{a.description && <p className="text-xs text-[var(--dim)]">{a.description}</p>}<p className="flex justify-between gap-2"><span>Estado</span><b>{a.status==="approved"?"Aprobado":a.status==="rejected"?"Rechazado":"Propuesta"}</b></p><p className="flex justify-between gap-2"><span>Votos</span><b>{totalSi+totalNo===0?"sin votos":`${totalSi} Sí · ${totalNo} No`}</b></p></div><p className="font-bold text-sm mt-3">Qué pasa al eliminar:</p><p className="text-sm mt-1">El acuerdo se elimina y no se puede recuperar.</p><p className="text-sm mt-1">Sus votos se borran con él.</p><p className="text-sm mt-1">Si lo vuelve a necesitar, hay que proponerlo de nuevo.</p><div className="flex gap-2 mt-3"><button aria-label={`Confirmar la eliminación del acuerdo ${a.title}`} className={btnDanger} disabled={delAg.isPending} onClick={()=>delAg.mutate(a.id)}>{delAg.isPending?"Eliminando…":"Eliminar"}</button><button aria-label={`Cancelar la eliminación del acuerdo ${a.title}`} className={btnGhost} onClick={()=>setDeleteAgreementPreviewId(null)}>Cancelar</button></div></div>}
                  </div>)}
                </div>;})}
              {data.agreements.length===0 && <Empty title="Sin acuerdos registrados" body="Proponga la primera regla del hogar." />}
            </div>
            </div>
          </section>
        );
}
