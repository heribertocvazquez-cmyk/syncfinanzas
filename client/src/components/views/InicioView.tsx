// InicioView: vista del módulo «Inicio» — antes era JSX en
// línea en App.tsx (rama effTab==="inicio"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { Suspense, useState } from "react";
import type { FormEvent } from "react";
import { AnalisisInicioButton } from "../AnalisisInicioButton";
import { ApartadosCard } from "../ApartadosCard";
import { CollapsibleCard } from "../CollapsibleCard";
import { HomeMovementsCard } from "../HomeMovementsCard";
import { HomeTandasCard } from "../HomeTandasCard";
import { IvaPinnedCard } from "../IvaPinnedCard";
import { fmtDate, getHouseholdCurrency, money, money2, todayISO } from "../../lib/format";
import { fundNeedPerMonth, fundPct, planMonthShortfall } from "../../lib/goalMonth";
import { fmtMonthShort, groupHomeMovementsByCategory, groupSplitMovements } from "../../lib/movementsList";
import type { SplittableMovement } from "../../lib/movementsList";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
import { saldoRealSubline } from "../../lib/balanceBreakdown";
import { tandaCurrentPeriod } from "../../lib/cardSummaries";
export default function InicioView({ ctx }: { ctx: any }) {
  const {
  BarsFallback,
  CategoryChart,
  DONUT_PALETTE_INICIO,
  DonutFallback,
  MonthlyChart,
  TYPE_LABEL,
  accOptionLabel,
  activeGoalPlans,
  allTandas,
  cashDefaultId,
  catDetail,
  data,
  dismissFirstGuide,
  firstGuideOpen,
  fmtMonth,
  getAccName,
  getCatName,
  goFinanzas,
  goTab,
  goToForm,
  goalsSum,
  guideStep1,
  guideStep2,
  guideStep3,
  guideStep4,
  hh,
  homeMovSummary,
  homeMovs,
  impEditFundId,
  impEditGoalId,
  isModuleOff,
  monthBudgetsSum,
  monthRemaining,
  monthShortfall,
  monthsWithMovs,
  movTitle,
  netVar,
  openCoquitoForBudget,
  openInicioMovement,
  openNewMovement,
  openTandaDetail,
  openTandaImpEditor,
  payBudAssignPendingSql,
  payBudget,
  pinnedFund,
  pinnedGoal,
  pinnedPlan,
  pinnedTandas,
  quickBud,
  quickBudAcc,
  quickBudAccError,
  quickBudAmt,
  quickFundId,
  quickGoal,
  quickPat,
  quickPatVal,
  renderFundImpEditor,
  renderFundPlan,
  renderImpEditor,
  renderQuickFundForm,
  renderQuickGoalForm,
  renderTandaImpEditor,
  s,
  setCatDetail,
  setFundDetailId,
  setImpEditFundId,
  setImpEditFundValue,
  setImpEditGoalId,
  setImpEditValue,
  setIncExpDetail,
  setPayBudAssignPendingSql,
  setPersStep,
  setQuickBud,
  setQuickBudAcc,
  setQuickBudAccError,
  setQuickBudAmt,
  setQuickFundAcc,
  setQuickFundAccError,
  setQuickFundAmt,
  setQuickFundId,
  setQuickGoal,
  setQuickGoalAcc,
  setQuickGoalAccError,
  setQuickGoalAmt,
  setQuickPat,
  setQuickPatVal,
  setShowAllHomeMovs,
  setShowSummary,
  setViewMonth,
  showAllHomeMovs,
  tandaPerms,
  updatePat,
  } = ctx;
  // La tarjeta sola de siempre solo cuando hay exactamente una tanda en 5;
  // con 2 o más, la sección agrupada de abajo.
  const pinnedTanda = pinnedTandas.length === 1 ? pinnedTandas[0] : null;
  // Viñetas de tandas fijadas (previa aprobada 2026-12-16): recuadro
  // igual al de apartados; el detalle de cada tanda se despliega con
  // «+» dentro de la viñeta, como antes con la tarjeta plegable.
  const [pinnedTandasOpen, setPinnedTandasOpen] = useState(false);
  const [pinnedTandaOpen, setPinnedTandaOpen] = useState(false);
  return (
          <section>
            {/* Botón compacto «Análisis financiero» primero en Inicio
                (2026-12-05, previo aprobado por Heriberto): una sola
                fila con borde turquesa grueso, arriba de todo; al
                tocarlo se abre el pop-up con el detalle. La tarjeta
                grande que vivía después del héroe deja de existir. */}
            {/* Paso 3: el botón de Análisis y la tarjeta IVA son accesos a
                Análisis; con Análisis apagado no se muestran. */}
            {!isModuleOff("analisis") && (<>
            <div className="mb-4 md:mb-6">
              {/* M07 (2026-12-09): el botón nace apagado mientras el hogar
                  tenga menos de 10 movimientos (data.totalMovements de
                  getOverview); al llegar a 10 se enciende solo al
                  refrescarse getOverview. El candado es solo del botón
                  de Inicio: el cajón sigue abriendo Análisis sin candado. */}
              <AnalisisInicioButton householdId={data.household.id} month={s.currentMonth} monthNet={s.monthNet} disabled={data.totalMovements < 10} totalMovements={data.totalMovements} onOpen={() => goFinanzas("analisis-financiero")} />
            </div>
            <IvaPinnedCard householdId={data.household.id} onOpenDeclaration={() => goFinanzas("declaracion-iva")} />
            </>)}
            {/* M07 (2026-12-09): la cáscara «Empiece aquí» vivía en App.tsx
                antes de todas las ramas de módulo y se dibujaba encima de
                cualquier módulo mientras estaba abierta, tapando el botón
                Análisis en la primera pantalla. Ahora vive dentro de Inicio,
                debajo del bloque de acceso a Análisis, y ya no aparece en
                los demás módulos. Pasos, botones «Ir a …», ×, «Entendido» y
                reglas de cierre intactos (viven en App.tsx). */}
            {firstGuideOpen && (
              <div className="mb-3 bg-[var(--surface)] border-2 border-[var(--gold)] rounded-2xl p-4 sm:p-5 sm:p-3.5" role="status">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="font-display font-bold text-lg">Empiece aquí</h2>

                  </div>
                  <button type="button" aria-label="Cerrar la guía de inicio" onClick={dismissFirstGuide} className="shrink-0 w-8 h-8 rounded-full bg-[var(--surface2)] border border-[var(--border)] text-xl leading-none font-bold">×</button>
                </div>
                <ol className="mt-3 space-y-2">
                  <li className="flex gap-2 items-start"><span className={`shrink-0 w-7 h-7 rounded-full ${guideStep1?"bg-[var(--green)] text-[var(--bg)]":"bg-[var(--accent)] text-[var(--accent-text)]"} font-bold flex items-center justify-center text-sm`}>{guideStep1?"✓":"1"}</span><div className="flex-1"><p className="text-sm font-bold">Agregue su primera cuenta</p><p className="text-sm text-[var(--dim)]">Sin cuenta no se puede registrar ningún gasto.</p></div><button type="button" className={btnGhost+" shrink-0"} onClick={()=>goToForm("cuentas","acc-name")}>Ir a Cuentas</button></li>
                  {hh.mode==="personal" && <li className="flex gap-2 items-start"><span className={`shrink-0 w-7 h-7 rounded-full ${guideStep2?"bg-[var(--green)] text-[var(--bg)]":"bg-[var(--accent)] text-[var(--accent-text)]"} font-bold flex items-center justify-center text-sm`}>{guideStep2?"✓":"2"}</span><div className="flex-1"><p className="text-sm font-bold">Registre su sueldo</p><p className="text-sm text-[var(--dim)]">Escriba su sueldo en Personal.</p></div><button type="button" className={btnGhost+" shrink-0"} onClick={()=>{setPersStep(1); goTab("personal");}}>Ir a Personal</button></li>}
                  <li className="flex gap-2 items-start"><span className={`shrink-0 w-7 h-7 rounded-full ${guideStep3?"bg-[var(--green)] text-[var(--bg)]":"bg-[var(--accent)] text-[var(--accent-text)]"} font-bold flex items-center justify-center text-sm`}>{guideStep3?"✓":hh.mode==="personal"?"3":"2"}</span><div className="flex-1"><p className="text-sm font-bold">Registre su primer gasto</p><p className="text-sm text-[var(--dim)]">{hh.mode==="personal"?"Registre su gasto del día en Personal.":"Escriba el importe en Movimientos."}</p></div>{!isModuleOff("movimientos") && <button type="button" className={btnGhost+" shrink-0"} onClick={()=>{ if(hh.mode==="personal"){ setPersStep(1); goToForm("personal","pers-amt"); } else { openNewMovement("expense"); } }}>{hh.mode==="personal"?"Ir a Personal":"Ir a Movimientos"}</button>}</li>
                  <li className="flex gap-2 items-start"><span className={`shrink-0 w-7 h-7 rounded-full ${guideStep4?"bg-[var(--green)] text-[var(--bg)]":"bg-[var(--accent)] text-[var(--accent-text)]"} font-bold flex items-center justify-center text-sm`}>{guideStep4?"✓":hh.mode==="personal"?"4":"3"}</span><div className="flex-1"><p className="text-sm font-bold">Revise sus gráficas</p><p className="text-sm text-[var(--dim)]">{data.totalMovements>0?"Vea su gasto por categoría en Inicio.":"Cuando registre su primer movimiento o gasto, las gráficas se verán aquí."}</p></div><button type="button" className={btnGhost+" shrink-0"} onClick={()=>goTab("inicio")}>Ir a Inicio</button></li>
                </ol>
                <button type="button" className={btnPrimary+" mt-3"} onClick={dismissFirstGuide}>Entendido</button>
              </div>
            )}
            {/* Sin cuentas no se puede registrar ningún gasto (2026-11-27):
                tarjeta persistente, sin botón de cierre, hasta crear la
                primera cuenta. Paso 3: con Cuentas apagado no hay botón
                que lleve a crearla. */}
            {data.accounts.length===0 && !isModuleOff("cuentas") && (
              <div className="mb-4 md:mb-6">
                <h2 className="font-display font-bold text-lg">Agregue su primera cuenta</h2>
                <p className="text-sm text-[var(--dim)] mt-1">Sin cuenta no se puede registrar ningún gasto.</p>
                <button type="button" className={btnPrimary+" mt-3"} onClick={()=>goToForm("cuentas","acc-name")}>Agregar cuenta</button>
              </div>
            )}
            {/* Meta fijada por importancia 5 (variante A): lo primero de
                Inicio, arriba del total del ingreso, como tarjeta plegable
                estilo app con su resumen de una línea; se abre dentro de
                su propia viñeta y sale de «Metas y patrimonio». */}
            {pinnedGoal && !isModuleOff("metas") && <CollapsibleCard flat tone="gold" className="mb-4 md:mb-6"
              title={<h2 className="font-display font-bold text-lg">{pinnedGoal.name} <span className="ml-1 inline-block whitespace-nowrap text-xs font-bold rounded-full px-2 py-0.5 bg-[var(--gold)] text-[#13262E]">★ 5</span></h2>}
              above={<p className="text-sm text-[var(--dim)] mt-1">{pinnedGoal.pct}% · {money(pinnedGoal.savedAmount)} de {money(pinnedGoal.targetAmount)} · {pinnedGoal.targetAmount-pinnedGoal.savedAmount>0?`Restan ${money(pinnedGoal.targetAmount-pinnedGoal.savedAmount)} para la meta`:"Meta alcanzada"}</p>}
            >
              <div className="h-2 bg-[var(--surface2)] rounded-full mt-2"><div className="h-full bg-[var(--green)] rounded-full" style={{width:`${pinnedGoal.pct}%`}} /></div>
              {pinnedPlan && pinnedPlan.status!=="cumplido" && <>
                {(pinnedPlan.monthsByPlan ?? 0)>0 && <p className="text-sm mt-2">Llegas en {pinnedPlan.monthsByPlan} {(pinnedPlan.monthsByPlan ?? 0)===1?"mes":"meses"}{pinnedGoal.savedAmount>0 && (pinnedPlan.monthsFromZero ?? 0)>0 ? ` · Desde cero: ${pinnedPlan.monthsFromZero} meses` : ""}</p>}
                {planMonthShortfall(pinnedPlan, data.fundMovements, s.currentMonth)>0 && <p className="text-sm mt-1">Te falta ahorrar este mes: <b className="whitespace-nowrap">{money(planMonthShortfall(pinnedPlan, data.fundMovements, s.currentMonth))}</b></p>}
              </>}
              <p className="text-sm mt-2">Importancia: {"★".repeat(pinnedGoal.importance ?? 3)}{"☆".repeat(5-(pinnedGoal.importance ?? 3))} {pinnedGoal.importance ?? 3} de 5 <button type="button" aria-label={`Cambiar la importancia de ${pinnedGoal.name}`} className="text-xs underline font-bold ml-1" onClick={()=>{setImpEditGoalId(impEditGoalId===pinnedGoal.id?null:pinnedGoal.id); setImpEditValue(String(pinnedGoal.importance ?? 3));}}>Cambiar</button></p>
              {impEditGoalId===pinnedGoal.id && renderImpEditor(pinnedGoal)}
              <div className="flex gap-2 mt-3">
                {pinnedPlan && <button type="button" aria-label={`Aportar a la meta ${pinnedGoal.name}`} className={btnPrimary+" flex-1"} onClick={()=>{setQuickGoal(quickGoal===pinnedGoal.id?null:pinnedGoal.id);setQuickGoalAmt("");setQuickGoalAcc("");setQuickGoalAccError("");}}>Aportar</button>}
                <button type="button" className={btnGhost+" flex-1"} onClick={()=>goTab("metas")}>Ver en Metas</button>
              </div>
              {pinnedPlan && quickGoal===pinnedGoal.id && renderQuickGoalForm(pinnedGoal)}
            </CollapsibleCard>}
            {/* Fondo fijado por importancia 5: igual que la meta fijada,
                justo después de ella y arriba del total del ingreso. */}
            {pinnedFund && !isModuleOff("fondos") && <CollapsibleCard flat tone="gold" className="mb-4 md:mb-6"
              title={<h2 className="font-display font-bold text-lg">{pinnedFund.name} <span className="ml-1 inline-block whitespace-nowrap text-xs font-bold rounded-full px-2 py-0.5 bg-[var(--gold)] text-[#13262E]">★ 5</span></h2>}
              above={<p className="text-sm text-[var(--dim)] mt-1">{pinnedFund.targetAmount ? `${fundPct(pinnedFund)}% · ${money(pinnedFund.balance)} de ${money(pinnedFund.targetAmount)} · ${pinnedFund.targetAmount-pinnedFund.balance>0?`Restan ${money(pinnedFund.targetAmount-pinnedFund.balance)} para el fondo`:"Meta alcanzada"}` : `${money(pinnedFund.balance)} · Sin meta`}</p>}
            >
              {pinnedFund.targetAmount ? <div className="h-2 bg-[var(--surface2)] rounded-full mt-2"><div className="h-full bg-[var(--green)] rounded-full" style={{width:`${fundPct(pinnedFund)}%`}} /></div> : null}
              {pinnedFund.targetDate && <p className="text-sm mt-2">Meta {fmtDate(pinnedFund.targetDate)}{(()=>{const need=fundNeedPerMonth(pinnedFund); return need!==null && need>0 ? ` · faltan ${money(need)}/mes` : "";})()}</p>}
              <p className="text-sm mt-2">Importancia: {"★".repeat(pinnedFund.importance ?? 3)}{"☆".repeat(5-(pinnedFund.importance ?? 3))} {pinnedFund.importance ?? 3} de 5 <button type="button" aria-label={`Cambiar la importancia de ${pinnedFund.name}`} className="text-xs underline font-bold ml-1" onClick={()=>{setImpEditFundId(impEditFundId===pinnedFund.id?null:pinnedFund.id); setImpEditFundValue(String(pinnedFund.importance ?? 3));}}>Cambiar</button></p>
              {impEditFundId===pinnedFund.id && renderFundImpEditor(pinnedFund)}
              <div className="flex gap-2 mt-3">
                <button type="button" aria-label={`Aportar al fondo ${pinnedFund.name}`} className={btnPrimary+" flex-1"} onClick={()=>{setQuickFundId(quickFundId===pinnedFund.id?null:pinnedFund.id);setQuickFundAmt("");setQuickFundAcc("");setQuickFundAccError("");}}>Aportar</button>
                <button type="button" aria-label={`Ver el detalle del fondo ${pinnedFund.name}`} className={btnGhost+" flex-1"} onClick={()=>setFundDetailId(pinnedFund.id)}>Ver el detalle</button>
                <button type="button" className={btnGhost+" flex-1"} onClick={()=>goTab("fondos")}>Ver en Fondos</button>
              </div>
              {quickFundId===pinnedFund.id && renderQuickFundForm(pinnedFund)}
              {renderFundPlan(pinnedFund, (amt: any, accId: any) => { setQuickFundId(pinnedFund.id); setQuickFundAmt(String(amt)); setQuickFundAcc(accId != null ? String(accId) : ""); setQuickFundAccError(""); })}
            </CollapsibleCard>}
            {/* Tandas fijadas por importancia 5 (2 o más): una sola sección
                que las agrupa; nace cerrada y se abre con «+» (decisión de
                Heriberto 2026-12-10). Con una sola en 5, la tarjeta sola
                de abajo. */}
            {pinnedTandas.length >= 2 && !isModuleOff("tandas") && (
            <div className="mb-4 md:mb-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display font-bold text-[15px]">{pinnedTandas.length} tandas fijadas</h2>
                <span className="flex items-center gap-2">
                  <span className="inline-block whitespace-nowrap text-xs font-bold rounded-full px-2 py-0.5 bg-[var(--gold)] text-[#13262E]">★ 5</span>
                  <button type="button" aria-expanded={pinnedTandasOpen} aria-label={pinnedTandasOpen ? "Ver menos tandas fijadas" : "Ver tandas fijadas"} onClick={() => setPinnedTandasOpen((v) => !v)} className="text-2xl leading-none font-bold w-8 h-8 flex items-center justify-center [touch-action:manipulation]">{pinnedTandasOpen ? "−" : "+"}</button>
                </span>
              </div>
              <div className="flex flex-wrap mt-2.5">
                {pinnedTandas.map((t: any) => (
                  <button key={t.id} type="button" aria-label={`Ver el detalle de la tanda ${t.name}`} onClick={() => openTandaDetail(t.id)} className="flex-1 min-w-[30%] text-center py-1 [touch-action:manipulation]">
                    <span className="block text-xs text-[var(--dim)] truncate">{t.name}</span>
                    <span className="block font-display font-bold text-[15px] leading-tight">Periodo {tandaCurrentPeriod(t, todayISO())}</span>
                  </button>
                ))}
                {pinnedTandas.length === 2 && (
                  <div className="flex-1 min-w-[30%] text-center py-1">
                    <p className="text-xs text-[var(--dim)]">Importancia</p>
                    <p className="font-display font-bold text-[15px] leading-tight">5 de 5</p>
                  </div>
                )}
              </div>
              {pinnedTandasOpen && (<div>
              {pinnedTandas.map((t: any) => (
                <div key={t.id}>
                  <button type="button" aria-label={`Ver el detalle de la tanda ${t.name}`} onClick={()=>openTandaDetail(t.id)} className="w-full text-left py-3">
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block font-display font-bold text-base">{t.name} <span className="text-sm">★★★★★ 5 de 5</span></span>
                        <span className="block text-sm text-[var(--dim)] mt-0.5">{t.participantCount} participantes · {money(t.amountPerQuincena)} por {t.frequency==="semanal"?"semana":t.frequency==="mensual"?"mes":"quincena"} · inicio {fmtDate(t.startDate)}</span>
                      </span>
                      <span aria-hidden="true" className="text-[var(--dim)] text-xl leading-none shrink-0">›</span>
                    </span>
                  </button>
                  <p className="text-sm mt-1">Importancia: {"★".repeat(t.importance ?? 3)}{"☆".repeat(5-(t.importance ?? 3))} {t.importance ?? 3} de 5 {tandaPerms(t).canChangeImportance && <button type="button" aria-label={`Cambiar la importancia de ${t.name}`} className="text-xs underline font-bold ml-1" onClick={()=>openTandaImpEditor(t)}>Cambiar</button>}</p>
                  {renderTandaImpEditor(t)}
                </div>
              ))}
              <div className="flex gap-2 mt-3">
                <button type="button" className={btnGhost+" flex-1"} onClick={()=>goTab("tandas")}>Ir a Tandas</button>
              </div>
              </div>)}
            </div>)}
            {/* Tanda fijada por importancia 5: igual que el fondo fijado,
                justo después de él y arriba del total del ingreso. */}
            {pinnedTanda && !isModuleOff("tandas") && (
            <div className="mb-4 md:mb-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display font-bold text-[15px]">{pinnedTanda.name}</h2>
                <span className="flex items-center gap-2">
                  <span className="inline-block whitespace-nowrap text-xs font-bold rounded-full px-2 py-0.5 bg-[var(--gold)] text-[#13262E]">★ 5</span>
                  <button type="button" aria-expanded={pinnedTandaOpen} aria-label={pinnedTandaOpen ? `Ver menos ${pinnedTanda.name}` : `Ver ${pinnedTanda.name}`} onClick={() => setPinnedTandaOpen((v) => !v)} className="text-2xl leading-none font-bold w-8 h-8 flex items-center justify-center [touch-action:manipulation]">{pinnedTandaOpen ? "−" : "+"}</button>
                </span>
              </div>
              <button type="button" aria-label={`Ver el detalle de la tanda ${pinnedTanda.name}`} onClick={() => openTandaDetail(pinnedTanda.id)} className="flex w-full mt-2.5 [touch-action:manipulation]">
                <span className="flex-1 text-center py-1">
                  <span className="block text-xs text-[var(--dim)]">Periodo</span>
                  <span className="block font-display font-bold text-[15px] leading-tight">{tandaCurrentPeriod(pinnedTanda, todayISO())} de {pinnedTanda.participantCount}</span>
                </span>
                <span className="flex-1 text-center py-1">
                  <span className="block text-xs text-[var(--dim)]">Participantes</span>
                  <span className="block font-display font-bold text-[15px] leading-tight">{pinnedTanda.participantCount}</span>
                </span>
                <span className="flex-1 text-center py-1">
                  <span className="block text-xs text-[var(--dim)]">Por {pinnedTanda.frequency==="semanal"?"semana":pinnedTanda.frequency==="mensual"?"mes":"quincena"}</span>
                  <span className="block font-display font-bold text-[15px] leading-tight">{money(pinnedTanda.amountPerQuincena)}</span>
                </span>
              </button>
              {pinnedTandaOpen && (<div>
              <p className="text-sm mt-2">Importancia: {"★".repeat(pinnedTanda.importance ?? 3)}{"☆".repeat(5-(pinnedTanda.importance ?? 3))} {pinnedTanda.importance ?? 3} de 5 {tandaPerms(pinnedTanda).canChangeImportance && <button type="button" aria-label={`Cambiar la importancia de ${pinnedTanda.name}`} className="text-xs underline font-bold ml-1" onClick={()=>openTandaImpEditor(pinnedTanda)}>Cambiar</button>}</p>
              {renderTandaImpEditor(pinnedTanda)}
              <div className="flex gap-2 mt-3">
                <button type="button" aria-label={`Ver el detalle de la tanda ${pinnedTanda.name}`} className={btnPrimary+" flex-1"} onClick={()=>openTandaDetail(pinnedTanda.id)}>Ver el detalle</button>
                <button type="button" className={btnGhost+" flex-1"} onClick={()=>goTab("tandas")}>Ir a Tandas</button>
              </div>
              </div>)}
            </div>)}
            {/* Apartados 50/30/20 en Inicio (viñeta delgada, previa
                aprobada 2026-12-16): Nec./Entr./Aho. centrados con su
                % y detalle en popup; solo si el hogar activó el
                interruptor en Configuración (apagado por defecto: sin
                viñeta, Inicio no se amontona). Nace en la quincena en
                curso; el detalle completo vive en Análisis. */}
            {!isModuleOff("analisis") && data.household.apartadosEnabled && (
            <div className="mb-4 md:mb-6">
              <ApartadosCard compact householdId={data.household.id} month={s.currentMonth} defaultPeriod={Number(todayISO().slice(8, 10)) <= 15 ? "q1" : "q2"} onOpenDetail={() => goFinanzas("apartados")} />
            </div>
            )}
            {/* Tarjeta principal quieta (propuesta Unslop): Disponible en
                36 px, flujo del mes y variación contra el mes anterior,
                calculada de monthlySeries. Al tocarla se abre la ventana
                «Resumen del mes», como antes hacía la banda. */}
            <button type="button" aria-label="Ver el resumen completo del mes" onClick={()=>setShowSummary(true)} className="block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
              <span className="flex items-center justify-between gap-2 text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]"><span>Disponible · {fmtMonth(s.currentMonth).toUpperCase()}</span><span aria-label={`Moneda del hogar: ${getHouseholdCurrency()}`}>{getHouseholdCurrency()}</span></span>
              <span className="block font-display text-4xl font-extrabold leading-tight mt-1">{money2(s.availableFree)}</span>
              <span className="block text-sm text-[var(--dim)] mt-1">{saldoRealSubline(s.availableFree, s.totalInFunds, money2)}</span>
              <span className="mt-4 grid grid-cols-3 gap-2 text-center">
                <span className="block"><span className="block text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Entradas</span><span className="block font-display text-base font-bold text-[var(--green)]">{money(s.monthIncome)}</span></span>
                <span className="block"><span className="block text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Salidas</span><span className="block font-display text-base font-bold text-[var(--red)]">{money(s.monthExpense)}</span></span>
                <span className="block"><span className="block text-[11px] font-semibold tracking-wide uppercase text-[var(--gold-text)]">Neto</span><span className="block font-display text-base font-bold">{money(s.monthNet)}</span></span>
              </span>
              {activeGoalPlans.length>0 && !isModuleOff("metas") && <span className="block text-[13px] mt-3">Te queda del mes: <b className="whitespace-nowrap">{money(monthRemaining)}</b>{monthShortfall>0 && <> · Te falta ahorrar este mes: <b className="whitespace-nowrap">{money(monthShortfall)}</b></>}</span>}
              {netVar && <span className="block text-[13px] text-[var(--dim)] mt-3">{netVar.diff>0?`Neto ${money(netVar.diff)} más que en ${netVar.prevName}`:netVar.diff<0?`Neto ${money(-netVar.diff)} menos que en ${netVar.prevName}`:`Neto igual que en ${netVar.prevName}`}</span>}
            </button>

            {data.totalMovements>0 && (
            <div className="grid md:grid-cols-2 gap-4 md:gap-6 mt-4 md:mt-6">
              <div>
                <h2 className="font-display font-bold text-lg">Gasto por categoría · <span className="whitespace-nowrap"><svg className="inline-block align-[-2px] text-[var(--dim)]" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> {fmtMonthShort(s.currentMonth)}</span></h2>
                                <Suspense fallback={DonutFallback}><CategoryChart data={data.personal.byCategory} detailOpen={catDetail!==null} palette={DONUT_PALETTE_INICIO} large reserveLine minIconPct={5} onSelect={(d: any)=>setCatDetail({categoryId:d.categoryId,name:d.name,total:d.total,month:s.currentMonth,pct:d.pct})} /></Suspense>
              </div>
              <div>
                <h2 className="font-display font-bold text-lg">Ingresos vs gastos · 3 meses atrás</h2>
                <Suspense fallback={BarsFallback}><MonthlyChart series={s.monthlySeries} currentMonth={s.currentMonth} todayMonth={todayISO().slice(0,7)} inicio onSelect={(kind: any,month: any,label: any)=>setIncExpDetail({kind,month,label})} /></Suspense>
              </div>
            </div>
            )}
            {/* Paso 3: la tarjeta de movimientos es contenido de Movimientos;
                con Movimientos apagado no se muestra (su botón Nuevo abre el
                formulario de gasto). */}
            {!isModuleOff("movimientos") && (<HomeMovementsCard
              month={s.currentMonth}
              monthLabel={fmtMonth(s.currentMonth)}
              onMonthChange={setViewMonth}
              monthsWithMovements={monthsWithMovs}
              summary={homeMovSummary}
              groups={groupHomeMovementsByCategory(
                groupSplitMovements(homeMovs as (SplittableMovement & { categoryId: number | null; subcategory?: string | null })[]),
                {
                  getCatName,
                  getAccName,
                  movTitle,
                  fmtDate,
                  typeLabel: (t: string) => TYPE_LABEL[t] || t,
                  palette: DONUT_PALETTE_INICIO,
                  donutCategoryIds: (data.personal?.byCategory ?? []).map((c: any) => c.categoryId ?? null),
                },
              ).groups}
              hasAnyMovements={data.totalMovements>0}
              showAll={showAllHomeMovs}
              onToggleShowAll={()=>setShowAllHomeMovs((v: any)=>!v)}
              onNewMovement={openInicioMovement}
            />)}
            <div className="grid md:grid-cols-2 gap-4 md:gap-6 mt-4 md:mt-6">
              {data.budgets.filter((b: any)=>b.month===s.currentMonth).length===0 || isModuleOff("presupuestos") ? null : (
              <CollapsibleCard flat title={<h2 className="font-display font-bold text-lg">Presupuestos</h2>} above={<p className="text-sm text-[var(--dim)] mt-1">Total {money(monthBudgetsSum.total)} · Gastado {money(monthBudgetsSum.spent)}</p>}>
                {data.budgets.filter((b: any)=>b.month===s.currentMonth).map((b: any)=>(
                  <div key={b.id} className="mt-3"><button type="button" aria-label={`Pagar del presupuesto de ${getCatName(b.categoryId)}${b.subcategory?` · ${b.subcategory}`:""}`} className="w-full text-left" onClick={()=>{ if(isModuleOff("movimientos")) return; setQuickBud(quickBud===b.id?null:b.id);setQuickBudAmt("");setQuickBudAcc(cashDefaultId);setQuickBudAccError("");setPayBudAssignPendingSql(false);}}><div className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0">{getCatName(b.categoryId)}{b.subcategory?` · ${b.subcategory}`:""} · {b.visibility==="shared"?"Compartido":"Privado"}</span><span className="flex items-center gap-1 shrink-0"><b className="text-base whitespace-nowrap">{money(b.spent)} / {money(b.amount)}</b>{!isModuleOff("movimientos") && <span aria-hidden="true" className="text-[var(--dim)]">›</span>}</span></div><div className="h-2 bg-[var(--surface2)] rounded-full mt-1 overflow-hidden"><div className={`h-full rounded-full ${b.pct>=100?"bg-[var(--red)]":"bg-[var(--accent)]"}`} style={{width:`${Math.min(100,b.pct)}%`}} /></div></button><div className="flex items-center justify-between gap-2 mt-1">{b.remaining<0?<p className="text-[13px] font-bold text-[var(--red)]">Sobrepasado por {money(-b.remaining)} · {b.pct}% usado</p>:<p className="text-[13px] text-[var(--dim)]">Restan {money(b.remaining)} · {b.pct}% usado</p>}{b.remaining!==0 && <button type="button" aria-label={`Consejo para ${getCatName(b.categoryId)}${b.subcategory?` · ${b.subcategory}`:""}`} className="shrink-0 w-7 h-7 rounded-full bg-[var(--surface2)] border border-[var(--border)] flex items-center justify-center text-[var(--gold-text)]" onClick={()=>openCoquitoForBudget(b,b.remaining<0?"excedido":"sobrante")}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg></button>}</div>{quickBud===b.id && !isModuleOff("movimientos") && (<form className="mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)] space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault(); if(!quickBudAmt||Number(quickBudAmt)<=0) return; if(data.accounts.length>0 && !quickBudAcc){ setQuickBudAccError("Seleccione la cuenta de donde se descuenta."); return; } payBudget.mutate({categoryId:b.categoryId,categoryName:getCatName(b.categoryId),subcategory:b.subcategory??undefined,budgetId:todayISO().slice(0,7)===b.month?b.id:undefined,visibility:b.visibility,amount:Number(quickBudAmt),accountId:quickBudAcc?Number(quickBudAcc):null});}}><p className="font-display font-bold text-sm">Pagar · {getCatName(b.categoryId)}{b.subcategory?` · ${b.subcategory}`:""}</p><div><Label htmlFor={`qb-amt-${b.id}`}>Importe ($)</Label><input id={`qb-amt-${b.id}`} autoFocus aria-label={`Importe a pagar del presupuesto de ${getCatName(b.categoryId)}`} type="number" min="0.01" step="0.01" required className={inputCls+" text-lg font-bold"} value={quickBudAmt} onChange={e=>setQuickBudAmt(e.target.value)} /></div><div><Label htmlFor={`qb-acc-${b.id}`}>¿De dónde se descuenta?</Label><select id={`qb-acc-${b.id}`} aria-label="Cuenta de donde se descuenta el pago del presupuesto" className={inputCls} value={quickBudAcc} onChange={e=>{setQuickBudAcc(e.target.value); setQuickBudAccError("");}}>{data.accounts.length>0?<option value="">Seleccione la cuenta</option>:<option value="">Efectivo</option>}{data.accounts.map((a: any)=><option key={a.id} value={a.id}>{accOptionLabel(a)}</option>)}</select></div>{quickBudAccError && <p className="text-sm text-[var(--red)]">{quickBudAccError}</p>}{payBudget.error && <p className="text-sm text-[var(--red)]">{String(payBudget.error)}</p>}{payBudAssignPendingSql && <p className="text-sm text-[var(--red)]">La asignación al presupuesto se guardará cuando se ejecute el SQL pendiente (supabase/add-movement-budget-assignment.sql).</p>}<div className="flex gap-2"><button className={btnPrimary+" flex-1"} disabled={payBudget.isPending||!quickBudAmt}>{payBudget.isPending?"Guardando…":"Guardar pago"}</button><button type="button" className={btnGhost} onClick={()=>setQuickBud(null)}>Cancelar</button></div></form>)}
                  </div>
                ))}
              </CollapsibleCard>
              )}
              {/* Paso 3: la tarjeta junta dos módulos. Si ambos están apagados
                  no se muestra; si solo uno está apagado, se esconde su parte. */}
              {(!isModuleOff("metas") || !isModuleOff("patrimonio")) && ( 
              <CollapsibleCard
                flat
                title={<h2 className="font-display font-bold text-lg">Metas y patrimonio</h2>}
                above={<>
                <div className="border-t border-[var(--border)] mt-3 pt-3 flex justify-between gap-2"><span className="text-sm">Patrimonio neto</span>{/* Un paso por encima de las cifras de Entradas, Salidas y Neto (font-display text-lg font-extrabold): con las mismas clases el cambio no se percibía (Heriberto 2026-11-18); shrink-0 es solo para que no se apriete en la fila. */}<b className="font-display text-lg font-extrabold whitespace-nowrap shrink-0">{money2(s.netWorth)}</b></div>
                <p className="text-xs text-[var(--dim)]">Activos {money(s.totalAssets)} − Pasivos {money(s.totalLiabilities)}.</p>
                {data.goals.length>0 && !isModuleOff("metas") && <p className="text-xs text-[var(--dim)]">Metas: {money(goalsSum.saved)} ahorrado de {money(goalsSum.target)} · {data.goals.length} {data.goals.length===1?"meta":"metas"}</p>}
                </>}
                below={<>
                {data.patrimony.length>3 && !isModuleOff("patrimonio") && <button type="button" aria-label="Ver todo el patrimonio" className="text-sm font-bold underline mt-2" onClick={()=>goTab("patrimonio")}>Ver todos</button>}
                {data.patrimony.length===0 && !isModuleOff("patrimonio") && <button type="button" aria-label="Agregar patrimonio" className={btnPrimary+" mt-2"} onClick={()=>goToForm("patrimonio","pat-value")}>+ Agregar patrimonio</button>}
                {data.goals.length===0 && !isModuleOff("metas") && <button type="button" aria-label="Agregar meta" className={btnPrimary+" mt-2"} onClick={()=>goToForm("metas","goal-target")}>+ Agregar meta</button>}
                </>}
              >
                {!isModuleOff("metas") && data.goals.filter((g: any)=>g.id!==pinnedGoal?.id).slice(0,3).map((g: any)=>{ const gPlan=data.goalPlans.find((p: any)=>p.goalId===g.id); return <div key={g.id} className="mt-3"><button type="button" aria-label={gPlan?`Aportar a la meta ${g.name}`:`La meta ${g.name} no tiene plan de ahorro`} className="w-full text-left" onClick={()=>{ if(!gPlan) return; setQuickGoal(quickGoal===g.id?null:g.id);setQuickGoalAmt("");setQuickGoalAcc("");setQuickGoalAccError("");}}><div className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0">{g.name}{!gPlan && <span className="ml-2 text-xs font-semibold text-[var(--gold-text)]">Sin plan</span>}</span><span className="flex items-center gap-1 shrink-0"><b>{g.pct}%</b><span aria-hidden="true" className="text-[var(--dim)]">›</span></span></div><div className="h-2 bg-[var(--surface2)] rounded-full mt-1"><div className="h-full bg-[var(--green)] rounded-full" style={{width:`${g.pct}%`}} /></div><p className="text-[13px] text-[var(--dim)]">{money(g.savedAmount)} de {money(g.targetAmount)}{g.targetDate?` · meta ${fmtDate(g.targetDate)}`:""} · {g.targetAmount-g.savedAmount>0?`Restan ${money(g.targetAmount-g.savedAmount)} para la meta`:"Meta alcanzada"}{!gPlan && " · Arme el plan en Metas para aportar"}</p></button>{quickGoal===g.id && gPlan && renderQuickGoalForm(g)}
                </div>; })}
                {!isModuleOff("patrimonio") && data.patrimony.slice(0,3).map((p: any)=><div key={p.id} className="mt-2"><button type="button" aria-label={`Actualizar el valor de ${p.name}`} className="w-full text-left flex justify-between gap-2 text-sm" onClick={()=>{setQuickPat(quickPat===p.id?null:p.id);setQuickPatVal(String(p.value));}}><span className="min-w-0">{p.name} · {p.kind==="asset"?"Activo":"Pasivo"}</span><b className="shrink-0 whitespace-nowrap">{money(p.value)}</b></button>{quickPat===p.id && (<form className="mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)] space-y-2" onSubmit={(e:FormEvent)=>{e.preventDefault(); updatePat.mutate({id:p.id,name:p.name,kind:p.kind,category:p.category,value:Number(quickPatVal)||0,owner:p.owner});}}><p className="font-display font-bold text-sm">Actualizar · {p.name}</p><div><Label htmlFor={`qp-val-${p.id}`}>Valor ($)</Label><input id={`qp-val-${p.id}`} autoFocus aria-label={`Nuevo valor de ${p.name}`} type="number" min="0" step="0.01" required className={inputCls+" text-lg font-bold"} value={quickPatVal} onChange={e=>setQuickPatVal(e.target.value)} /></div>{updatePat.error && <p className="text-sm text-[var(--red)]">{String(updatePat.error)}</p>}<div className="flex gap-2"><button className={btnPrimary+" flex-1"} disabled={updatePat.isPending}>{updatePat.isPending?"Guardando…":"Guardar valor"}</button><button type="button" className={btnGhost} onClick={()=>setQuickPat(null)}>Cancelar</button></div></form>)}
                </div>)}
              </CollapsibleCard>
              )}
              {/* Paso 3: con Fondos apagado no se muestra la tarjeta. */}
              {data.funds.length===0 || isModuleOff("fondos") ? null : (
              <CollapsibleCard
                flat
                title={<h2 className="font-display font-bold text-lg">Fondos</h2>}
                above={<p className="text-sm text-[var(--dim)] mt-1">Fondos: {money(data.funds.reduce((s: any,f: any)=>s+f.balance,0))} apartados · {data.funds.length} {data.funds.length===1?"fondo":"fondos"}</p>}
                below={<button type="button" aria-label="Ver todos los fondos" className="text-sm font-bold underline mt-2" onClick={()=>goTab("fondos")}>Ver en Fondos</button>}
                toggleLabel="Fondos"
              >
                {data.funds.filter((f: any)=>f.id!==pinnedFund?.id).slice(0,3).map((f: any)=>{ const pct=fundPct(f); return <div key={f.id} className="mt-3"><button type="button" aria-label={`Ver el detalle del fondo ${f.name}`} className="w-full text-left" onClick={()=>{setFundDetailId(f.id);}}><div className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0">{f.name}</span><span className="flex items-center gap-1 shrink-0"><b>{f.targetAmount?`${pct}%`:money(f.balance)}</b><span aria-hidden="true" className="text-[var(--dim)]">›</span></span></div>{f.targetAmount ? <div className="h-2 bg-[var(--surface2)] rounded-full mt-1"><div className="h-full bg-[var(--green)] rounded-full" style={{width:`${pct}%`}} /></div> : null}<p className="text-[13px] text-[var(--dim)]">{f.targetAmount?`${money(f.balance)} de ${money(f.targetAmount)}`:`${money(f.balance)}`}{f.targetDate?` · meta ${fmtDate(f.targetDate)}`:""}{f.targetAmount?(f.targetAmount-f.balance>0?` · Restan ${money(f.targetAmount-f.balance)} para el fondo`:" · Meta alcanzada"):" · Sin meta"}</p></button>
                </div>; })}
              </CollapsibleCard>
              )}
              {/* Paso 3: con Tandas apagado no se muestra la tarjeta. */}
              {!isModuleOff("tandas") && <HomeTandasCard tandas={allTandas} onOpenDetail={openTandaDetail} onGoTandas={()=>goTab("tandas")} />}
            </div>

          </section>
        );
}
