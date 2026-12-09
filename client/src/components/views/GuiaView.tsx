// GuiaView: vista del módulo «Guía de uso» — antes era JSX en
// línea en App.tsx (rama effTab==="guia"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { CollapsibleCard } from "../CollapsibleCard";
import { guideCounts } from "../../lib/cardSummaries";
import { money2 } from "../../lib/format";
import { btnGhost, btnPrimary } from "../../lib/uiShared";
import type { FinanzasRowId } from "../../lib/drawerOrder";
import type { Tab } from "../../App";
export default function GuiaView({ ctx }: { ctx: any }) {
  const {
  GUIDE_PDF_BY_GROUP,
  MODULE_GROUPS,
  TABS,
  data,
  demo,
  fullName,
  goFinanzas,
  goTab,
  handleInstallClick,
  hh,
  inv,
  isModuleOff,
  openGuideSegments,
  setFeedbackOpen,
  setGuidePdf,
  setOpenGuideSegments,
  setPersStep,
  setShowDemoPreview,
  showDemoPreview,
  } = ctx;
  return (
          <section className="max-w-2xl space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Guía de uso</h2>
              <p className="text-[13px] text-[var(--dim)]">Instalación y guías.</p>
            </div>
            <div className="divide-y divide-[var(--border)]">
              <div className="py-2.5 flex items-center gap-2">
                <h2 className="font-display font-bold text-lg flex-1 min-w-0">Instalación en el celular</h2>
                <button type="button" className={btnPrimary+" shrink-0"} onClick={handleInstallClick}>Cómo instalar</button>
              </div>
              <div className="py-2.5 flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <h2 className="font-display font-bold text-lg">Enviar comentarios</h2>
                  <p className="text-sm text-[var(--dim)] mt-0.5">Dudas, errores o mejoras. El dueño de la app los revisa antes de hacer cambios.</p>
                </div>
                <button type="button" className={btnPrimary+" shrink-0"} aria-label="Enviar comentarios sobre la app" onClick={()=>setFeedbackOpen(true)}>Enviar comentarios</button>
              </div>
              <div className="py-2.5 flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <h2 className="font-display font-bold text-lg">Datos de demostración</h2>
                  <p className="text-sm text-[var(--dim)] mt-0.5">Cargue datos de ejemplo para probar la app. Solo funciona sin movimientos.</p>
                  {demo.error && <p className="text-xs text-[var(--red)] mt-1">{String(demo.error)}</p>}
                  {demo.isSuccess && <p className="text-xs text-[var(--green)] mt-1">Demo cargada: datos con “(demo)”.</p>}
                </div>
                <button type="button" className={btnPrimary+" shrink-0"} aria-label="Cargar datos de demostración" onClick={()=>setShowDemoPreview(true)} disabled={demo.isPending || data.totalMovements>0} title={data.totalMovements>0?"La demo solo se carga sin movimientos":"Carga datos de ejemplo"}>{demo.isPending?"Cargando…":"Cargar demo"}</button>
              </div>
            </div>
            {showDemoPreview && <div aria-label="Revise antes de cargar la demo" className="bg-[var(--surface)] border-2 border-[var(--gold)] rounded-2xl p-4 sm:p-5">
              <p className="font-bold text-sm">Revise antes de cargar</p>
              <p className="text-sm mt-1">Esto es lo que se va a cargar en su hogar. Revíselo antes de confirmar.</p>
              <p className="font-bold text-sm mt-3">Se va a crear:</p>
              <ul className="text-sm mt-1 space-y-1 list-disc pl-5">
                <li>2 cuentas: Cuenta conjunta (demo) {money2(18500)} y Efectivo (demo) {money2(1200)}.</li>
                <li>6 movimientos: Nómina (demo) {money2(35000)}, Nómina pareja (demo) {money2(28000)}, Renta (demo) {money2(8500)}, Súper (demo) {money2(4200)}, Luz + internet (demo) {money2(950)} y Gasolina (demo) {money2(600)}.</li>
                <li>2 presupuestos de este mes: Alimentación {money2(6000)} y Vivienda {money2(9000)}.</li>
                <li>Fondo de emergencia (demo): meta {money2(50000)}, con un aporte inicial de {money2(8000)}.</li>
                <li>Meta Vacaciones (demo): {money2(30000)}, con {money2(7500)} de inicio y plan de {money2(3000)} al mes durante 8 meses, día 15 (fecha límite 15 de junio de {new Date().getFullYear()+1}).</li>
                <li>3 partidas de patrimonio: Departamento (demo) {money2(850000)}, Auto (demo) {money2(180000)} e Hipoteca (demo) {money2(420000)}.</li>
                <li>1 acuerdo en propuesta: “Gastos mayores a $1,500 se aprueban entre los dos (demo)”.</li>
              </ul>
              {(()=>{ const adults=data.profiles.filter((p: any)=>p.kind==="adult"); const p0=data.profiles[0]; if(adults.length<2 && p0) return <><p className="font-bold text-sm mt-3">Se va a sobrescribir:</p><p className="text-sm mt-1">El perfil {fullName(p0)} pasará de ingreso {money2(p0.monthlyIncome)} a {money2(35000)} y de compromisos fijos {money2(p0.fixedCommitments)} a {money2(8000)}. Además se creará el perfil “Pareja (demo)” con ingreso {money2(28000)} y compromisos {money2(6000)}.</p></>; return <p className="text-sm mt-3">No se sobrescribe ningún perfil: su hogar ya tiene 2 adultos, así que no se crea “Pareja (demo)” ni se cambia ningún ingreso.</p>; })()}
              <div className="flex gap-2 mt-3"><button type="button" aria-label="Confirmar la carga de la demo" className={btnPrimary} disabled={demo.isPending} onClick={()=>demo.mutate(undefined,{onSuccess:()=>{inv();setShowDemoPreview(false);}})}>{demo.isPending?"Cargando…":"Cargar demo"}</button><button type="button" aria-label="Cancelar la carga de la demo" className={btnGhost} onClick={()=>setShowDemoPreview(false)}>Cancelar</button></div>
            </div>}
            <div className="divide-y divide-[var(--border)]">
              <div className="py-2.5"><p className="font-display font-bold text-lg">Gastos del día con comprobante</p><p className="text-sm text-[var(--dim)] mt-1">Suba la foto al empezar el gasto: la app lee el total en su dispositivo y llena el gasto.</p>{!isModuleOff("personal") && !isModuleOff("movimientos") && <button type="button" aria-label="Ir a Personal para probar la lectura del comprobante" className={btnGhost+" mt-2"} onClick={()=>{setPersStep(1); goTab("personal");}}>Probar en Personal</button>}</div>
              <div className="py-2.5"><p className="font-display font-bold text-lg">Gráficas ingresos vs gastos</p><p className="text-sm text-[var(--dim)] mt-1">Por mes y por categoría.</p><button type="button" aria-label="Ir a Inicio para ver las gráficas" className={btnGhost+" mt-2"} onClick={()=>goTab("inicio")}>Ver gráficas</button></div>
              <div className="py-2.5"><p className="font-display font-bold text-lg">Tandas</p><p className="text-sm text-[var(--dim)] mt-1">Cree su tanda e invite por correo.</p>{!isModuleOff("tandas") && <button type="button" aria-label="Ir a Tandas desde la guía" className={btnGhost+" mt-2"} onClick={()=>goTab("tandas")}>Ir a Tandas</button>}</div>
            </div>
            <CollapsibleCard
              flat
              title={<h2 className="font-display font-bold text-lg">Guías por segmento</h2>}
              above={<>
              <p className="text-sm text-[var(--dim)] mt-1">Una guía por segmento · {guideCounts(MODULE_GROUPS, GUIDE_PDF_BY_GROUP).guides} guías en {guideCounts(MODULE_GROUPS, GUIDE_PDF_BY_GROUP).segments} segmentos</p>
              </>}
            >
              <div className="divide-y divide-[var(--border)] mt-3">
                {MODULE_GROUPS.map((g: any)=>{ const segOpen=openGuideSegments[g.title] ?? false; const visibleTabs=g.tabs.filter((tid: any)=>!isModuleOff(tid)); if(visibleTabs.length===0) return null; return (
                  <div key={g.title} className="py-2">
                    <div className="flex items-start justify-between gap-2">
                      <button type="button" aria-expanded={segOpen} aria-label={`Ver los módulos del segmento ${g.title}`} className="min-w-0 flex-1 text-left [touch-action:manipulation]" onClick={()=>setOpenGuideSegments((o: any)=>({...o,[g.title]:!segOpen}))}>
                        <span className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold tracking-wide text-[var(--dim)]">{g.title.toUpperCase()}</span>
                          <span aria-hidden="true" className={`text-lg leading-none transition-transform shrink-0 ${segOpen ? "rotate-90 text-[var(--accent)]" : "text-[var(--dim)]"}`}>›</span>
                        </span>
                        <span className="block text-[13px] text-[var(--dim)] mt-0.5">{visibleTabs.length} {visibleTabs.length===1?"módulo":"módulos"}</span>
                      </button>
                      <button type="button" aria-label={`Leer la guía en PDF del segmento ${g.title}`} className={btnGhost+" shrink-0 self-end"} onClick={()=>setGuidePdf({title:g.title,src:GUIDE_PDF_BY_GROUP[g.title as Tab]||""})}>Guía en PDF</button>
                    </div>
                    {segOpen && (
                    <div className="divide-y divide-[var(--border)]">
                      {visibleTabs.map((tid: any)=>{ const t=TABS.find((x: any)=>x.id===tid)!; const desc: Partial<Record<Tab,string>> = { inicio:"Disponible, gráficas y movimientos.", personal:"Su sueldo y sus gastos del día.", movimientos:"Registro con filtros y comprobantes.", analisis:"Análisis financiero con IVA por mes y categoría.", cuentas:"Cuentas con saldo automático y arqueo de cuentas.", presupuestos:"Límites mensuales por categoría.", fondos:"Apartados en sus cuentas.", aportaciones:"Reparto del gasto compartido.", metas:"Ahorro con fecha.", acuerdos:"Votos de gastos mayores.", patrimonio:"Activos, pasivos y neto.", tandas:"Reunión, pase de lista y saldos.", categorias:"Categorías y subcategorías.", recurrentes:"Gastos que se repiten cada semana, quincena o mes.", perfiles:"Personas del hogar.", hogar:"Nombre, modo y reglas.", seguridad:"Seguridad de su información y bloqueo con PIN.", guia:"Instalación y guías.", legales:"Aviso de privacidad, términos, reembolsos y versión de prueba." }; return <div key={tid} className="py-2.5 flex items-start justify-between gap-2"><div><p className="font-semibold text-sm">{t.label}</p><p className="text-[13px] text-[var(--dim)]">{desc[tid as Tab]||""}</p></div><button type="button" aria-label={`Abrir el módulo ${t.label} desde la guía`} className={btnGhost+" shrink-0"} onClick={()=>goTab(tid)}>Abrir</button></div>; })}
                    </div>
                    )}
                  </div>
                );})}
                {/* Finanzas (pista #7): las filas del grupo, con su
                    descripción; no es un módulo de MODULE_GROUPS (no
                    toca la guía en PDF ni los segmentos). Recorte del
                    paquete contable (§4.5): Finanzas queda con una sola
                    fila («Análisis financiero»); lo contable vive en la
                    sección nueva «IMPUESTOS», con el mismo filtro del
                    cajón (DIOT y Biblioteca solo con premium). */}
                {/* Paso 3: Finanzas e Impuestos son vistas de Análisis; con
                    Análisis apagado no se muestran. */}
                {!isModuleOff("analisis") && (<div>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-[11px] font-bold tracking-wide text-[var(--dim)]">FINANZAS</p>
                  </div>
                  <div className="divide-y divide-[var(--border)]">
                    {([
                      ["Análisis financiero", "Análisis financiero con IVA por mes y categoría.", "analisis-financiero"],
                    ] as [string, string, FinanzasRowId][]).map(([label, desc, row]) => (
                      <div key={row} className="py-2.5 flex items-start justify-between gap-2"><div><p className="font-semibold text-sm">{label}</p><p className="text-[13px] text-[var(--dim)]">{desc}</p></div><button type="button" aria-label={`Abrir ${label} desde la guía`} className={btnGhost+" shrink-0"} onClick={()=>goFinanzas(row)}>Abrir</button></div>
                    ))}
                  </div>
                </div>)}
                {!isModuleOff("analisis") && (<div>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-[11px] font-bold tracking-wide text-[var(--dim)]">IMPUESTOS</p>
                  </div>
                  <div className="divide-y divide-[var(--border)]">
                    {([
                      ["Declaración de IVA", "IVA a pagar del mes, facturas y fecha límite de la declaración.", "declaracion-iva"],
                      ["ISR", "Estimación de ISR por régimen, solo con el plan Familiar.", "isr"],
                      ...((hh.isPremium ?? false) ? [
                        ["DIOT", "Archivo DIOT del mes por proveedor, para subirlo al portal del SAT.", "diot"],
                        ["Biblioteca", "Cálculos y bases legales de las funciones contables.", "biblioteca"],
                      ] : []),
                    ] as [string, string, FinanzasRowId][]).map(([label, desc, row]) => (
                      <div key={row} className="py-2.5 flex items-start justify-between gap-2"><div><p className="font-semibold text-sm">{label}</p><p className="text-[13px] text-[var(--dim)]">{desc}</p></div><button type="button" aria-label={`Abrir ${label} desde la guía`} className={btnGhost+" shrink-0"} onClick={()=>goFinanzas(row)}>Abrir</button></div>
                    ))}
                  </div>
                </div>)}
              </div>
            </CollapsibleCard>
          </section>
        );
}
