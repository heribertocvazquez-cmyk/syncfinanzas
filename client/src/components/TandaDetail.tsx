import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { warmUpOcr } from "../lib/ocr";
import { CollapsibleCard } from "./CollapsibleCard";
import { ComprobanteVerificado } from "./ComprobanteVerificado";
import { OcrDetail } from "./OcrDetail";
import { fmtDate, money, money2, todayISO } from "../lib/format";
import { Stars, Label, inputCls, btnPrimary, btnGhost } from "../lib/uiShared";
import { tandaCalendarSummary, tandaPaymentsSummary } from "../lib/cardSummaries";
import type { ReceiptDateCheck, ReceiptRead } from "../lib/smart";
import type { Tanda } from "./TandaCard";

// Detalle completo de una tanda creada (decisión de Heriberto 2026-11-18):
// todo el desglose de seguimiento — sorteo, reunión con pase de lista,
// saldos separados, multas, participantes con agregar/invitar, calendario
// del mes, calendario de entregas, pagos por participante y calificación
// del organizador — vive DENTRO de la tanda y se abre desde su tarjeta
// compacta. Antes este bloque se pintaba en línea debajo del formulario
// de creación en el módulo Tandas. Sin cambios de campos ni de lógica:
// solo se mueve de sitio. Las secciones que pueden estar vacías muestran
// un mensaje visible al abrirse, para que el «+» / «−» siempre tenga un
// efecto visible (reporte de Heriberto 2026-11-18).

export type TandaPerms = {
  isAdmin: boolean;
  myParticipantId: number | null;
  // Dos números por persona (2026-12-15): todas las filas propias
  // activas. Las pruebas de render viejas pueden no traerla: se repliega
  // a [myParticipantId] donde se usa.
  myParticipantIds?: number[];
  isParticipant: boolean;
  canManage: boolean;
  // Importancia 1–5 (decisión de Heriberto 2026-12-10): la mueven los
  // roles activos de la tanda (rango >= 2); el participante común solo la ve.
  canChangeImportance: boolean;
  canTreasury: boolean;
  // Candado de pago (2026-11-26): solo Organizador y Tesorero verifican
  // pagos; el Suplente tiene rango 2 pero no verifica.
  canVerify: boolean;
  isOwn: (participantId: number) => boolean;
};
export type TandaInviteSend = { emailSent: boolean; emailConfigured: boolean; inviteUrl: string };
export type TandaProofItem = {
  file: File | null; preview: string; detail: ReceiptRead | null; error: string;
  // Foto ya capturada en memoria al elegirla (2026-12-30): en el teléfono
  // el File del selector puede dejar de leerse entre la revisión y la
  // confirmación («No se pudo leer el archivo» en Android e iPhone, con
  // el importe ya leído). Al confirmar se guardan estos bytes, nunca se
  // vuelve a leer el archivo original. null = no se pudo capturar al
  // elegirla; undefined = revisión vieja sin captura (repliegue al File).
  proof?: { dataBase64: string; mimeType: string } | null;
};
export type TandaProofReview = {
  tandaId: number; participantId: number; participantName: string; quincenaIndex: number;
  items: TandaProofItem[]; paidDate: string;
  // Comprobante compartido (2026-12-15): filas que este comprobante
  // puede cubrir además de participantId, y la casilla «Aplicar este
  // comprobante a mis dos números». applyBoth null = automático según el
  // importe leído (marcada si se acerca al doble de la cuota).
  alsoParticipantIds?: number[];
  applyBoth?: boolean | null;
  // Descuento desde una cuenta elegida (2026-12-02): null = no descontar
  // de ninguna cuenta (por defecto, el comportamiento actual).
  accountId: number | null;
  busy: boolean; notice: string; dateCheck: ReceiptDateCheck | null;
};

// Comprobantes de un pago (hasta 3 fotos): la suma de los importes leídos
// de cada foto es lo que se compara con el monto de la tanda; si alguna
// foto no se leyó, la suma queda desconocida (null) y aplica el camino de
// siempre (confirmar con las fotos, verifica el organizador).
export function tandaProofReadAmounts(items: TandaProofItem[]): (number | null)[] {
  return items.map((it) => (it.detail && typeof it.detail.total === "number" && it.detail.total > 0 ? it.detail.total : null));
}
export function tandaProofSumOf(amounts: (number | null)[]): number | null {
  if (amounts.length === 0 || amounts.some((a) => a == null)) return null;
  let sum = 0;
  for (const a of amounts) sum += a ?? 0;
  return Math.round(sum * 100) / 100;
}
export function tandaProofSum(items: TandaProofItem[]): number | null {
  return tandaProofSumOf(tandaProofReadAmounts(items));
}
// Dos números por persona (2026-12-15): la segunda fila de un correo se
// rotula «segundo número» (se deriva: es la fila de id mayor con ese
// correo; no se guarda nada nuevo).
export function isSecondNumberRow(td: Tanda, pt: Tanda["participants"][number]): boolean {
  const email = (pt.email || "").trim().toLowerCase();
  if (!email) return false;
  const rows = td.participants.filter((o) => (o.email || "").trim().toLowerCase() === email);
  return rows.length > 1 && pt.id === Math.max(...rows.map((o) => o.id));
}
// Filas que un comprobante puede cubrir además de la de pt en ese
// periodo: la otra fila del mismo correo que debe (no es la receptora
// ni ya pagó). En el caso de la tesorera cubriendo su número y el de
// otra persona, el candidato lo arma quien registra desde «Pagar» con
// rango >= 2; aquí solo se ofrece el segundo número de la misma persona.
export function alsoCandidatesFor(td: Tanda, pt: Tanda["participants"][number], c: Tanda["calendar"][number]): number[] {
  const email = (pt.email || "").trim().toLowerCase();
  if (!email) return [];
  return td.participants
    .filter((o) => o.id !== pt.id && (o.email || "").trim().toLowerCase() === email && o.excluded !== 1)
    .filter((o) => c.receiverId !== o.id)
    .filter((o) => td.payments.find((x) => x.participantId === o.id && x.quincenaIndex === c.index)?.status !== "paid")
    .map((o) => o.id);
}
// Identidad de una foto de comprobante sin el token de firma
// (2026-12-16): la URL firmada de Supabase lleva un token que cambia
// en cada firma, así que la misma foto compartida llegaba con URL
// distinta en cada pago y «Por verificar» no agrupaba en vivo (las
// pruebas traían la URL literal idéntica y lo enmascararon). La ruta
// sin la consulta identifica la foto: cada clave de almacén es única.
export function proofIdentity(url: string | null | undefined): string | null {
  if (!url) return null;
  const path = url.split("?")[0]!;
  return path || null;
}
// Pago compartido ya guardado: otro pago del mismo periodo con la misma
// foto (misma ruta, token aparte) y el mismo importe leído completo.
// Sirve para comparar contra el doble y agrupar «Por verificar».
export function sharedSiblingIds(td: Tanda, participantId: number, quincenaIndex: number): number[] {
  const pay = td.payments.find((x) => x.participantId === participantId && x.quincenaIndex === quincenaIndex);
  if (!pay || pay.status !== "paid" || !pay.proofUrl) return [];
  const mine = proofIdentity(pay.proofUrl);
  return td.payments
    .filter((x) => x.participantId !== participantId && x.quincenaIndex === quincenaIndex && x.status === "paid" && proofIdentity(x.proofUrl) === mine && x.proofAmount != null && pay.proofAmount != null && Math.abs(x.proofAmount - pay.proofAmount) <= 0.51)
    .map((x) => x.participantId);
}
// Fotos de un pago ya guardado: las nuevas (proofUrls/proofAmounts) o la
// única de antes (proofUrl/proofAmount). Las pruebas de render viejas
// construyen pagos sin los campos nuevos; sin este repliegue, el barrido
// las rompería.
export function proofUrlsOf(pay: { proofUrls?: string[]; proofUrl?: string | null } | null | undefined): string[] {
  if (!pay) return [];
  if (Array.isArray(pay.proofUrls)) return pay.proofUrls;
  return pay.proofUrl ? [pay.proofUrl] : [];
}
export function proofAmountsOf(pay: { proofAmounts?: (number | null)[]; proofAmount?: number | null; proofUrl?: string | null } | null | undefined): (number | null)[] {
  if (!pay) return [];
  if (Array.isArray(pay.proofAmounts)) return pay.proofAmounts;
  return pay.proofAmount != null ? [pay.proofAmount] : (pay.proofUrl ? [null] : []);
}
export type TandaMutation<V> = {
  mutate: (v: V, opts?: { onSuccess?: () => void }) => void;
  isPending: boolean;
  error: Error | null;
};
type StrMap = Record<number, string>;
type SetStrMap = Dispatch<SetStateAction<Record<number, string>>>;

export type TandaDetailDeps = {
  drawSel: Record<number, "random" | "weighted">;
  setDrawSel: Dispatch<SetStateAction<Record<number, "random" | "weighted">>>;
  fundAmount: StrMap; setFundAmount: SetStrMap;
  fundNote: StrMap; setFundNote: SetStrMap;
  partName: StrMap; setPartName: SetStrMap;
  partCard: StrMap; setPartCard: SetStrMap;
  cardInput: StrMap; setCardInput: SetStrMap;
  tInvEmail: StrMap; setTInvEmail: SetStrMap;
  tInvName: StrMap; setTInvName: SetStrMap;
  tInvResult: Record<number, TandaInviteSend>;
  tJoinName: StrMap; setTJoinName: SetStrMap;
  // Correo de la sesión actual (minúsculas): solo la persona invitada
  // (sesión con el correo invitado) ve Aceptar/Rechazar en una invitación
  // de tanda pendiente. Quien la mandó u otra persona ve solo el estado
  // con Reenviar; el servidor vuelve a verificar el correo al responder.
  myEmail: string;
  rateName: StrMap; setRateName: SetStrMap;
  rateStars: StrMap; setRateStars: SetStrMap;
  rateComment: StrMap; setRateComment: SetStrMap;
  tandaProofReview: TandaProofReview | null;
  setTandaProofReview: Dispatch<SetStateAction<TandaProofReview | null>>;
  // Cuentas del hogar activo para el selector «¿De qué cuenta sale?».
  tandaAccounts: { id: number; name: string }[];
  mpOrders: Record<string, string>;
  mpOrderKey: (tandaId: number, quincenaIndex: number) => string;
  mpClearOrder: (tandaId: number, quincenaIndex: number) => void;
  copiedLink: string;
  copyLink: (url: string) => void;
  tandaInviteMessage: (url: string, tandaName: string) => string;
  setReceiptView: (url: string | null) => void;
  pickTandaProof: (v: { tandaId: number; participantId: number; participantName: string; quincenaIndex: number; files: File[]; prevAccountId?: number | null; alsoParticipantIds?: number[]; applyBothDefault?: boolean }) => void;
  confirmTandaProof: () => void;
  delTanda: TandaMutation<number>;
  drawTanda: TandaMutation<{ id: number; mode: "random" | "weighted" }>;
  setPay: TandaMutation<{ tandaId: number; participantId: number; quincenaIndex: number; status: "paid" | "pending" | "late" }>;
  addFine: TandaMutation<{ tandaId: number; participantId: number; quincenaIndex: number; reason: "retardo" | "falta" }>;
  verifyPay: TandaMutation<{ tandaId: number; participantId: number; alsoParticipantIds?: number[]; quincenaIndex: number; verified: boolean }>;
  addFundEntry: TandaMutation<{ tandaId: number }>;
  // La multa se paga con comprobante (candado 2026-11-26): el archivo va
  // aquí y App lo convierte a base64 como el comprobante de pago.
  payFine: TandaMutation<{ tandaId: number; fineId: number; file: File }>;
  verifyFine: TandaMutation<{ tandaId: number; fineId: number; verified: boolean }>;
  // Destino del turno del excluido (D1, 2026-11-26): reasignación a un
  // participante activo, o reemplazo nuevo aprobado por el Organizador.
  reassignTurn: TandaMutation<{ tandaId: number; excludedParticipantId: number; newParticipantId: number }>;
  addReplacement: TandaMutation<{ tandaId: number; excludedParticipantId: number; name: string; email?: string; cardLast4?: string }>;
  setRole: TandaMutation<{ tandaId: number; participantId: number; role: "organizador" | "tesorero" | "suplente" | "participante" }>;
  setFixed: TandaMutation<{ tandaId: number; participantId: number; number: number | null }>;
  voteExclude: TandaMutation<{ tandaId: number; targetParticipantId: number; vote?: "excluir" | "no" }>;
  removePart: TandaMutation<number>;
  // cardLast4 null quita la tarjeta simulada (2026-11-26).
  setCard: TandaMutation<{ id: number; cardLast4: string | null }>;
  addPart: TandaMutation<{ tandaId: number; name: string; cardLast4?: string }>;
  // Segundo número (2026-12-15): solo el organizador lo coloca; el
  // servidor es el candado (rango 3), aquí solo se muestra el botón.
  addSecond: TandaMutation<{ tandaId: number; participantId: number }>;
  // Cambiar la fecha de inicio (2026-12-16): solo el organizador; el
  // servidor es el candado (rango 3), aquí solo se muestra el editor.
  setStartDate: TandaMutation<{ tandaId: number; startDate: string }>;
  // Pasar mi número (2026-12-17): solo el organizador pasa su propia
  // fila a otra persona que ya participa; el servidor es el candado.
  transferNumber?: TandaMutation<{ tandaId: number; participantId: number; toParticipantId: number }>;
  createTandaInv: TandaMutation<{ tandaId: number }>;
  respondTandaInv: TandaMutation<{ id: number; accept: boolean }>;
  resendInv: TandaMutation<{ kind: "tanda"; invitationId: number; tandaId: number }>;
  cancelTandaInv: TandaMutation<number>;
  confirmDelivery: TandaMutation<{ tandaId: number; quincenaIndex: number; receiverId: number | null; by: "organizador" | "receptor" }>;
  uploadProof: TandaMutation<{ tandaId: number; participantId: number; alsoParticipantIds?: number[]; quincenaIndex: number; files: File[]; proofs?: ({ dataBase64: string; mimeType: string } | null)[]; paidDate: string; readAmounts: (number | null)[]; accountId?: number | null }>;
  remindPay: TandaMutation<{ tandaId: number; participantId: number; quincenaIndex: number }>;
  createMpOrder: TandaMutation<{ tandaId: number; participantId: number; quincenaIndex: number }>;
  checkMpOrder: TandaMutation<{ tandaId: number; participantId: number; quincenaIndex: number; orderId: string }>;
  rateOrg: TandaMutation<{ tandaId: number }>;
  // Importancia 1–5 (decisión de Heriberto 2026-12-02): App guarda el
  // estado y dibuja el editor; el detalle solo lo abre y lo coloca.
  openTandaImpEditor: (t: { id: number; name: string; importance?: number }) => void;
  renderTandaImpEditor: (t: { id: number; name: string; importance?: number }) => ReactNode;
};

// Calendario mensual en rejilla para una tanda: lunes a domingo, con los
// días de pago en turquesa y los días de entrega en azul. Solo muestra
// fechas y estados; no cobra nada.
const CAL_WEEKDAYS = ["Lun","Mar","Mié","Jue","Vie","Sáb","Dom"];
function parseISODate(iso:string){ const [y=2026,m=1,d=1]=iso.split("-").map(Number); return new Date(y,(m||1)-1,d||1); }
function daysFromToday(iso:string){ const t=new Date(); t.setHours(0,0,0,0); return Math.round((parseISODate(iso).getTime()-t.getTime())/86400000); }
function capFirst(s:string){ return s.charAt(0).toUpperCase()+s.slice(1); }

// Validación Luhn del número completo de la tarjeta simulada (2026-11-26):
// el número completo se valida en el teléfono y nunca se envía al
// servidor; solo los últimos 4 dígitos viajan. 13 a 19 dígitos.
function luhnOk(num: string): boolean {
  const d = num.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0; let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (dbl) { n *= 2; if (n > 9) n -= 9; }
    sum += n; dbl = !dbl;
  }
  return sum % 10 === 0;
}

// Fecha de cobro (2026-12-11, petición de Heriberto): cada periodo del
// calendario muestra su fecha de cobro con su número. Si el número tiene
// usuario asignado, sale el nombre («número 3 Rebeca»); si no lo tiene,
// solo el número («fecha de cobro número 5»). El nombre solo sale para
// los agregados como usuarios; los cupos vacíos no inventan nombre.
// Los montos no cambian aquí: siguen siendo el pote completo (la regla
// «pagas 5, recibes 5» va aparte y no entra en este cambio).
function fechaCobro(c: { index: number; receiverName: string | null }): string {
  return c.receiverName
    ? `Fecha de cobro número ${c.index + 1} ${c.receiverName}`
    : `Fecha de cobro número ${c.index + 1}`;
}

function TandaMonthCalendar({td}:{td:Tanda}){
  const now = new Date();
  const todayKey = todayISO();
  // Vista manual: null = seguir el ancla (el próximo pago) automáticamente.
  const [manualView,setManualView] = useState<{y:number;m:number}|null>(null);
  const [selected,setSelected] = useState<string|null>(null);
  if (td.calendar.length===0) return <p className="text-sm text-[var(--dim)]">Sin periodos todavía.</p>;
  const byDate = new Map(td.calendar.map(c=>[c.date, c]));
  // Ancla del calendario (2026-11-27): el calendario inicia en la fecha
  // del primer pago y avanza solo día a día hacia el próximo pago. El mes
  // visible es el del primer periodo con fecha >= hoy; si ya no hay
  // ninguno, el del último periodo. No es un mes guardado: se deriva de
  // la fecha real en cada render, así que al pasar los días el ancla se
  // mueve sola al siguiente pago. La navegación manual no toca el ancla:
  // solo fija la vista hasta que se pulse «Hoy» o se reabra la tanda.
  const upcoming = td.calendar.filter(c=>c.date>=todayKey);
  const anchorDate = (upcoming[0] ?? td.calendar[td.calendar.length-1])?.date ?? todayKey;
  const anchor = { y: Number(anchorDate.slice(0,4)), m: Number(anchorDate.slice(5,7))-1 };
  const view = manualView ?? anchor;
  // Líneas de próximo pago/recibo: siguen a la fecha visible. La fecha
  // de referencia es hoy si se ve el mes actual, y el día 1 del mes si se
  // ve otro mes; si ese pago ya pasó, la línea lo dice.
  const viewIsCurrent = view.y===now.getFullYear() && view.m===now.getMonth();
  const refKey = viewIsCurrent ? todayKey : `${view.y}-${String(view.m+1).padStart(2,"0")}-01`;
  const visUpcoming = td.calendar.filter(c=>c.date>=refKey);
  const nextPayVis = visUpcoming[0] || null;
  const nextReceiveVis = visUpcoming.find(c=>c.receiverName) || null;
  const payDays = nextPayVis ? daysFromToday(nextPayVis.date) : null;
  const recDays = nextReceiveVis ? daysFromToday(nextReceiveVis.date) : null;
  const payLine = !nextPayVis ? "La tanda terminó. No hay fechas próximas para pagar."
    : payDays!==null && payDays<0 ? `El pago del ${fmtDate(nextPayVis.date)} ya pasó.`
    : payDays===0 ? `Hoy se paga · ${fmtDate(nextPayVis.date)}`
    : payDays===1 ? `Falta 1 día para pagar · ${fmtDate(nextPayVis.date)}`
    : `Faltan ${payDays} días para pagar · ${fmtDate(nextPayVis.date)}`;
  const recLine = !nextReceiveVis ? (nextPayVis ? "Aún sin sorteo: no hay entrega programada." : "Sin entregas próximas.")
    : recDays!==null && recDays<0 ? `La entrega a ${nextReceiveVis.receiverName} era el ${fmtDate(nextReceiveVis.date)}.`
    : recDays===0 ? `Hoy recibe ${nextReceiveVis.receiverName} · ${fmtDate(nextReceiveVis.date)}`
    : recDays===1 ? `Falta 1 día para recibir · recibe ${nextReceiveVis.receiverName} · ${fmtDate(nextReceiveVis.date)}`
    : `Faltan ${recDays} días para recibir · recibe ${nextReceiveVis.receiverName} · ${fmtDate(nextReceiveVis.date)}`;
  const first = new Date(view.y, view.m, 1);
  const leading = (first.getDay()+6)%7;
  const daysInMonth = new Date(view.y, view.m+1, 0).getDate();
  const monthLabel = capFirst(first.toLocaleDateString("es-MX",{month:"long",year:"numeric"}));
  const sel = selected ? byDate.get(selected) : null;
  const shiftMonth = (d:number)=>{ setManualView(v=>{ const base = v ?? anchor; const dt=new Date(base.y, base.m+d, 1); return {y:dt.getFullYear(), m:dt.getMonth()}; }); };
  const activeParts = td.participants.filter(p=>p.excluded!==1);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Mes anterior" className={btnGhost} onClick={()=>shiftMonth(-1)}>‹</button>
          <span className="text-sm font-bold min-w-[132px] text-center">{monthLabel}</span>
          <button type="button" aria-label="Mes siguiente" className={btnGhost} onClick={()=>shiftMonth(1)}>›</button>
          <button type="button" aria-label="Volver al mes actual" className={btnGhost} onClick={()=>setManualView({y:now.getFullYear(), m:now.getMonth()})}>Hoy</button>
        </div>
      </div>
      <div className="space-y-1 mt-2">
        <p className="text-sm font-bold text-[var(--gold-text)]">{payLine}</p>
        <p className="text-sm font-bold text-[var(--blue-ink)]">{recLine}</p>
      </div>
      <div className="grid grid-cols-7 gap-1 mt-2">
        {CAL_WEEKDAYS.map(wd=><div key={wd} className="text-xs font-bold text-[var(--dim)] text-center py-1">{wd}</div>)}
        {Array.from({length: leading+daysInMonth}, (_,i)=>{
          if(i<leading) return <div key={`b${i}`} />;
          const d = i-leading+1;
          const key = `${view.y}-${String(view.m+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
          const c = byDate.get(key);
          const isToday = key===todayKey;
          const isPast = key<todayKey;
          const inner = (<>
            <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-bold ${isToday?"bg-[var(--accent)] text-[var(--accent-text)]":""}`}>{d}</span>
            {c && <>
              <span className="block mt-0.5 text-xs leading-[1.15] font-bold rounded px-0.5 py-px bg-[var(--accent)] text-[var(--accent-text)]">Pagar {money(td.amountPerQuincena)}</span>
              <span className="block mt-0.5 text-xs leading-[1.15] font-bold rounded px-0.5 py-px bg-[var(--blue)] text-[var(--blue-text)] truncate">{c.receiverName ? `Recibe: n.º ${c.index+1} ${c.receiverName}` : `n.º ${c.index+1}`}</span>
            </>}
          </>);
          const cls = `min-h-[54px] rounded-lg border p-1 text-left align-top ${c ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)]"} ${isPast && c ? "opacity-60" : ""} ${isToday && !c ? "ring-2 ring-[var(--accent)]" : ""} ${selected===key ? "ring-2 ring-[var(--accent)]" : ""}`;
          return c
            ? <button key={key} type="button" aria-label={`${fechaCobro(c)} · ${fmtDate(key)}`} className={cls} onClick={()=>setSelected(selected===key?null:key)}>{inner}</button>
            : <div key={key} className={cls}>{inner}</div>;
        })}
      </div>
      <p className="text-xs text-[var(--dim)] mt-2"><span className="inline-block w-2.5 h-2.5 rounded-sm bg-[var(--accent)] border border-[var(--accent)] align-middle mr-1" />Día de pago · <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[var(--blue)] border border-[var(--blue)] align-middle mr-1" />Día de entrega.</p>
      {sel && (
        <div className="mt-2">
          <div className="flex justify-between gap-2 items-start">
            <div>
              <p className="font-display font-bold text-sm">Periodo {sel.index+1} · {fmtDate(sel.date)}</p>
              <p className="text-sm mt-0.5">{sel.receiverName ? <>{fechaCobro(sel)} · <b className="whitespace-nowrap">{money(sel.amount)}</b></> : fechaCobro(sel)}</p>
              <p className="text-sm">Cada participante paga <b className="whitespace-nowrap">{money(td.amountPerQuincena)}</b>{sel.receiverName ? " · Quien recibe no paga este periodo" : ""}</p>
            </div>
            <button type="button" aria-label="Cerrar detalle del día" className={btnGhost} onClick={()=>setSelected(null)}>×</button>
          </div>
          <div className="space-y-1 mt-2">
            {activeParts.map(pt=>{
              const pay = td.payments.find(x=>x.participantId===pt.id && x.quincenaIndex===sel.index);
              const st = pay?.status || "pending";
              // Candado de pago (2026-11-26): pagado sin verificar se muestra
              // «En revisión», no «Pagado»; «Pagado» solo tras la verificación.
              // Regla «pagas 5, recibes 5» (2026-12-11): el receptor no paga
              // en su propio periodo — su fila dice «Recibe», no «Pendiente».
              const isRecv = sel.receiverId === pt.id && pay?.status !== "paid";
              const dst = isRecv ? "exempt" : st==="paid" ? (pay?.verified===1 ? "paid" : "review") : st;
              return <p key={pt.id} className="text-sm flex justify-between gap-2"><span>{pt.drawOrder ? `#${pt.drawOrder} · ` : ""}{pt.name}{isSecondNumberRow(td, pt) ? " · segundo número" : ""}</span><span className={`text-xs font-bold rounded-full px-2 py-0.5 shrink-0 ${dst==="paid"?"bg-green-100 text-green-900":dst==="late"?"bg-red-100 text-red-900":dst==="exempt"?"bg-[var(--blue)] text-[var(--blue-text)]":"bg-amber-100 text-amber-900"}`}>{dst==="paid"?"Pagado":dst==="late"?"Atrasado":dst==="review"?"En revisión":dst==="exempt"?"Recibe":"Pendiente"}{pay?.verified===1?" · Verificado":""}{pay?.paidDate?` · ${fmtDate(pay.paidDate)}`:""}</span></p>;
            })}
            {activeParts.length===0 && <p className="text-sm text-[var(--dim)]">Agregue participantes.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

// Revisión del comprobante de pago de tanda antes de guardar. Vive en un
// solo sitio — justo después del calendario, dentro de su tarjeta
// plegable (abierta por defecto mientras dura la revisión) — tanto si el
// participante sube el comprobante desde el botón directo del encabezado
// como desde la fila de «Pagos por participante»: el flujo es el mismo
// (pickTandaProof → revisión con importe leído y aviso si no coincide con
// el monto de la tanda → «Confirmar pago»). Antes vivía dentro de la
// sección plegada de pagos, donde quedaba enterrado.
function TandaProofReviewPanel({ td, review, setReview, uploadProof, confirm, accounts }: {
  td: Tanda;
  review: TandaProofReview;
  setReview: Dispatch<SetStateAction<TandaProofReview | null>>;
  uploadProof: { isPending: boolean; error: Error | null };
  confirm: () => void;
  accounts: { id: number; name: string }[];
}) {
  // La revisión de antes traía una sola foto en file/preview/detail/error;
  // la de ahora trae items[]. Sin items (pruebas de render viejas), se
  // arma uno solo con los campos viejos para que el panel no se rompa.
  const legacy = review as unknown as { items?: TandaProofItem[]; file?: File | null; preview?: string; detail?: ReceiptRead | null; error?: string };
  const items: TandaProofItem[] = Array.isArray(legacy.items) ? legacy.items : [{ file: legacy.file ?? null, preview: legacy.preview ?? "", detail: legacy.detail ?? null, error: legacy.error ?? "" }];
  const sum = tandaProofSum(items);
  // Comprobante compartido (2026-12-15): si el comprobante puede cubrir
  // los dos números, la casilla aparece marcada por defecto cuando el
  // importe leído se acerca al doble de la cuota; el encabezado y la
  // comparación van contra el total cubierto.
  const alsoIds = review.alsoParticipantIds ?? [];
  const autoBoth = sum != null && Math.abs(sum - td.amountPerQuincena * (1 + alsoIds.length)) <= 0.51;
  const applyBoth = alsoIds.length > 0 && (review.applyBoth ?? autoBoth);
  const coveredCount = 1 + (applyBoth ? alsoIds.length : 0);
  const expected = Math.round(td.amountPerQuincena * coveredCount * 100) / 100;
  const coveredRows = [review.participantId, ...(applyBoth ? alsoIds : [])]
    .map((id) => td.participants.find((x) => x.id === id))
    .filter((x): x is Tanda["participants"][number] => x != null);
  const coveredNumbers = coveredRows.map((x) => x.drawOrder).filter((n): n is number => n != null).sort((a, b) => a - b);
  const alsoRows = alsoIds.map((id) => td.participants.find((x) => x.id === id)).filter((x): x is Tanda["participants"][number] => x != null);
  const mainRow = td.participants.find((x) => x.id === review.participantId);
  const samePerson = alsoRows.length > 0 && alsoRows.every((x) => (x.email || "").trim().toLowerCase() === (mainRow?.email || "").trim().toLowerCase() && (mainRow?.email || "").trim() !== "");
  const checkboxLabel = samePerson
    ? "Aplicar este comprobante a mis dos números"
    : `Aplicar este comprobante también a ${alsoRows.map((x) => x.name).join(" y ")}`;
  // El título del panel («Revisar comprobante · nombre · Periodo n ·
  // fecha») lo lleva la tarjeta plegable que lo envuelve; aquí solo
  // queda el contenido de la revisión.
  // Fecha del pago con selector nativo (2026-12-10, petición de
  // Heriberto): antes se tecleaba en dd/mm/aaaa (2026-11-27) porque el
  // input nativo type="date" no aceptaba teclear «01/12/2026». En su
  // iPhone el teclado numérico del campo de texto no tenía la tecla «/»
  // y la fecha se regresaba sola a hoy. Ahora al tocar el campo aparece
  // el calendario del sistema; paidDate vive en ISO directo y un cambio
  // manual limpia el aviso de fecha leída (dateCheck), como antes.
  const onDateChange = (iso: string) => {
    if (!iso) return;
    setReview(r => r ? { ...r, paidDate: iso, dateCheck: null } : r);
  };
  return (
    <div className="border border-[var(--gold)] rounded-2xl p-4 bg-[var(--surface2)] space-y-2">
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-2">
          <img src={item.preview} alt={`Foto del comprobante ${items.length > 1 ? `${i + 1} ` : ""}del depósito`} className="w-11 h-11 object-cover rounded-xl border border-[var(--border)]" />
          <div className="text-sm">
            {items.length > 1 && <p className="font-bold">Comprobante {i + 1}</p>}
            <p>Pago de la tanda: <b className="whitespace-nowrap">{money(expected)}</b></p>
            {applyBoth && <p className="text-xs text-[var(--dim)]">Cubre {samePerson ? "sus dos números" : "los dos números"}{coveredNumbers.length > 0 ? `: ${coveredNumbers.map((n) => `n.º ${n}`).join(" y ")}` : ""} ({money(td.amountPerQuincena)} cada uno)</p>}
            {item.detail ? null : item.error ? <p className="text-xs text-[var(--red)]">{item.error}</p> : <p className="text-xs text-[var(--dim)]">Leyendo el comprobante en su dispositivo…</p>}
          </div>
        </div>
      ))}
      {review.busy && <p className="text-xs text-[var(--dim)]">Leyendo el comprobante en su dispositivo…</p>}
      {review.notice && <p className="text-xs text-[var(--green)]">{review.notice}</p>}
      {alsoIds.length > 0 && (
        <label className="flex items-start gap-2 text-sm font-bold cursor-pointer">
          <input type="checkbox" aria-label={checkboxLabel} className="mt-1 w-5 h-5 shrink-0" checked={applyBoth} onChange={(e) => setReview(r => r ? { ...r, applyBoth: e.target.checked } : r)} />
          <span>{checkboxLabel}</span>
        </label>
      )}
      {review.dateCheck && <div className="border border-[var(--red)] rounded-xl p-3 bg-[var(--surface2)]">
        <p className="text-sm font-bold">Confirme la fecha de origen del pago</p>
        <p className="text-xs mt-1">La fecha leída del comprobante es <b>{fmtDate(review.dateCheck.readDate)}</b>{review.dateCheck.reason==="future"?" (una fecha futura)":" (de otro año)"}. ¿Es esa la fecha del pago?</p>
        <p className="text-xs text-[var(--dim)] mt-1">Quedó la fecha de hoy ({fmtDate(review.paidDate)}). Puede usar la fecha leída, dejar la de hoy o corregirla en «Fecha del pago».</p>
        <div className="flex gap-2 mt-2">
          <button type="button" aria-label={`Usar la fecha leída ${fmtDate(review.dateCheck.readDate)}`} className={btnPrimary+" flex-1"} onClick={()=>setReview(r=>r?{...r,paidDate:r.dateCheck!.readDate,dateCheck:null}:r)}>Usar {fmtDate(review.dateCheck.readDate)}</button>
          <button type="button" aria-label="Usar la fecha de hoy" className={btnGhost+" flex-1"} onClick={()=>setReview(r=>r?{...r,paidDate:todayISO(),dateCheck:null}:r)}>Usar hoy</button>
        </div>
      </div>}
      {items.map((item, i) => item.detail ? (
        <div key={i} className="flex justify-between gap-2 text-sm"><span className="text-[var(--dim)]">Importe leído</span><b className="whitespace-nowrap">{money2(item.detail.total ?? 0)}</b></div>
      ) : null)}
      {items.length > 1 && sum != null && <div className="flex justify-between gap-2 text-sm"><span className="text-[var(--dim)]">Suma de los comprobantes</span><b className="whitespace-nowrap">{money2(sum)}</b></div>}
      {sum != null && (Math.abs(sum - expected) > 0.51
        ? <p className="text-xs font-bold text-[var(--red)]">{items.length > 1 ? "La suma de los comprobantes" : "El importe leído"} no coincide con el pago de la tanda ({money(expected)}). Revise antes de confirmar.</p>
        : <p className="text-xs text-[var(--green)]">{applyBoth ? `El importe leído coincide con el pago de ${samePerson ? "sus" : "los"} dos números.` : items.length > 1 ? "La suma de los comprobantes coincide con el pago de la tanda." : "El importe leído coincide con el pago de la tanda."}</p>)}
      {items.map((item, i) => item.detail ? <OcrDetail key={i} detail={item.detail} /> : null)}
      <div><Label htmlFor="tanda-proof-date">Fecha del pago</Label><input id="tanda-proof-date" name="paidDate" aria-label="Fecha del pago de tanda" type="date" required className={inputCls} value={review.paidDate} onChange={e=>onDateChange(e.target.value)} /></div>
      {/* Descuento desde una cuenta elegida (2026-12-02): por defecto no se
      descuenta nada. El importe a descontar es la suma de los comprobantes
      (o el monto del turno si aún no se leyó). */}
      <div><Label htmlFor="tanda-proof-account">¿De qué cuenta sale?</Label><select id="tanda-proof-account" aria-label="Cuenta de donde sale el pago de tanda" className={inputCls} value={review.accountId ?? ""} onChange={e=>setReview(r=>r?{...r,accountId: e.target.value===""?null:Number(e.target.value)}:r)}>
        <option value="">No descontar de ninguna cuenta</option>
        {accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      {review.accountId != null && <p className="text-xs text-[var(--dim)]">Se descontará {money(applyBoth ? expected : (sum ?? td.amountPerQuincena))} de {accounts.find(a=>a.id===review.accountId)?.name ?? "la cuenta elegida"} al confirmar el pago.</p>}</div>
      <div className="flex gap-2">
        <button type="button" className={btnPrimary+" flex-1"} disabled={uploadProof.isPending || review.busy || !!review.dateCheck || items.some((it) => it.proof === null)} onClick={confirm}>{uploadProof.isPending?"Guardando…":"Confirmar pago"}</button>
        <button type="button" className={btnGhost} onClick={()=>setReview(null)}>Cancelar</button>
      </div>
      {uploadProof.error && <p className="text-xs text-[var(--red)]">{String(uploadProof.error)}</p>}
    </div>
  );
}

// Apartado «Mi turno» (#134, decisión de Heriberto 2026-11-27 ~23:16):
// la vista personal de la tanda para quien participa. Cerrada al entrar
// (decisión 1: no es la excepción abierta que proponía el análisis); el
// resumen visible dice su número, la fecha de su turno y los días que
// faltan. Solo se muestra cuando myParticipantId != null: el organizador
// que no participa no la ve (decisión 6) y el excluido tampoco. La cuenta
// atrás es solo en días y se deriva de la fecha real en cada render, así
// que avanza sola con el calendario (decisión 4). El desglose de la
// entrega (quién pagó mi periodo) vive solo aquí, dentro de mi apartado,
// y solo desde que llega mi turno (decisión 5). Si alguien no pagó, el
// fondo NO cubre solo: lo decide el organizador (decisión 3); el total a
// entregar no se reduce por defecto.

// «Mi turno» con dos números (2026-12-15, previa B aprobada): un bloque
// por número, «Ha aportado» sumado (las stats ya suman ambas filas por
// nombre) y el próximo pago con el total que debe ese periodo — el
// doble en periodos ajenos, una cuota en cada turno propio — con un
// solo comprobante para ambos. El enlace «Ir a Pagar ›» se conserva.
function MiTurnoDosNumeros({ td, p, rows, pickTandaProof, confirmDelivery, statusOnly, defaultOpen }: {
  td: Tanda;
  p: TandaPerms;
  rows: Tanda["participants"];
  pickTandaProof: TandaDetailDeps["pickTandaProof"];
  confirmDelivery: TandaDetailDeps["confirmDelivery"];
  statusOnly?: boolean;
  defaultOpen?: boolean;
}) {
  const me = rows[0]!;
  const sorted = [...rows].sort((a, b) => (a.drawOrder ?? 999) - (b.drawOrder ?? 999));
  const entries = sorted.map((row) => ({ row, entry: td.calendar.find((c) => c.receiverId === row.id) ?? null }));
  const myPays = td.payments.filter((x) => rows.some((r) => r.id === x.participantId));
  const myPaid = myPays.filter((x) => x.status === "paid");
  const myVerified = myPaid.filter((x) => x.verified === 1).length;
  const myReview = myPaid.length - myVerified;
  const dueShown = Math.max(me.stats.dueCountTanda, me.stats.paidCountTanda);
  const numbers = sorted.map((r) => r.drawOrder).filter((n): n is number => n != null);
  const brief = numbers.length === rows.length
    ? `Sus números · ${numbers.map((n) => `n.º ${n}`).join(" y ")} de ${td.participantCount}`
    : `Sus números se definen en el sorteo · Ha aportado ${money(me.stats.paidCountTanda * td.amountPerQuincena)} · ${me.stats.paidCountTanda} de ${dueShown} pagos`;
  // Próximo pago: el primer periodo por venir donde alguna de sus filas
  // debe y aún no pagó. En su turno propio solo debe la otra cuota.
  let nextOwing: { c: Tanda["calendar"][number]; owing: Tanda["participants"] } | null = null;
  for (const c of td.calendar) {
    if (c.date < todayISO()) continue;
    const owing = rows.filter((r) => c.receiverId !== r.id && td.payments.find((x) => x.participantId === r.id && x.quincenaIndex === c.index)?.status !== "paid");
    if (owing.length > 0) { nextOwing = { c, owing }; break; }
  }
  const nextRaw = td.calendar.find((c) => c.date >= todayISO()) ?? null;
  const myTurnNow = nextRaw ? entries.find(({ entry }) => entry?.index === nextRaw.index) ?? null : null;
  const nextTotal = nextOwing ? Math.round(td.amountPerQuincena * nextOwing.owing.length * 100) / 100 : 0;
  const activeParts = td.participants.filter((x) => x.excluded !== 1);
  return (
    <CollapsibleCard
      flat
      defaultOpen={defaultOpen}
      title={<h4 className="font-display font-bold text-sm">Mi turno</h4>}
      above={<p className="text-xs text-[var(--dim)] mt-0.5">{brief}</p>}
      toggleLabel="Mi turno"
    >
      {entries.map(({ row, entry }) => {
        const days = entry ? daysFromToday(entry.date) : null;
        return (
          <div key={row.id} className="mt-2 border-b border-[var(--border)] pb-2">
            {entry ? (
              <>
                <p className="text-sm"><b>Número {row.drawOrder}</b></p>
                <p className="text-sm mt-1">{days! > 0 ? <>Recibe el <b>{fmtDate(entry.date)}</b> · <b>Faltan {days} días</b></> : days === 0 ? <>Hoy recibe usted · <b>{fmtDate(entry.date)}</b></> : <>Recibió el <b>{fmtDate(entry.date)}</b></>}</p>
                <p className="text-sm mt-1">{days! < 0 ? "Recibió" : "Recibirá"} <b className="whitespace-nowrap">{money(entry.amount)}</b></p>
              </>
            ) : (
              <p className="text-sm">Su número se define en el sorteo.</p>
            )}
          </div>
        );
      })}
      <p className="text-sm mt-2">Ha aportado <b className="whitespace-nowrap">{money(me.stats.paidCountTanda * td.amountPerQuincena)}</b> · {me.stats.paidCountTanda} de {dueShown} pagos ({myVerified} verificados, {myReview} en revisión).</p>
      {myTurnNow && nextRaw && (
        <p className="text-sm mt-2">Su turno n.º {myTurnNow.row.drawOrder}: <b>{fmtDate(nextRaw.date)}</b> · <b>En su turno no paga</b></p>
      )}
      {nextOwing && (
        <div className="mt-2">
          <p className="text-sm">Su próximo pago: <b>{fmtDate(nextOwing.c.date)}</b> · <b className="whitespace-nowrap">{money(nextTotal)}</b></p>
          {nextOwing.owing.length > 1 && <p className="text-xs text-[var(--dim)] mt-0.5">Cubre sus dos números con un solo comprobante.</p>}
          {!statusOnly && (
            <label className={btnPrimary + " mt-2 inline-flex cursor-pointer"} aria-label={`Subir comprobante de su próximo pago del periodo ${nextOwing.c.index + 1} de ${td.name}`}>Subir comprobante · {money(nextTotal)}<input type="file" accept="image/*" multiple className="hidden" aria-label={`Archivo del comprobante de su próximo pago del periodo ${nextOwing.c.index + 1}`} onChange={e => { const fs = Array.from(e.target.files ?? []).slice(0, 3); if (fs.length > 0) void pickTandaProof({ tandaId: td.id, participantId: nextOwing.owing[0]!.id, participantName: me.name, quincenaIndex: nextOwing.c.index, files: fs, prevAccountId: td.payments.find((x) => x.participantId === nextOwing.owing[0]!.id && x.quincenaIndex === nextOwing.c.index)?.movementAccountId ?? null, alsoParticipantIds: nextOwing.owing.slice(1).map((r) => r.id), applyBothDefault: nextOwing.owing.length > 1 }); e.target.value = ""; }} /></label>
          )}
        </div>
      )}
      {statusOnly && (
        <button type="button" className="text-sm font-bold text-[var(--accent)] underline mt-1" onClick={() => document.getElementById("tanda-pagar")?.scrollIntoView()}>Ir a Pagar ›</button>
      )}
      {entries.filter(({ entry }) => entry != null && daysFromToday(entry.date) <= 0).map(({ row, entry }) => {
        const idx = entry!.index;
        const periodRows = activeParts.map((pt) => ({ pt, pay: td.payments.find((x) => x.participantId === pt.id && x.quincenaIndex === idx) }));
        const recaudado = periodRows.filter(({ pay }) => pay?.status === "paid").length * td.amountPerQuincena;
        const shortfall = Math.max(0, entry!.amount - recaudado);
        const delivery = td.deliveries.find((x) => x.quincenaIndex === idx);
        return (
          <div key={row.id} className="mt-3 border-t border-[var(--border)] pt-3">
            <p className="font-display font-bold text-sm">Entrega de su tanda · n.º {row.drawOrder}</p>
            <div className="space-y-1 mt-2">
              {periodRows.map(({ pt, pay }) => {
                const st = pay?.status || "pending";
                const label = st === "paid" ? (pay?.verified === 1 ? "Pagado verificado" : "En revisión") : st === "late" ? "Atrasado" : "Pendiente";
                return <p key={pt.id} className="text-sm flex justify-between gap-2"><span>{pt.drawOrder ? `#${pt.drawOrder} · ` : ""}{pt.name}{isSecondNumberRow(td, pt) ? " · segundo número" : ""}</span><span className={`text-xs font-bold rounded-full px-2 py-0.5 shrink-0 ${st === "paid" && pay?.verified === 1 ? "bg-green-100 text-green-900" : st === "late" ? "bg-red-100 text-red-900" : "bg-amber-100 text-amber-900"}`}>{label}{pay?.paidDate ? ` · ${fmtDate(pay.paidDate)}` : ""}</span></p>;
              })}
            </div>
            <p className="text-sm mt-2">Recaudado <b className="whitespace-nowrap">{money(recaudado)}</b> de <b className="whitespace-nowrap">{money(entry!.amount)}</b></p>
            {shortfall > 0 && <p className="text-sm mt-1">Faltan <b className="whitespace-nowrap">{money(shortfall)}</b> por cubrir. La decisión de cubrir del fondo solidario es del organizador.</p>}
            <p className="text-sm mt-1">Total a entregar <b className="whitespace-nowrap">{money(entry!.amount)}</b></p>
            {row.replacementPending > 0 && <p className="text-sm mt-1 text-[var(--red)]">Debe cubrir <b className="whitespace-nowrap">{money(row.replacementPending)}</b> pendiente antes de recibir el fondo.</p>}
            <p className="text-xs mt-2">Entrega: {delivery?.organizerConfirmed === 1 ? <b className="text-[var(--green)]">Confirmada por el organizador</b> : "Sin confirmar por el organizador"} · Recepción: {delivery?.receiverConfirmed === 1 ? <b className="text-[var(--green)]">Confirmada por quien recibe</b> : "Sin confirmar por quien recibe"}</p>
            <div className="flex flex-wrap gap-1 mt-2">
              {delivery?.organizerConfirmed !== 1 && p.canTreasury && <button aria-label={`Confirmar entrega de mi turno (periodo ${idx + 1}) de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" disabled={row.replacementPending > 0 || confirmDelivery.isPending} onClick={() => confirmDelivery.mutate({ tandaId: td.id, quincenaIndex: idx, receiverId: entry!.receiverId, by: "organizador" })}>Confirmo entrega</button>}
              {delivery?.receiverConfirmed !== 1 && (p.isAdmin || p.isOwn(entry!.receiverId ?? -1)) && <button aria-label={`Confirmar recepción de mi turno (periodo ${idx + 1}) de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" disabled={row.replacementPending > 0 || confirmDelivery.isPending} onClick={() => confirmDelivery.mutate({ tandaId: td.id, quincenaIndex: idx, receiverId: entry!.receiverId, by: "receptor" })}>Confirmo recepción</button>}
            </div>
            {confirmDelivery.error && <p className="text-sm text-[var(--red)] mt-1">{String(confirmDelivery.error)}</p>}
          </div>
        );
      })}
    </CollapsibleCard>
  );
}

function MiTurnoSection({ td, p, pickTandaProof, confirmDelivery, statusOnly, defaultOpen }: {
  td: Tanda;
  p: TandaPerms;
  pickTandaProof: TandaDetailDeps["pickTandaProof"];
  confirmDelivery: TandaDetailDeps["confirmDelivery"];
  // Rediseño dos vistas (2026-12-11): en la vista del invitado «Mi
  // turno» es SOLO estado (sin botón de pago, con enlace «Ir a Pagar ›»)
  // y nace abierto; en la vista del organizador queda como atajo cerrado
  // de pago, como hoy.
  statusOnly?: boolean;
  defaultOpen?: boolean;
}) {
  const me = td.participants.find((x) => x.id === p.myParticipantId);
  if (!me) return null;
  const myRows = td.participants.filter((x) => (p.myParticipantIds ?? [p.myParticipantId]).includes(x.id));
  if (myRows.length >= 2) {
    return <MiTurnoDosNumeros td={td} p={p} rows={myRows} pickTandaProof={pickTandaProof} confirmDelivery={confirmDelivery} statusOnly={statusOnly} defaultOpen={defaultOpen} />;
  }
  const myEntry = td.calendar.find((c) => c.receiverId === me.id) ?? null;
  const myIdx = myEntry?.index ?? null;
  const myDays = myEntry ? daysFromToday(myEntry.date) : null;
  const myPays = td.payments.filter((x) => x.participantId === me.id);
  const myPaid = myPays.filter((x) => x.status === "paid");
  const myVerified = myPaid.filter((x) => x.verified === 1).length;
  const myReview = myPaid.length - myVerified;
  // Arreglo «1 de 0 pagos» (2026-12-11): dueCount cuenta solo periodos
  // vencidos, así que quien paga anticipado lee «1 de 0 pagos». El
  // denominador que se muestra es por lo menos lo ya pagado.
  // Arreglo «stats solo de esta tanda» (2026-12-11): paidCount/dueCount
  // suman TODAS las tandas del hogar, así que el organizador que está en
  // dos tandas leía «1 de 4 pagos» en el detalle de una. Aquí se usan los
  // contadores por tanda (paidCountTanda/dueCountTanda) que manda el
  // servidor; el puntaje, la racha y la puntualidad siguen siendo los de
  // todo el hogar y no cambian.
  const dueShown = Math.max(me.stats.dueCountTanda, me.stats.paidCountTanda);
  // Regla «pagas 5, recibes 5» (2026-12-11): el próximo pago salta mi
  // propio turno — en ese periodo no pago. nextRaw guarda el periodo
  // próximo sin saltar, para avisar «En su turno no paga».
  const nextRaw = td.calendar.find((c) => c.date >= todayISO()) ?? null;
  const nextPay = td.calendar.find((c) => c.date >= todayISO() && c.index !== myIdx) ?? null;
  const myNextPay = nextPay ? td.payments.find((x) => x.participantId === me.id && x.quincenaIndex === nextPay.index) : null;
  // El pote de MI periodo (no el uniforme): en historia ya pagada por el
  // receptor (Periodo 1 de Saul) es N × monto; en los demás, (N−1) × monto.
  const myPot = myEntry?.amount ?? td.potPerQuincena;
  const myDelivery = myIdx != null ? td.deliveries.find((x) => x.quincenaIndex === myIdx) : null;
  const arrived = myEntry != null && myDays != null && myDays <= 0;
  const brief = !myEntry
    ? `Su número se define en el sorteo · Ha aportado ${money(me.stats.paidCountTanda * td.amountPerQuincena)} · ${me.stats.paidCountTanda} de ${dueShown} pagos`
    : myDays! > 0
      ? `Su turno · n.º ${me.drawOrder} de ${td.participantCount} · Recibe el ${fmtDate(myEntry.date)} · Faltan ${myDays} días`
      : myDays === 0
        ? `Su turno · n.º ${me.drawOrder} de ${td.participantCount} · Hoy recibe usted`
        : `Su turno · n.º ${me.drawOrder} de ${td.participantCount} · Recibió el ${fmtDate(myEntry.date)}`;
  const activeParts = td.participants.filter((x) => x.excluded !== 1);
  const periodRows = myIdx != null ? activeParts.map((pt) => ({ pt, pay: td.payments.find((x) => x.participantId === pt.id && x.quincenaIndex === myIdx) })) : [];
  const recaudado = periodRows.filter(({ pay }) => pay?.status === "paid").length * td.amountPerQuincena;
  const shortfall = Math.max(0, myPot - recaudado);
  return (
    <CollapsibleCard
      flat
      defaultOpen={defaultOpen}
      title={<h4 className="font-display font-bold text-sm">Mi turno</h4>}
      above={<p className="text-xs text-[var(--dim)] mt-0.5">{brief}</p>}
      toggleLabel="Mi turno"
    >
      {!myEntry && (
        <>
          <p className="text-sm mt-2">Su número se define en el sorteo.</p>
          <p className="text-sm mt-1">Ha aportado <b className="whitespace-nowrap">{money(me.stats.paidCountTanda * td.amountPerQuincena)}</b> · {me.stats.paidCountTanda} de {dueShown} pagos ({myVerified} verificados, {myReview} en revisión).</p>
        </>
      )}
      {myEntry && (
        <>
          <p className="text-sm mt-2">Su turno · <b>n.º {me.drawOrder} de {td.participantCount}</b></p>
          <p className="text-sm mt-1">{myDays! > 0 ? <>Recibe el <b>{fmtDate(myEntry.date)}</b> · <b>Faltan {myDays} días</b></> : myDays === 0 ? <>Hoy recibe usted · <b>{fmtDate(myEntry.date)}</b></> : <>Recibió el <b>{fmtDate(myEntry.date)}</b></>}</p>
          <p className="text-sm mt-1">Recibirá <b className="whitespace-nowrap">{money(myPot)}</b></p>
          <p className="text-sm mt-1">Ha aportado <b className="whitespace-nowrap">{money(me.stats.paidCountTanda * td.amountPerQuincena)}</b> · {me.stats.paidCountTanda} de {dueShown} pagos ({myVerified} verificados, {myReview} en revisión).</p>
        </>
      )}
      {nextRaw && myIdx != null && nextRaw.index === myIdx && (
        <div className="mt-2">
          <p className="text-sm">Su turno: <b>{fmtDate(nextRaw.date)}</b> · <b>En su turno no paga</b></p>
        </div>
      )}
      {/* Arreglo «Ir a Pagar ›» (2026-12-11): el enlace del invitado no
          depende del estado de su pago del periodo actual — si ya pagó
          (en revisión o verificado) la línea «Su próximo pago» se
          esconde, pero el enlace sigue ahí. La vista del organizador
          no cambia: sin pago pendiente no hay botón de pago. */}
      {nextPay && (myNextPay?.status !== "paid" || statusOnly) && (
        <div className="mt-2">
          {myNextPay?.status !== "paid" && (
          <p className="text-sm">Su próximo pago: <b>{fmtDate(nextPay.date)}</b> · <b className="whitespace-nowrap">{money(td.amountPerQuincena)}</b></p>
          )}
          {myNextPay?.status !== "paid" && !statusOnly && (
          <label className={btnPrimary + " mt-2 inline-flex cursor-pointer"} aria-label={`Subir comprobante de su próximo pago del periodo ${nextPay.index + 1} de ${td.name}`}>Subir comprobante · {money(td.amountPerQuincena)}<input type="file" accept="image/*" multiple className="hidden" aria-label={`Archivo del comprobante de su próximo pago del periodo ${nextPay.index + 1}`} onChange={e => { const fs = Array.from(e.target.files ?? []).slice(0, 3); if (fs.length > 0) void pickTandaProof({ tandaId: td.id, participantId: me.id, participantName: me.name, quincenaIndex: nextPay.index, files: fs, prevAccountId: myNextPay?.movementAccountId ?? null }); e.target.value = ""; }} /></label>
          )}
          {statusOnly && (
          <button type="button" className="text-sm font-bold text-[var(--accent)] underline mt-1" onClick={() => document.getElementById("tanda-pagar")?.scrollIntoView()}>Ir a Pagar ›</button>
          )}
        </div>
      )}
      {arrived && myEntry && myIdx != null && (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <p className="font-display font-bold text-sm">Entrega de su tanda</p>
          <div className="space-y-1 mt-2">
            {periodRows.map(({ pt, pay }) => {
              const st = pay?.status || "pending";
              const label = st === "paid" ? (pay?.verified === 1 ? "Pagado verificado" : "En revisión") : st === "late" ? "Atrasado" : "Pendiente";
              return <p key={pt.id} className="text-sm flex justify-between gap-2"><span>{pt.drawOrder ? `#${pt.drawOrder} · ` : ""}{pt.name}{isSecondNumberRow(td, pt) ? " · segundo número" : ""}</span><span className={`text-xs font-bold rounded-full px-2 py-0.5 shrink-0 ${st === "paid" && pay?.verified === 1 ? "bg-green-100 text-green-900" : st === "late" ? "bg-red-100 text-red-900" : "bg-amber-100 text-amber-900"}`}>{label}{pay?.paidDate ? ` · ${fmtDate(pay.paidDate)}` : ""}</span></p>;
            })}
          </div>
          <p className="text-sm mt-2">Recaudado <b className="whitespace-nowrap">{money(recaudado)}</b> de <b className="whitespace-nowrap">{money(myPot)}</b></p>
          {shortfall > 0 && <p className="text-sm mt-1">Faltan <b className="whitespace-nowrap">{money(shortfall)}</b> por cubrir. La decisión de cubrir del fondo solidario es del organizador.</p>}
          <p className="text-sm mt-1">Total a entregar <b className="whitespace-nowrap">{money(myPot)}</b></p>
          {me.replacementPending > 0 && <p className="text-sm mt-1 text-[var(--red)]">Debe cubrir <b className="whitespace-nowrap">{money(me.replacementPending)}</b> pendiente antes de recibir el fondo.</p>}
          <p className="text-xs mt-2">Entrega: {myDelivery?.organizerConfirmed === 1 ? <b className="text-[var(--green)]">Confirmada por el organizador</b> : "Sin confirmar por el organizador"} · Recepción: {myDelivery?.receiverConfirmed === 1 ? <b className="text-[var(--green)]">Confirmada por quien recibe</b> : "Sin confirmar por quien recibe"}</p>
          <div className="flex flex-wrap gap-1 mt-2">
            {myDelivery?.organizerConfirmed !== 1 && p.canTreasury && <button aria-label={`Confirmar entrega de mi turno (periodo ${myIdx + 1}) de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" disabled={me.replacementPending > 0 || confirmDelivery.isPending} onClick={() => confirmDelivery.mutate({ tandaId: td.id, quincenaIndex: myIdx, receiverId: myEntry.receiverId, by: "organizador" })}>Confirmo entrega</button>}
            {myDelivery?.receiverConfirmed !== 1 && (p.isAdmin || p.isOwn(myEntry.receiverId ?? -1)) && <button aria-label={`Confirmar recepción de mi turno (periodo ${myIdx + 1}) de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" disabled={me.replacementPending > 0 || confirmDelivery.isPending} onClick={() => confirmDelivery.mutate({ tandaId: td.id, quincenaIndex: myIdx, receiverId: myEntry.receiverId, by: "receptor" })}>Confirmo recepción</button>}
          </div>
          {confirmDelivery.error && <p className="text-sm text-[var(--red)] mt-1">{String(confirmDelivery.error)}</p>}
        </div>
      )}
    </CollapsibleCard>
  );
}

// Una fila de multa (extraída de la sección «Multas»): nombre, monto,
// motivo, periodo y chip de estado, con sus acciones por permiso. Se
// usa en «Dinero de la tanda» (todas las multas, vista del organizador)
// y dentro de «Pagar» (solo las mías, vista del invitado).
function FineRow({ td, p, f, payFine, verifyFine, setReceiptView }: {
  td: Tanda;
  p: TandaPerms;
  f: Tanda["fines"][number];
  payFine: TandaDetailDeps["payFine"];
  verifyFine: TandaDetailDeps["verifyFine"];
  setReceiptView: TandaDetailDeps["setReceiptView"];
}) {
  const pn = td.participants.find((pt) => pt.id === f.participantId)?.name || "Participante";
  // Estados del candado de multas (2026-11-26): Pendiente (sin
  // comprobante) · En revisión (pagada con comprobante, sin
  // verificar) · Pagada · Verificada. Las multas viejas pagadas
  // antes del candado no tienen comprobante y se muestran solo
  // «Pagada», sin chip de revisión ni botones.
  const isVerified = f.status === "pagada" && f.verified === 1;
  const inReview = f.status === "pagada" && f.verified !== 1 && !!f.proofUrl;
  const chip = isVerified ? "Pagada · Verificada" : inReview ? "En revisión" : f.status === "pagada" ? "Pagada" : "Pendiente";
  return (
    <div className="flex flex-wrap items-center gap-2 py-2">
      <span className="text-sm flex-1 min-w-[120px]"><b>{pn}</b> · {money(f.amount)} · {f.reason === "falta" ? "Falta" : "Retardo"} · periodo {f.quincenaIndex + 1} · <b>{chip}</b></span>
      {f.proofUrl && <button aria-label={`Ver comprobante de la multa de ${pn}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" onClick={() => setReceiptView(f.proofUrl)}>Ver comprobante</button>}
      {f.status === "pendiente" && (p.canTreasury || p.isOwn(f.participantId)) && <label className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)] cursor-pointer" aria-label={`Subir comprobante de la multa de ${pn}`}>Subir comprobante<input type="file" accept="image/*" className="hidden" aria-label={`Archivo del comprobante de la multa de ${pn}`} onChange={e => { const file = e.target.files?.[0]; if (file) payFine.mutate({ tandaId: td.id, fineId: f.id, file }); e.target.value = ""; }} /></label>}
      {inReview && p.canVerify && <button aria-label={`Verificar multa de ${pn}`} className="bg-[var(--green)] text-[var(--bg)] rounded-full px-2 py-1 text-xs font-bold" onClick={() => verifyFine.mutate({ tandaId: td.id, fineId: f.id, verified: true })}>Verificar multa</button>}
      {isVerified && p.canVerify && <button aria-label={`Retirar verificación de la multa de ${pn}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" onClick={() => verifyFine.mutate({ tandaId: td.id, fineId: f.id, verified: false })}>Retirar verificación</button>}
    </div>
  );
}

export function TandaDetail({ td, p, deps }: { td: Tanda; p: TandaPerms; deps: TandaDetailDeps }) {
  const {
    drawSel, setDrawSel, fundAmount, setFundAmount, fundNote, setFundNote,
    partName, setPartName, partCard, setPartCard,
    tInvEmail, setTInvEmail, tInvName, setTInvName, tInvResult, tJoinName, setTJoinName, myEmail,
    rateName, setRateName, rateStars, setRateStars, rateComment, setRateComment,
    tandaProofReview, setTandaProofReview, tandaAccounts, mpOrders, mpOrderKey, mpClearOrder,
    copiedLink, copyLink, tandaInviteMessage, setReceiptView,
    pickTandaProof, confirmTandaProof,
    delTanda, drawTanda, setPay, addFine, verifyPay, addFundEntry, payFine, verifyFine, reassignTurn, addReplacement, setRole, setFixed,
    voteExclude, removePart, setCard, addPart, addSecond, setStartDate, transferNumber, createTandaInv, respondTandaInv, resendInv, cancelTandaInv,
    confirmDelivery, uploadProof, remindPay, createMpOrder, checkMpOrder, rateOrg, openTandaImpEditor, renderTandaImpEditor,
  } = deps;
  // Precarga del lector de comprobantes al abrir el detalle de la tanda:
  // los botones de «Subir comprobante» están en esta pantalla, así que la
  // primera lectura ya se descarga en segundo plano mientras la persona
  // revisa. Una sola vez por carga de la página; si falla, la lectura
  // normal sigue su curso.
  useEffect(()=>{ void warmUpOcr(); },[]);
  // Confirmación en línea para eliminar una invitación pendiente (mismo
  // patrón que el borrado de movimientos): solo se ejecuta al confirmar.
  const [confirmCancelTInvId, setConfirmCancelTInvId] = useState<number|null>(null);
  // Número completo de la tarjeta simulada, por participante (2026-11-26):
  // vive solo en el teléfono; al registrar solo salen los últimos 4.
  const [cardFull, setCardFull] = useState<Record<number, string>>({});
  // Confirmación en línea para quitar una tarjeta simulada (mismo patrón
  // que eliminar una invitación): solo se ejecuta al confirmar.
  const [confirmRemoveCardId, setConfirmRemoveCardId] = useState<number|null>(null);
  // Confirmación en línea para quitar a un participante (defecto #136-1,
  // 2026-11-28): un clic directo lo sacaba sin preguntar. Mismo patrón
  // que quitar una tarjeta o eliminar una invitación.
  const [confirmRemovePartId, setConfirmRemovePartId] = useState<number|null>(null);
  // Confirmación en línea para agregar el segundo número (2026-12-15,
  // previa A): muestra el costo y la regla antes de colocarlo.
  const [confirmSecondId, setConfirmSecondId] = useState<number|null>(null);
  // Editor de fecha de inicio (2026-12-16, solo organizador): borrador
  // y confirmación en línea antes de guardar, porque mueve calendario,
  // vencimientos y periodo actual para todos.
  const [startDraft, setStartDraft] = useState<string|null>(null);
  // Pasar mi número (2026-12-17): fila propia que se pasa y persona
  // destino elegida; confirmación en línea antes de ejecutar.
  const [transferFromId, setTransferFromId] = useState<number|null>(null);
  const [transferToId, setTransferToId] = useState<string>("");
  const [confirmStart, setConfirmStart] = useState(false);
  // Tarjeta «Comprobante Verificado» (2026-11-27): se abre al tocar el
  // chip de un pago verificado, en «Pagos por participante» o en la lista
  // de asistencia. Solo pagos de turno, no multas.
  const [verifiedCard, setVerifiedCard] = useState<{ participantId: number; participantName: string; quincenaIndex: number } | null>(null);
  const openVerifiedCard = (participantId: number, participantName: string, quincenaIndex: number) => {
    const pay = td.payments.find(x=>x.participantId===participantId && x.quincenaIndex===quincenaIndex);
    if (pay?.verified===1) setVerifiedCard({ participantId, participantName, quincenaIndex });
  };
  // Destino del turno de un excluido (D1): a quién se reasigna el turno y
  // los datos del reemplazo nuevo. Estado local por participante excluido.
  const [reassignTo, setReassignTo] = useState<Record<number, string>>({});
  const [replDraft, setReplDraft] = useState<Record<number, { name: string; email: string }>>({});
  // Resúmenes de una línea para las secciones plegadas (reporte
  // 2026-11-19 16:02): próximo pago del calendario del mes y fecha del
  // periodo en revisión del comprobante.
  const nextPayCal = td.calendar.find((c) => c.date >= todayISO());
  const reviewPeriodDate = tandaProofReview ? td.calendar.find((c) => c.index === tandaProofReview.quincenaIndex)?.date ?? null : null;
  // Rediseño en dos vistas (2026-12-11, «Constrúyelo así» de Heriberto):
  // el invitado (participante común o invitado solo de tanda) ve 4
  // bloques — Mi turno, Pagar, Fechas y entregas, Participantes — y el
  // organizador (organizador, tesorero y suplente: rango >= 2 o admin)
  // ve 5 — Por verificar, Pagar y verificar, Participantes, Dinero de
  // la tanda, Fechas y entregas. Sin cambios de permisos, servidor ni
  // roles: solo orden, rótulos y qué nace abierto. La cabecera ya no es
  // desplegable: importancia, reglas y «Eliminar» quedan visibles.
  const orgView = p.canTreasury;
  // Mientras se arma la tanda (cupos libres o sorteo pendiente),
  // Participantes nace abierto en la vista del organizador.
  const assembling = td.participants.length < td.participantCount || td.turnsLocked !== 1;
  // Cola de verificación: pagos «En revisión» de todos los periodos.
  type PendingVerification = { participantId: number; name: string; quincenaIndex: number; date: string; pay: NonNullable<Tanda["payments"][number]> };
  const pendingQueue: PendingVerification[] = [];
  for (const c of td.calendar) {
    for (const pt of td.participants) {
      const pay = td.payments.find((x) => x.participantId === pt.id && x.quincenaIndex === c.index);
      if (pay?.status === "paid" && pay.verified !== 1) pendingQueue.push({ participantId: pt.id, name: pt.name, quincenaIndex: c.index, date: c.date, pay });
    }
  }
  // Comprobante compartido (2026-12-15, previa C2): los pagos en
  // revisión del mismo periodo con la misma foto se agrupan en una
  // fila y se verifican de una vez. La verificación individual sigue
  // en «Pagar y verificar».
  const pendingGroups: PendingVerification[][] = [];
  for (const q of pendingQueue) {
    const identity = proofIdentity(q.pay.proofUrl);
    const group = identity ? pendingGroups.find((g) => g[0]!.quincenaIndex === q.quincenaIndex && proofIdentity(g[0]!.pay.proofUrl) === identity) : undefined;
    if (group) group.push(q);
    else pendingGroups.push([q]);
  }
  // Pagos verificados sin lectura del comprobante (auditoría): en la
  // vista del organizador quedan como nota dentro de «Pagar y
  // verificar»; al invitado no se le muestran.
  const noRead = td.payments.filter((x) => x.verified === 1 && x.proofUrl && x.proofAmount == null);
  // Mis multas pendientes o en revisión (invitado): se muestran dentro
  // de «Pagar», con su acción de pagarlas; las multas de los demás no
  // se le muestran como apartado.
  const myFines = (p.myParticipantIds ?? [p.myParticipantId]).length > 0
    ? td.fines.filter((f) => (p.myParticipantIds ?? [p.myParticipantId]).includes(f.participantId) && !(f.status === "pagada" && f.verified === 1))
    : [];
  // Resumen nuevo de Participantes (hoy no tenía): cuántos van, si los
  // turnos están fijados y si quedan cupos o turnos por asignar.
  const unassignedTurns = td.participants.filter((pt) => {
    if (pt.excluded !== 1 || pt.drawOrder == null) return false;
    return !td.participants.some((o) => o.extraDrawOrder === pt.drawOrder || o.replacesParticipantId === pt.id);
  }).length;
  const freeSlots = Math.max(0, td.participantCount - td.participants.length);
  const partSummary = `${td.participants.length} de ${td.participantCount}${td.turnsLocked === 1 ? " · turnos fijados" : " · sorteo pendiente"}${freeSlots > 0 ? ` · ${freeSlots} cupo${freeSlots === 1 ? "" : "s"} libre${freeSlots === 1 ? "" : "s"}` : ""}${unassignedTurns > 0 ? ` · ${unassignedTurns} turno${unassignedTurns === 1 ? "" : "s"} por asignar` : ""}`;
  // Cuentas de un periodo para su título: pendientes (sin contar al
  // receptor, regla «pagas 5, recibes 5») y pagados sin verificar.
  const periodCounts = (c: Tanda["calendar"][number]) => {
    const pendCount = td.participants.filter((pt) => c.receiverId !== pt.id && (td.payments.find((pay) => pay.participantId === pt.id && pay.quincenaIndex === c.index)?.status || "pending") !== "paid").length;
    const unverified = td.participants.filter((pt) => { const pay = td.payments.find((pay) => pay.participantId === pt.id && pay.quincenaIndex === c.index); return pay?.status === "paid" && pay.verified !== 1; }).length;
    return { pendCount, unverified };
  };
  const periodTitle = (c: Tanda["calendar"][number]) => {
    const { pendCount, unverified } = periodCounts(c);
    return `Periodo ${c.index + 1} · ${fmtDate(c.date)}${c.receiverName ? ` · recibe ${c.receiverName}` : ""} · ${pendCount === 0 && td.participants.length > 0 ? (unverified > 0 ? `Todos con comprobante · ${unverified} por verificar` : "Todos los pagos están verificados") : `${pendCount} pago(s) pendiente(s)`}`;
  };
  // Filas de pago de un periodo (las mismas de «Pagos por
  // participante»): chip por participante, comprobante con importe
  // leído, subir/cambiar, Mercado Pago, verificar/retirar, marcar
  // pendiente y recordatorio. En la vista del organizador, en el
  // periodo actual se suman los botones de la reunión («Marcar
  // atrasado», «Aplicar multa»): la ronda actual ES el periodo actual,
  // así que la «Reunión del grupo» deja de ser apartado aparte.
  const periodRows = (c: Tanda["calendar"][number], showMeetingActions: boolean) => (
    <div className="mt-2 space-y-1">
      {td.participants.map((pt) => {
        const pay = td.payments.find((x) => x.participantId === pt.id && x.quincenaIndex === c.index);
        const paid = pay?.status === "paid";
        const verified = paid && pay?.verified === 1;
        // Regla «pagas 5, recibes 5» (2026-12-11): el receptor no
        // paga en su propio periodo — su fila dice «Recibe» y no
        // ofrece subir comprobante ni recordatorio.
        const isRecv = c.receiverId === pt.id && !paid;
        const payUrls = proofUrlsOf(pay);
        const paySum = tandaProofSumOf(proofAmountsOf(pay));
        // Comprobante compartido: el importe leído es el total de los
        // números cubiertos; se compara contra ese total, no una cuota.
        const sharedIds = sharedSiblingIds(td, pt.id, c.index);
        const coveredExpected = Math.round(td.amountPerQuincena * (1 + sharedIds.length) * 100) / 100;
        // Fila de la reunión del periodo actual: la multa y los
        // botones de pase de lista viven aquí; el receptor no se
        // marca atrasado ni se multa, y el excluido tampoco.
        const attItem = showMeetingActions && c.index === td.attendance.index
          ? td.attendance.items.find((it) => it.participantId === pt.id) ?? null
          : null;
        return (
          <span key={pt.id} className={`block py-2 px-3 text-xs font-semibold ${verified ? "bg-green-100 text-green-900" : paid ? "bg-amber-100 text-amber-900" : "bg-[var(--surface2)]"}`}>
            {verified ? <button type="button" aria-label={`Ver comprobante verificado de ${pt.name} periodo ${c.index + 1}`} className="block text-left underline font-bold" onClick={() => openVerifiedCard(pt.id, pt.name, c.index)}>{pt.name}{isSecondNumberRow(td, pt) ? " · segundo número" : ""}: Pago verificado{pay?.paidDate ? ` · pagó el ${fmtDate(pay.paidDate)}` : ""}</button> : <span className="block">{pt.name}{isSecondNumberRow(td, pt) ? " · segundo número" : ""}: {isRecv ? "Recibe" : paid ? `En revisión${pay?.proofUrl ? " (con comprobante)" : " (sin comprobante)"}${pay?.paidDate ? ` · ${fmtDate(pay.paidDate)}` : ""}` : "Pendiente"}{attItem && attItem.fineAmount > 0 ? <> · Multa {money(attItem.fineAmount)}</> : ""}</span>}
            {paid && payUrls.length > 0 && paySum != null && <span className="block">Comprobante {money2(paySum)} · Tanda {money(coveredExpected)}{sharedIds.length > 0 ? ` (${1 + sharedIds.length} números)` : ""}{Math.abs(paySum - coveredExpected) > 0.51 ? " · No coincide con el monto" : " · Coincide con el monto"}{payUrls.length > 1 ? ` · ${payUrls.length} fotos` : ""}</span>}
            <span className="flex flex-wrap gap-1 mt-1.5">
              {payUrls.map((u, i) => <span key={i} className="flex items-center gap-1"><img loading="lazy" decoding="async" src={u} alt={`Comprobante de pago de ${pt.name} periodo ${c.index + 1}`} className="w-8 h-8 object-cover rounded-md border border-[var(--border)]" /><button aria-label={`Ver comprobante${payUrls.length > 1 ? ` ${i + 1}` : ""} de ${pt.name} periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)]" onClick={() => setReceiptView(u)}>Ver comprobante</button></span>)}
              {!isRecv && (p.canTreasury || p.isOwn(pt.id)) && <label className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)] cursor-pointer" aria-label={`Subir comprobante de ${pt.name} periodo ${c.index + 1} de ${td.name}`}>{pay?.proofUrl ? "Cambiar comprobante" : "Subir comprobante"}<input type="file" accept="image/*" multiple className="hidden" aria-label={`Archivo del comprobante de ${pt.name} periodo ${c.index + 1}`} onChange={e => { const fs = Array.from(e.target.files ?? []).slice(0, 3); if (fs.length > 0) void pickTandaProof({ tandaId: td.id, participantId: pt.id, participantName: pt.name, quincenaIndex: c.index, files: fs, prevAccountId: pay?.movementAccountId ?? null, alsoParticipantIds: [...new Set([...alsoCandidatesFor(td, pt, c), ...(p.canTreasury ? (p.myParticipantIds ?? [p.myParticipantId]).filter((id): id is number => id != null && id !== pt.id && c.receiverId !== id && td.payments.find((x) => x.participantId === id && x.quincenaIndex === c.index)?.status !== "paid") : [])])] }); e.target.value = ""; }} /></label>}
              {!paid && !isRecv && (() => { const orderId = mpOrders[mpOrderKey(td.id, c.index)] || pay?.mpOrderId || null; if (orderId) { return (<>{p.canTreasury && <button aria-label={`Verificar pago de Mercado Pago de ${pt.name} periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)]" disabled={checkMpOrder.isPending} onClick={() => checkMpOrder.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index, orderId })}>{checkMpOrder.isPending ? "Verificando…" : "Verificar en Mercado Pago"}</button>}{p.isOwn(pt.id) && <button aria-label={`Cancelar el pago de Mercado Pago de ${pt.name} periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)]" onClick={() => mpClearOrder(td.id, c.index)}>Cancelar</button>}<span className="text-[var(--dim)]">Pago abierto en Mercado Pago (PRUEBA).</span></>); } if (!p.isOwn(pt.id)) return null; return (<><button aria-label={`Pagar con Mercado Pago el periodo ${c.index + 1} de ${pt.name} en ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)]" disabled={createMpOrder.isPending} onClick={() => createMpOrder.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index })}>{createMpOrder.isPending ? "Abriendo pago…" : "Pagar con Mercado Pago · PRUEBA"}</button><span className="text-[var(--dim)]">PRUEBA: pague con una cuenta compradora de prueba de Mercado Pago, no con su cuenta real.</span></>); })()}
              {paid && !verified && p.canVerify && <button aria-label={`Verificar y confirmar el pago de ${pt.name} periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--green)] text-[var(--bg)] rounded-full px-2 py-1 font-bold" onClick={() => verifyPay.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index, verified: true })}>Verificar pago</button>}
              {verified && p.canVerify && <button aria-label={`Retirar la verificación del pago de ${pt.name} periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)]" onClick={() => verifyPay.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index, verified: false })}>Retirar verificación</button>}
              {paid && (p.canTreasury || p.isOwn(pt.id)) && <button aria-label={`Marcar pendiente a ${pt.name} periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)]" onClick={() => setPay.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index, status: "pending" })}>Marcar pendiente</button>}
              {!paid && !isRecv && p.canTreasury && <button aria-label={`Enviar recordatorio a ${pt.name} periodo ${c.index + 1}`} className="bg-[var(--surface)] rounded-full px-2 py-1 font-bold border border-[var(--border)]" onClick={() => remindPay.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index })}>{pay?.reminderSent ? "Recordatorio enviado" : "Enviar recordatorio"}</button>}
              {showMeetingActions && c.index === td.attendance.index && !isRecv && !paid && pt.excluded !== 1 && p.canTreasury && <button aria-label={`Marcar atrasado a ${pt.name} periodo ${c.index + 1}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" onClick={() => setPay.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index, status: "late" })}>Marcar atrasado</button>}
              {showMeetingActions && c.index === td.attendance.index && !isRecv && pay?.status === "late" && pt.excluded !== 1 && td.kind === "compartamos" && td.fineAmount > 0 && p.canTreasury && <button aria-label={`Aplicar multa a ${pt.name} periodo ${c.index + 1}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" onClick={() => addFine.mutate({ tandaId: td.id, participantId: pt.id, quincenaIndex: c.index, reason: "retardo" })}>Aplicar multa {money(td.fineAmount)}</button>}
            </span>
          </span>
        );
      })}
      {td.participants.length === 0 && <span className="text-xs text-[var(--dim)]">Agregue participantes.</span>}
    </div>
  );
  // «Pagar» (invitado) / «Pagar y verificar» (organizador): el ÚNICO
  // lugar canónico para pagar, por periodo, con el periodo actual
  // abierto y los demás cerrados dentro. En la vista del organizador
  // las filas del periodo actual traen además los botones de la
  // reunión, y los pagos sin lectura quedan como nota al final.
  const pagarBlock = (title: string) => (
    <div id="tanda-pagar">
      <CollapsibleCard
        flat
        defaultOpen
        title={<h4 className="font-display font-bold text-sm">{title}</h4>}
        above={<>
          <p className="text-xs text-[var(--dim)]">Comprobante verificado por el organizador o el tesorero.</p>
          {(() => { const ps = tandaPaymentsSummary(td.calendar, td.participants, td.payments); return <p className="text-xs text-[var(--dim)]">{ps.verified} pagos verificados · {ps.unverified} por verificar · {ps.pending} pendientes</p>; })()}
        </>}
      >
        {!orgView && myFines.length > 0 && (
          <div className="mt-2">
            <p className="text-sm font-bold">Sus multas</p>
            <div className="divide-y divide-[var(--border)]">
              {myFines.map((f) => <FineRow key={f.id} td={td} p={p} f={f} payFine={payFine} verifyFine={verifyFine} setReceiptView={setReceiptView} />)}
            </div>
            {(payFine.error || verifyFine.error) && <p className="text-sm text-[var(--red)] mt-1">{String(payFine.error || verifyFine.error)}</p>}
          </div>
        )}
        <div className="divide-y divide-[var(--border)] mt-2">
          {td.calendar.map((c) => (
            <CollapsibleCard
              key={c.index}
              flat
              defaultOpen={c.index === td.attendance.index}
              title={<p className="text-sm font-bold">{periodTitle(c)}</p>}
              toggleLabel={`Periodo ${c.index + 1} de ${td.name}`}
            >
              {periodRows(c, orgView)}
            </CollapsibleCard>
          ))}
        </div>
        {(uploadProof.error || verifyPay.error || remindPay.error || createMpOrder.error || checkMpOrder.error) && <p className="text-sm text-[var(--red)] mt-1">{String(uploadProof.error || verifyPay.error || remindPay.error || createMpOrder.error || checkMpOrder.error)}</p>}
        {orgView && (setPay.error || addFine.error) && <p className="text-sm text-[var(--red)] mt-1">{String(setPay.error || addFine.error)}</p>}
        {orgView && noRead.length > 0 && <p className="text-xs text-[var(--dim)] mt-2">{noRead.length} {noRead.length === 1 ? "pago verificado" : "pagos verificados"} sin lectura del importe · quedan como registro</p>}
      </CollapsibleCard>
    </div>
  );
  // «Por verificar» (NUEVO, vista del organizador): la cola de
  // verificación, el trabajo diario del organizador. Nace abierto
  // cuando hay pagos por verificar; si no hay, cerrado con el resumen
  // «Nada por verificar».
  const porVerificarBlock = (
    <div>
      <CollapsibleCard
        flat
        defaultOpen={pendingGroups.length > 0}
        title={<h4 className="font-display font-bold text-sm">Por verificar</h4>}
        above={<p className="text-xs text-[var(--dim)] mt-0.5">{pendingGroups.length > 0 ? `${pendingGroups.length} por verificar` : "Nada por verificar"}</p>}
      >
        {pendingGroups.length === 0 ? (
          <p className="text-sm text-[var(--dim)] mt-2">Nada por verificar.</p>
        ) : (
          <div className="divide-y divide-[var(--border)] mt-2">
            {pendingGroups.map((group) => {
              const q = group[0]!;
              const urls = proofUrlsOf(q.pay);
              const sum = tandaProofSumOf(proofAmountsOf(q.pay));
              const coveredExpected = Math.round(td.amountPerQuincena * group.length * 100) / 100;
              const names = [...new Set(group.map((g) => g.name))].join(" y ");
              const numbers = group.map((g) => td.participants.find((x) => x.id === g.participantId)?.drawOrder).filter((n): n is number => n != null).sort((a, b) => a - b);
              return (
                <div key={`${q.participantId}-${q.quincenaIndex}`} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="text-sm flex-1 min-w-[120px]"><b>{names}</b> · Periodo {q.quincenaIndex + 1}{q.date ? ` · ${fmtDate(q.date)}` : ""}</span>
                  <span className="text-xs text-[var(--dim)]">{sum != null ? <>Comprobante {money2(sum)} · Tanda {money(coveredExpected)}{group.length > 1 ? ` (${group.length} números${numbers.length > 0 ? `: ${numbers.map((n) => `n.º ${n}`).join(" y ")}` : ""})` : ""}{Math.abs(sum - coveredExpected) > 0.51 ? " · No coincide" : " · Coincide"}</> : "Comprobante sin lectura del importe"} · En revisión</span>
                  <span className="flex flex-wrap gap-1">
                    {urls.map((u, i) => <button key={i} aria-label={`Ver comprobante${urls.length > 1 ? ` ${i + 1}` : ""} de ${names} periodo ${q.quincenaIndex + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" onClick={() => setReceiptView(u)}>Ver comprobante</button>)}
                    {p.canVerify && <button aria-label={`Verificar pago de ${names} periodo ${q.quincenaIndex + 1} de ${td.name}`} className="bg-[var(--green)] text-[var(--bg)] rounded-full px-2 py-1 text-xs font-bold" onClick={() => verifyPay.mutate({ tandaId: td.id, participantId: q.participantId, alsoParticipantIds: group.length > 1 ? group.slice(1).map((g) => g.participantId) : undefined, quincenaIndex: q.quincenaIndex, verified: true })}>Verificar pago</button>}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {verifyPay.error && <p className="text-sm text-[var(--red)] mt-1">{String(verifyPay.error)}</p>}
      </CollapsibleCard>
    </div>
  );
  // Sorteo (vista del organizador, solo hasta el sorteo): después del
  // sorteo DESAPARECE como apartado y queda la línea «Turnos fijados»
  // en la cabecera. Los números fijos se siguen poniendo en
  // Participantes antes del sorteo.
  const sorteoBlock = (
    <div>
      <CollapsibleCard
        flat
        title={<h4 className="font-display font-bold text-sm">Sorteo</h4>}
        above={<p className="text-xs text-[var(--dim)] mt-0.5">{td.drawMode === "weighted" ? "Por cumplimiento" : "Al azar"} · {td.participants.length} de {td.participantCount} participantes{td.turnsLocked === 1 ? " · Turnos fijados" : ""}</p>}
      >
        {p.canManage && <div className="flex flex-wrap gap-2 items-center mt-2">
          <select aria-label={`Modo de sorteo de ${td.name}`} className={inputCls + " w-auto"} value={drawSel[td.id] || td.drawMode} onChange={e => setDrawSel({ ...drawSel, [td.id]: e.target.value as "random" | "weighted" })}><option value="random">Al azar</option><option value="weighted">Por cumplimiento</option></select>
          <button aria-label={`Hacer sorteo de ${td.name}`} className={btnPrimary} onClick={() => drawTanda.mutate({ id: td.id, mode: (drawSel[td.id] || td.drawMode) as "random" | "weighted" })} disabled={td.participants.length < 2 || drawTanda.isPending || td.turnsLocked === 1}>Hacer sorteo</button>
        </div>}
        {p.canManage && td.participants.length < 2 && td.turnsLocked !== 1 && <p className="text-xs text-[var(--red)] mt-1">Para el sorteo se necesitan al menos 2 participantes ({td.participants.length} de {td.participantCount} ahora). Agregue participantes en la sección de abajo.</p>}
        {td.turnsLocked !== 1 && (() => {
          const fixed = td.participants.filter((pt) => pt.fixedDrawOrder != null);
          const hasTreasurer = td.participants.some((pt) => pt.role === "tesorero");
          return (<>
            <p className="text-xs text-[var(--dim)] mt-2">{fixed.length > 0
              ? <>Números fijos: <b>{fixed.map((pt) => isSecondNumberRow(td, pt) ? `${pt.name} (segundo número): n.º ${pt.fixedDrawOrder}` : `${pt.role === "organizador" ? "Organizador" : "Tesorero"}: n.º ${pt.fixedDrawOrder}`).join(" · ")}</b> · los demás se sortean entre los números libres.</>
              : "Sin números fijos: todos los participantes se sortean."}</p>
            {p.canManage && !hasTreasurer && <p className="text-xs text-[var(--dim)] mt-1">Aún no hay Tesorero asignado: solo el Organizador puede tener número fijo. Asigne el Tesorero en la lista de participantes antes de sortear.</p>}
          </>);
        })()}
        <span className="text-xs text-[var(--dim)]">Modo guardado: <b>{td.drawMode === "weighted" ? "Por cumplimiento" : "Al azar"}</b>{td.turnsLocked === 1 && <> · <b>Turnos fijados, no se puede repetir el sorteo</b></>}</span>
        <p className="text-xs text-[var(--dim)] mt-2"><b>Al azar:</b> igual para todos. <b>Por cumplimiento:</b> premia la puntualidad.</p>
        {drawTanda.error && <p className="text-sm text-[var(--red)] mt-1">{String(drawTanda.error)}</p>}
      </CollapsibleCard>
    </div>
  );
  // «Dinero de la tanda» (vista del organizador): fusión de «Saldos
  // separados» y «Multas». Un solo sitio para el dinero, con el
  // formulario de movimiento de fondos dentro.
  const dineroBlock = (
    <div>
      <CollapsibleCard
        flat
        title={<h4 className="font-display font-bold text-sm">Dinero de la tanda</h4>}
        above={<p className="text-xs text-[var(--dim)] mt-0.5">Aportación {money(td.balances.aportacion)} · Fondo solidario {money(td.balances.fondo)} · Multas pendientes {money(td.balances.multasPendientes)}</p>}
      >
        <div className="grid grid-cols-3 gap-2 mt-2 text-center">
          <div><p className="text-xs text-[var(--dim)]">Aportación</p><p className="font-display font-bold text-sm whitespace-nowrap">{money(td.balances.aportacion)}</p></div>
          <div><p className="text-xs text-[var(--dim)]">Fondo solidario</p><p className="font-display font-bold text-sm whitespace-nowrap">{money(td.balances.fondo)}</p></div>
          <div><p className="text-xs text-[var(--dim)]">Multas pendientes</p><p className="font-display font-bold text-sm whitespace-nowrap">{money(td.balances.multasPendientes)}</p>{td.balances.multasCobradas > 0 && <p className="text-xs text-[var(--dim)]">Cobradas {money(td.balances.multasCobradas)}</p>}</div>
        </div>
        {p.canTreasury && <div className="flex flex-wrap gap-2 mt-2 items-end">
          <div><Label htmlFor={`fund-amount-${td.id}`}>Monto ($)</Label><input id={`fund-amount-${td.id}`} aria-label={`Monto del movimiento de fondos de ${td.name}`} type="number" min="1" className={inputCls + " w-32"} value={fundAmount[td.id] || ""} onChange={e => setFundAmount({ ...fundAmount, [td.id]: e.target.value })} /></div>
          <div className="flex-1 min-w-[140px]"><Label htmlFor={`fund-note-${td.id}`}>Nota (opcional)</Label><input id={`fund-note-${td.id}`} aria-label={`Nota del movimiento de fondos de ${td.name}`} className={inputCls} value={fundNote[td.id] || ""} onChange={e => setFundNote({ ...fundNote, [td.id]: e.target.value })} placeholder="Ej. Aporte al fondo" /></div>
          <button aria-label={`Registrar movimiento de fondos de ${td.name}`} className={btnGhost} onClick={() => addFundEntry.mutate({ tandaId: td.id })} disabled={!fundAmount[td.id] || addFundEntry.isPending}>Registrar</button>
        </div>}
        {addFundEntry.error && <p className="text-sm text-[var(--red)] mt-1">{String(addFundEntry.error)}</p>}
        {td.fines.length > 0 && (
          <div className="divide-y divide-[var(--border)] mt-2">
            {td.fines.map((f) => <FineRow key={f.id} td={td} p={p} f={f} payFine={payFine} verifyFine={verifyFine} setReceiptView={setReceiptView} />)}
          </div>
        )}
        {(payFine.error || verifyFine.error) && <p className="text-sm text-[var(--red)] mt-1">{String(payFine.error || verifyFine.error)}</p>}
      </CollapsibleCard>
    </div>
  );
  // «Fechas y entregas» (las dos vistas): fusión del calendario del
  // mes (rejilla) y del calendario de entregas (lista). El calendario
  // ya no sube comprobantes: «Pagar» es el único lugar para pagar.
  const fechasBlock = (
    <div>
      <CollapsibleCard
        flat
        title={<h4 className="font-display font-bold text-sm">Fechas y entregas</h4>}
        above={(() => { const cs = tandaCalendarSummary(td.calendar, td.deliveries); return <p className="text-xs text-[var(--dim)] mt-0.5">{td.calendar.length} periodos · {nextPayCal ? `próximo pago ${fmtDate(nextPayCal.date)}` : "sin pagos próximos"} · {cs.assigned} con receptor · {cs.confirmed} entregas confirmadas</p>; })()}
      >
        <TandaMonthCalendar td={td} />
        {td.calendar.length === 0 && <p className="text-sm text-[var(--dim)] mt-2">Aún no hay periodos.</p>}
        <div className="divide-y divide-[var(--border)] mt-2">
          {td.calendar.map((c) => (
            <div key={c.index} className="py-3">
              <p className="text-xs text-[var(--dim)]">Periodo {c.index + 1} · {fmtDate(c.date)}</p>
              <p className={c.receiverName ? "font-display font-bold text-lg" : "font-display text-lg text-[var(--dim)]"}>{fechaCobro(c)}</p>
              {c.turnNote === "reasignado" && <p className="text-xs text-[var(--dim)]">Turno reasignado.</p>}
              <p className="text-sm whitespace-nowrap">{money(c.amount)}</p>
              {c.receiverName && (() => { const dv = td.deliveries.find((x) => x.quincenaIndex === c.index); return (
                <span className="block mt-1.5 space-y-1">
                  <span className="block text-xs">Entrega: {dv?.organizerConfirmed === 1 ? <b className="text-[var(--green)]">Confirmada por el organizador</b> : "Sin confirmar por el organizador"} · Recepción: {dv?.receiverConfirmed === 1 ? <b className="text-[var(--green)]">Confirmada por quien recibe</b> : "Sin confirmar por quien recibe"}</span>
                  <span className="flex flex-wrap gap-1">
                    {dv?.organizerConfirmed !== 1 && p.canTreasury && <button aria-label={`Confirmar entrega del periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" onClick={() => confirmDelivery.mutate({ tandaId: td.id, quincenaIndex: c.index, receiverId: c.receiverId, by: "organizador" })}>Confirmo entrega</button>}
                    {dv?.receiverConfirmed !== 1 && (p.isAdmin || p.isOwn(c.receiverId ?? -1)) && <button aria-label={`Confirmar recepción del periodo ${c.index + 1} de ${td.name}`} className="bg-[var(--surface)] rounded-full px-2 py-1 text-xs font-bold border border-[var(--border)]" onClick={() => confirmDelivery.mutate({ tandaId: td.id, quincenaIndex: c.index, receiverId: c.receiverId, by: "receptor" })}>Confirmo recepción</button>}
                  </span>
                </span>
              ); })()}
            </div>
          ))}
        </div>
        {confirmDelivery.error && <p className="text-sm text-[var(--red)] mt-1">{String(confirmDelivery.error)}</p>}
      </CollapsibleCard>
    </div>
  );
  // Participantes (las dos vistas): ahora CON resumen. En la vista
  // del invitado la caja «Invitar por correo» no se muestra en
  // absoluto; solo su propia invitación pendiente, si la tiene, con
  // Aceptar/Rechazar (el flujo de aceptación vive aquí y no se puede
  // romper). Todo lo demás —roles, números fijos, agregar, invitar,
  // quitar, reasignar— sigue como hoy, cerrado por permisos.
  const participantesBlock = (
    <div>
      <CollapsibleCard
        flat
        defaultOpen={orgView ? assembling : false}
        title={<h4 className="font-display font-bold text-sm">Participantes ({td.participants.length}/{td.participantCount})</h4>}
        above={<p className="text-xs text-[var(--dim)] mt-0.5">{partSummary}</p>}
      >
        {td.participants.length === 0 && <p className="text-sm text-[var(--dim)] mt-2">Aún no hay participantes. Agréguelos con el formulario de abajo.</p>}
        <div className="divide-y divide-[var(--border)] mt-2">
          {[...td.participants].sort((a, b) => (a.drawOrder ?? 999) - (b.drawOrder ?? 999)).map((pt) => {
            // Destino del turno de un excluido (D1, 2026-11-26): quién lo
            // cubre — un reemplazo (replacesParticipantId) o un participante
            // activo con turno extra (extraDrawOrder).
            const cover = pt.excluded === 1 ? td.participants.find((o) => o.extraDrawOrder === pt.drawOrder || o.replacesParticipantId === pt.id) ?? null : null;
            const turnCovered = cover != null;
            const replacedName = pt.replacesParticipantId != null ? td.participants.find((o) => o.id === pt.replacesParticipantId)?.name ?? null : null;
            const forVotes = td.votes.filter((v) => v.targetParticipantId === pt.id && v.vote === "excluir").length;
            const againstVotes = td.votes.filter((v) => v.targetParticipantId === pt.id && v.vote === "no").length;
            const fullNum = cardFull[pt.id] || "";
            return (
              <span key={pt.id} className="block py-3 text-sm">
                <b>{pt.drawOrder ? `#${pt.drawOrder} · ` : ""}{pt.name}</b>{isSecondNumberRow(td, pt) && <span className="text-xs"> · segundo número</span>}{pt.fixedDrawOrder != null && !pt.drawOrder && <span className="text-xs"> · n.º {pt.fixedDrawOrder} fijo</span>}
                <span className="block text-xs">{pt.cardLast4 ? `•••• ${pt.cardLast4} registrada` : "Sin tarjeta registrada"}</span>
                {pt.cardLast4 && (p.isOwn(pt.id) || p.canManage) && <span className="block mt-0.5">{confirmRemoveCardId === pt.id ? <span className="flex gap-1 items-center"><span className="text-xs">¿Quitar la tarjeta simulada?</span><button aria-label={`Confirmar quitar la tarjeta simulada de ${pt.name}`} className="text-xs underline font-bold" onClick={() => { setCard.mutate({ id: pt.id, cardLast4: null }); setConfirmRemoveCardId(null); }}>Sí, quitar</button><button aria-label="Cancelar quitar la tarjeta simulada" className="text-xs underline" onClick={() => setConfirmRemoveCardId(null)}>Cancelar</button></span> : <button aria-label={`Quitar tarjeta simulada de ${pt.name}`} className="text-xs underline font-bold" onClick={() => setConfirmRemoveCardId(pt.id)}>Quitar tarjeta</button>}</span>}
                {pt.replacesParticipantId != null && <span className="block text-xs mt-0.5">Reemplazo{replacedName ? ` de ${replacedName}` : ""}{pt.replacementPending > 0 ? <> · Debe cubrir <b className="text-[var(--red)]">{money(pt.replacementPending)}</b> pendiente antes de recibir el fondo.</> : " · Sin pendiente."}</span>}
                <span className="block text-xs mt-0.5">Puntaje: <b>{pt.stats.score}/100</b> · {pt.stats.paidCountTanda}/{Math.max(pt.stats.dueCountTanda, pt.stats.paidCountTanda)} pagos · {pt.stats.onTimePct}% puntuales · Racha: <b>{pt.stats.streak}</b>{pt.excluded === 1 && <> · <b className="text-[var(--red)]">Fuera de la tanda</b>{turnCovered && cover ? <> · Turno cubierto por <b>{cover.name}</b></> : pt.drawOrder != null ? " · Turno por asignar" : ""}</>}</span>
                <span className="flex gap-1 mt-1 items-center">{p.canManage ? <select aria-label={`Rol de ${pt.name} en ${td.name}`} className={inputCls + " w-auto !py-1 !px-2 text-xs"} value={pt.role} onChange={e => setRole.mutate({ tandaId: td.id, participantId: pt.id, role: e.target.value as "organizador" | "tesorero" | "suplente" | "participante" })}><option value="participante">Participante</option><option value="organizador">Organizador</option><option value="tesorero">Tesorero</option><option value="suplente">Suplente</option></select> : <span className="text-xs font-bold">{pt.role === "organizador" ? "Organizador" : pt.role === "tesorero" ? "Tesorero" : pt.role === "suplente" ? "Suplente" : "Participante"}</span>}{pt.excluded !== 1 && (p.isParticipant || p.isAdmin) && !p.isOwn(pt.id) && <><button aria-label={`Proponer exclusión de ${pt.name} de ${td.name}`} className="text-xs underline font-bold" onClick={() => voteExclude.mutate({ tandaId: td.id, targetParticipantId: pt.id, vote: "excluir" })}>Proponer exclusión</button><button aria-label={`Votar en contra de la exclusión de ${pt.name} de ${td.name}`} className="text-xs underline font-bold" onClick={() => voteExclude.mutate({ tandaId: td.id, targetParticipantId: pt.id, vote: "no" })}>Votar en contra</button></>}</span>
                {td.turnsLocked !== 1 && (pt.role === "organizador" || pt.role === "tesorero" || ((pt.email || "").trim() !== "" && td.participants.some((o) => o.id !== pt.id && (o.email || "").trim().toLowerCase() === (pt.email || "").trim().toLowerCase() && (o.role === "organizador" || o.role === "tesorero")))) && p.canManage && (
                  <span className="flex gap-1 mt-1 items-center">
                    <label htmlFor={`fixed-${pt.id}`} className="text-xs font-bold">Número fijo</label>
                    <select id={`fixed-${pt.id}`} aria-label={`Número fijo de ${pt.name} en ${td.name}`} className={inputCls + " w-auto !py-1 !px-2 text-xs"} value={pt.fixedDrawOrder ?? ""} onChange={e => setFixed.mutate({ tandaId: td.id, participantId: pt.id, number: e.target.value === "" ? null : Number(e.target.value) })}>
                      <option value="">Sin fijo</option>
                      {Array.from({ length: td.participantCount }, (_, i) => i + 1).map((n) => (<option key={n} value={n} disabled={td.participants.some((o) => o.id !== pt.id && o.fixedDrawOrder === n)}>n.º {n}</option>))}
                    </select>
                    {pt.fixedDrawOrder != null && <span className="text-xs font-bold">n.º {pt.fixedDrawOrder} fijo</span>}
                  </span>
                )}
                {(forVotes > 0 || againstVotes > 0) && <span className="block text-xs mt-0.5">Votos para excluir: <b>{forVotes}</b> a favor · <b>{againstVotes}</b> en contra de {td.participants.filter((p) => p.excluded !== 1).length} activos (se excluye con más de la mitad).</span>}
                {pt.excluded === 1 && pt.drawOrder != null && !turnCovered && p.canManage && (
                  <span className="block mt-1 space-y-1">
                    <span className="block text-xs font-bold">Turno n.º {pt.drawOrder} por asignar</span>
                    <span className="flex gap-1 items-center">
                      <select aria-label={`Reasignar el turno de ${pt.name} a`} className={inputCls + " w-auto !py-1 !px-2 text-xs"} value={reassignTo[pt.id] || ""} onChange={e => setReassignTo({ ...reassignTo, [pt.id]: e.target.value })}>
                        <option value="">Reasignar turno a…</option>
                        {td.participants.filter((o) => o.id !== pt.id && o.excluded !== 1).map((o) => (<option key={o.id} value={o.id}>{o.name}</option>))}
                      </select>
                      <button aria-label={`Confirmar reasignación del turno de ${pt.name}`} className="text-xs underline font-bold" disabled={!reassignTo[pt.id] || reassignTurn.isPending} onClick={() => reassignTurn.mutate({ tandaId: td.id, excludedParticipantId: pt.id, newParticipantId: Number(reassignTo[pt.id]) })}>Reasignar</button>
                    </span>
                    <span className="flex gap-1 items-center">
                      <input aria-label={`Nombre del reemplazo de ${pt.name}`} placeholder="Nombre del reemplazo" className={inputCls + " w-44 !py-1 !px-2 text-xs"} value={replDraft[pt.id]?.name || ""} onChange={e => setReplDraft({ ...replDraft, [pt.id]: { name: e.target.value, email: replDraft[pt.id]?.email || "" } })} />
                      <input aria-label={`Correo del reemplazo de ${pt.name}`} type="email" placeholder="Correo (opcional)" className={inputCls + " w-44 !py-1 !px-2 text-xs"} value={replDraft[pt.id]?.email || ""} onChange={e => setReplDraft({ ...replDraft, [pt.id]: { name: replDraft[pt.id]?.name || "", email: e.target.value } })} />
                      <button aria-label={`Agregar reemplazo de ${pt.name}`} className="text-xs underline font-bold" disabled={!(replDraft[pt.id]?.name || "").trim() || addReplacement.isPending} onClick={() => addReplacement.mutate({ tandaId: td.id, excludedParticipantId: pt.id, name: (replDraft[pt.id]?.name || "").trim(), email: (replDraft[pt.id]?.email || "").trim() || undefined })}>Agregar reemplazo</button>
                    </span>
                  </span>
                )}
                {!pt.cardLast4 && p.isOwn(pt.id) && <span className="flex gap-1 mt-1"><input aria-label={`Número completo de la tarjeta simulada de ${pt.name}`} maxLength={19} inputMode="numeric" placeholder="Número completo (solo se guardan los últimos 4)" className={inputCls + " w-56"} value={fullNum} onChange={e => setCardFull({ ...cardFull, [pt.id]: e.target.value.replace(/[^0-9]/g, "").slice(0, 16) })} /><button aria-label={`Registrar tarjeta simulada de ${pt.name}`} className="text-xs underline font-bold" disabled={!luhnOk(fullNum) || setCard.isPending} onClick={() => setCard.mutate({ id: pt.id, cardLast4: fullNum.slice(-4) })}>Registrar</button></span>}
                {fullNum.length > 0 && !luhnOk(fullNum) && <span className="block text-xs text-[var(--red)]">El número no es válido. Revíselo.</span>}
                {p.canManage && pt.excluded !== 1 && (pt.email || "").trim() !== "" && td.participants.filter((o) => o.excluded !== 1 && (o.email || "").trim().toLowerCase() === (pt.email || "").trim().toLowerCase()).length === 1 && (
                  <span className="block mt-0.5">
                    {confirmSecondId === pt.id ? (
                      <span className="block border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]">
                        <span className="block text-xs font-bold">Agregar segundo número a {pt.name}</span>
                        <span className="block text-xs mt-1">Ocupará un cupo más de la tanda. Pagará {money(Math.round(td.amountPerQuincena * 2 * 100) / 100)} en los periodos ajenos y {money(td.amountPerQuincena)} en cada uno de sus turnos, y recibirá el fondo dos veces.</span>
                        <span className="block text-xs mt-1">Solo usted, como organizador, puede autorizar el segundo número.</span>
                        <span className="flex gap-2 mt-2 flex-wrap">
                          <button aria-label={`Confirmar agregar segundo número a ${pt.name} en ${td.name}`} className={btnPrimary} disabled={addSecond.isPending} onClick={() => { addSecond.mutate({ tandaId: td.id, participantId: pt.id }, { onSuccess: () => setConfirmSecondId(null) }); }}>Agregar segundo número</button>
                          <button aria-label="Cancelar agregar segundo número" className={btnGhost} onClick={() => setConfirmSecondId(null)}>Cancelar</button>
                        </span>
                      </span>
                    ) : td.participants.length >= td.participantCount ? (
                      <span className="flex flex-wrap gap-1 items-center"><button aria-label={`Agregar segundo número a ${pt.name} en ${td.name}`} className="text-xs underline font-bold opacity-50" disabled>Agregar segundo número</button><span className="text-xs text-[var(--dim)]">Para agregar un segundo número hace falta un cupo libre.</span></span>
                    ) : (
                      <button aria-label={`Agregar segundo número a ${pt.name} en ${td.name}`} className="text-xs underline font-bold" onClick={() => setConfirmSecondId(pt.id)}>Agregar segundo número</button>
                    )}
                  </span>
                )}
                {p.canManage && pt.excluded !== 1 && p.isOwn(pt.id) && (() => {
                  const candidates = td.participants.filter((o) => o.id !== pt.id && o.excluded !== 1 && (o.email || "").trim() !== "" && (o.email || "").trim().toLowerCase() !== (pt.email || "").trim().toLowerCase() && td.participants.filter((x) => x.excluded !== 1 && (x.email || "").trim().toLowerCase() === (o.email || "").trim().toLowerCase()).length === 1);
                  if (candidates.length === 0) return null;
                  const dest = candidates.find((o) => String(o.id) === transferToId) ?? null;
                  return (
                    <span className="block mt-0.5">
                      {transferFromId === pt.id ? (
                        <span className="block border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]">
                          <span className="block text-xs font-bold">Pasar mi número{pt.drawOrder ? ` ${pt.drawOrder}` : ""} a otra persona</span>
                          <span className="flex gap-1 mt-2 items-center flex-wrap">
                            <select aria-label={`Persona que recibirá mi número en ${td.name}`} className={inputCls + " w-auto !py-1 !px-2 text-xs"} value={transferToId} onChange={(e) => setTransferToId(e.target.value)}>
                              <option value="">Pasar mi número a…</option>
                              {candidates.map((o) => (<option key={o.id} value={o.id}>{o.name}</option>))}
                            </select>
                          </span>
                          {dest && <span className="block text-xs mt-1">Su número{pt.drawOrder ? ` ${pt.drawOrder}` : ""} pasará a ser el segundo número de {dest.name}: pagará {money(Math.round(td.amountPerQuincena * 2 * 100) / 100)} en los periodos ajenos y {money(td.amountPerQuincena)} en cada uno de sus turnos, y recibirá el fondo dos veces. Los pagos y comprobantes ya registrados de este número se conservan. Usted seguirá administrando la tanda y verificando pagos como organizador.</span>}
                          <span className="flex gap-2 mt-2 flex-wrap">
                            <button aria-label={`Confirmar pasar mi número a ${dest?.name ?? "otra persona"} en ${td.name}`} className={btnPrimary} disabled={!dest || !transferNumber || transferNumber.isPending} onClick={() => { if (dest && transferNumber) transferNumber.mutate({ tandaId: td.id, participantId: pt.id, toParticipantId: dest.id }, { onSuccess: () => { setTransferFromId(null); setTransferToId(""); } }); }}>Pasar mi número</button>
                            <button aria-label="Cancelar pasar mi número" className={btnGhost} onClick={() => { setTransferFromId(null); setTransferToId(""); }}>Cancelar</button>
                          </span>
                        </span>
                      ) : (
                        <button aria-label={`Pasar mi número en ${td.name}`} className="text-xs underline font-bold" onClick={() => { setTransferFromId(pt.id); setTransferToId(""); }}>Pasar mi número</button>
                      )}
                    </span>
                  );
                })()}
                {p.canManage && pt.excluded !== 1 && <span className="block mt-0.5">{confirmRemovePartId === pt.id ? <span className="flex gap-1 items-center flex-wrap"><span className="text-xs">¿Quitar a {pt.name} de la tanda? Sale de la tanda y su turno queda por asignar. Sus pagos quedan registrados.</span><button aria-label={`Confirmar quitar a ${pt.name} de ${td.name}`} className="text-xs underline font-bold" onClick={() => { removePart.mutate(pt.id); setConfirmRemovePartId(null); }}>Sí, quitar</button><button aria-label="Cancelar quitar participante" className="text-xs underline" onClick={() => setConfirmRemovePartId(null)}>Cancelar</button></span> : <button aria-label={`Quitar a ${pt.name} de ${td.name}`} className="text-xs underline text-[var(--red)]" onClick={() => setConfirmRemovePartId(pt.id)}>Quitar</button>}</span>}
              </span>
            );
          })}
        </div>
        {(setRole.error || setFixed.error || voteExclude.error || removePart.error || reassignTurn.error || addReplacement.error || addSecond.error || transferNumber?.error) && <p className="text-sm text-[var(--red)] mt-1">{String(setRole.error || setFixed.error || voteExclude.error || removePart.error || reassignTurn.error || addReplacement.error || addSecond.error || transferNumber?.error)}</p>}
        {setCard.error && <p className="text-sm text-[var(--red)] mt-1">{String(setCard.error)}</p>}
        {td.participants.length < td.participantCount && p.canManage && <div className="flex flex-wrap gap-2 mt-3">
          <input aria-label={`Nombre del nuevo participante en ${td.name}`} placeholder="Nombre del participante" className={inputCls + " flex-1 min-w-[160px]"} value={partName[td.id] || ""} onChange={e => setPartName({ ...partName, [td.id]: e.target.value })} />
          <input aria-label={`Tarjeta simulada últimos 4 dígitos en ${td.name}`} placeholder="Últ. 4 díg. (opcional)" maxLength={4} inputMode="numeric" className={inputCls + " w-44"} value={partCard[td.id] || ""} onChange={e => setPartCard({ ...partCard, [td.id]: e.target.value.replace(/[^0-9]/g, "") })} />
          <button aria-label={`Agregar participante a ${td.name}`} className={btnGhost} onClick={() => addPart.mutate({ tandaId: td.id, name: partName[td.id] || "", cardLast4: partCard[td.id] || undefined })} disabled={!partName[td.id]}>Agregar participante</button>
        </div>}
        {addPart.error && <p className="text-sm text-[var(--red)] mt-1">{String(addPart.error)}</p>}
        {orgView ? (
          <div className="border border-dashed border-[var(--gold)] rounded-2xl p-4 sm:p-5 mt-3">
            <p className="text-sm font-bold">Invitar por correo</p>
            <p className="text-xs text-[var(--dim)] mt-0.5">Enlace directo, un solo uso, 7 días.</p>
            {p.canManage && <div className="flex flex-wrap gap-2 mt-2">
              <input aria-label={`Correo para invitar a ${td.name}`} type="email" placeholder="correo@ejemplo.com" className={inputCls + " flex-1 min-w-[180px]"} value={tInvEmail[td.id] || ""} onChange={e => setTInvEmail({ ...tInvEmail, [td.id]: e.target.value })} />
              <input aria-label={`Nombre de la persona invitada a ${td.name}`} placeholder="Nombre (opcional)" className={inputCls + " w-44"} value={tInvName[td.id] || ""} onChange={e => setTInvName({ ...tInvName, [td.id]: e.target.value })} />
              <button aria-label={`Enviar invitación a la tanda ${td.name}`} className={btnGhost} onClick={() => createTandaInv.mutate({ tandaId: td.id })} disabled={!tInvEmail[td.id] || createTandaInv.isPending}>Invitar a la tanda</button>
            </div>}
            {createTandaInv.error && <p className="text-sm text-[var(--red)] mt-1">{String(createTandaInv.error)}</p>}
            {(() => { const tRes = tInvResult[td.id]; if (!tRes) return null; return (
              <div className="text-sm space-y-2 mt-2 border border-[var(--gold)] rounded-2xl p-4 sm:p-5 bg-[var(--surface2)]">
                <p className="font-bold">Enlace de invitación listo{tRes.emailSent ? " · también se envió el correo." : ""}</p>
                <p className="break-all bg-[var(--surface)] border border-[var(--border)] rounded-xl p-2 text-xs">{tRes.inviteUrl}</p>
                <div className="flex gap-2 flex-wrap">
                  <button type="button" className={btnPrimary + " flex-1"} onClick={() => copyLink(tandaInviteMessage(tRes.inviteUrl, td.name))}>{copiedLink === tandaInviteMessage(tRes.inviteUrl, td.name) ? "Invitación copiada" : "Copiar invitación"}</button>
                  <a className={btnGhost + " flex-1 flex items-center justify-center text-center"} href={`https://wa.me/?text=${encodeURIComponent(tandaInviteMessage(tRes.inviteUrl, td.name))}`} target="_blank" rel="noreferrer">Compartir por WhatsApp</a>
                </div>
                {!tRes.emailConfigured && <p className="text-xs text-[var(--dim)]">El correo no está configurado; comparta el enlace por WhatsApp.</p>}
              </div>
            ); })()}
            {td.invitations.filter((iv) => iv.status === "pending").map((iv) => {
              // Solo la invitada ve Aceptar/Rechazar: la sesión activa debe
              // ser la del correo invitado. Quien mandó la invitación (o
              // cualquier otra persona) ve solo el estado con Reenviar; el
              // enlace para copiar/compartir sale al crear o al reenviar (el
              // bloque «Enlace de invitación listo» de arriba). Sin correo de
              // sesión todavía, no se muestra la acción a nadie.
              const isInvitee = myEmail.trim().toLowerCase() !== "" && iv.email.trim().toLowerCase() === myEmail.trim().toLowerCase();
              return (
                <div key={iv.id} className="mt-2 space-y-2 py-3 border-b border-[var(--border)]">
                  {isInvitee ? (<>
                    <p className="text-sm"><b>Invitación pendiente</b> para {iv.email}{iv.invitedName ? ` (${iv.invitedName})` : ""}.</p>
                    <input aria-label={`Nombre con el que acepta la invitación de ${iv.email}`} placeholder="Nombre con el que participará" className={inputCls} value={tJoinName[iv.id] || iv.invitedName || ""} onChange={e => setTJoinName({ ...tJoinName, [iv.id]: e.target.value })} />
                    <div className="flex gap-2 flex-wrap">
                      <button aria-label={`Aceptar invitación de ${iv.email} a ${td.name}`} className={btnPrimary} onClick={() => respondTandaInv.mutate({ id: iv.id, accept: true })} disabled={respondTandaInv.isPending}>Aceptar y participar</button>
                      <button aria-label={`Rechazar invitación de ${iv.email} a ${td.name}`} className={btnGhost} onClick={() => respondTandaInv.mutate({ id: iv.id, accept: false })} disabled={respondTandaInv.isPending}>Rechazar</button>
                    </div>
                  </>) : (<>
                    <p className="text-sm">Invitación enviada a {iv.invitedName ? `${iv.invitedName} (${iv.email})` : iv.email} — pendiente de aceptar.</p>
                    {p.canManage && <div className="flex gap-2 flex-wrap">
                      <button aria-label={`Reenviar invitación de ${iv.email} a ${td.name}`} className="text-xs underline font-bold" onClick={() => resendInv.mutate({ kind: "tanda", invitationId: iv.id, tandaId: td.id })}>Reenviar invitación</button>
                      <button aria-label={`Eliminar invitación de ${iv.email} a ${td.name}`} className="text-xs underline text-[var(--red)]" onClick={() => setConfirmCancelTInvId(confirmCancelTInvId === iv.id ? null : iv.id)}>Eliminar invitación</button>
                    </div>}
                    {p.canManage && confirmCancelTInvId === iv.id && <div className="mt-2 border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]"><p className="text-xs">¿Está seguro de eliminar esta invitación?</p><p className="text-xs text-[var(--dim)] mt-1">El enlace dejará de funcionar. Esta acción no se puede deshacer.</p><div className="flex gap-2 mt-2"><button type="button" aria-label={`Confirmar la eliminación de la invitación de ${iv.email} a ${td.name}`} className={btnPrimary} disabled={cancelTandaInv.isPending} onClick={() => cancelTandaInv.mutate(iv.id)}>{cancelTandaInv.isPending ? "Eliminando…" : "Eliminar"}</button><button type="button" aria-label="Cancelar la eliminación de la invitación" className={btnGhost} onClick={() => setConfirmCancelTInvId(null)}>Cancelar</button></div></div>}
                  </>)}
                </div>
              );
            })}
            {cancelTandaInv.error && <p className="text-sm text-[var(--red)] mt-1">{String(cancelTandaInv.error)}</p>}
            {td.invitations.filter((iv) => iv.status !== "pending").length > 0 && <p className="text-xs text-[var(--dim)] mt-2">{td.invitations.filter((iv) => iv.status === "accepted").length} aceptada(s) · {td.invitations.filter((iv) => iv.status === "rejected").length} rechazada(s).</p>}
          </div>
        ) : (
          td.invitations.filter((iv) => iv.status === "pending" && myEmail.trim().toLowerCase() !== "" && iv.email.trim().toLowerCase() === myEmail.trim().toLowerCase()).map((iv) => (
            <div key={iv.id} className="mt-2 space-y-2 py-3 border-b border-[var(--border)]">
              <p className="text-sm"><b>Invitación pendiente</b> para {iv.email}{iv.invitedName ? ` (${iv.invitedName})` : ""}.</p>
              <input aria-label={`Nombre con el que acepta la invitación de ${iv.email}`} placeholder="Nombre con el que participará" className={inputCls} value={tJoinName[iv.id] || iv.invitedName || ""} onChange={e => setTJoinName({ ...tJoinName, [iv.id]: e.target.value })} />
              <div className="flex gap-2 flex-wrap">
                <button aria-label={`Aceptar invitación de ${iv.email} a ${td.name}`} className={btnPrimary} onClick={() => respondTandaInv.mutate({ id: iv.id, accept: true })} disabled={respondTandaInv.isPending}>Aceptar y participar</button>
                <button aria-label={`Rechazar invitación de ${iv.email} a ${td.name}`} className={btnGhost} onClick={() => respondTandaInv.mutate({ id: iv.id, accept: false })} disabled={respondTandaInv.isPending}>Rechazar</button>
              </div>
            </div>
          ))
        )}
        {respondTandaInv.error && <p className="text-sm text-[var(--red)] mt-1">{String(respondTandaInv.error)}</p>}
      </CollapsibleCard>
    </div>
  );
  // Calificación del organizador (las dos vistas): cerrada al final,
  // como hoy. El formulario solo sale al participante que no es el
  // organizador; la lista, a todos.
  const calificacionBlock = (
    <CollapsibleCard
      flat
      title={<h4 className="font-display font-bold text-sm">Calificación del organizador</h4>}
      above={<p className="text-xs text-[var(--dim)] mt-0.5">{td.organizerRating.count > 0 ? `${td.organizerRating.avg} de 5 · ${td.organizerRating.count} calificación(es)` : "Aún sin calificaciones."}</p>}
    >
      <p className="text-xs text-[var(--dim)]">Califique al organizador de 1 a 5.</p>
      {(p.isParticipant) && td.organizerProfileId !== td.myProfileId && <div className="flex flex-wrap gap-2 mt-2 items-end">
        <div><Label htmlFor={`rate-name-${td.id}`}>Tu nombre</Label><input id={`rate-name-${td.id}`} aria-label={`Tu nombre para calificar al organizador de ${td.name}`} placeholder="Ej. Participante" className={inputCls + " w-44"} value={rateName[td.id] || ""} onChange={e => setRateName({ ...rateName, [td.id]: e.target.value })} /></div>
        <div><Label htmlFor={`rate-stars-${td.id}`}>Calificación de confiabilidad</Label><select id={`rate-stars-${td.id}`} aria-label={`Estrellas para el organizador de ${td.name}`} className={inputCls + " w-auto"} value={rateStars[td.id] || "5"} onChange={e => setRateStars({ ...rateStars, [td.id]: e.target.value })}><option value="5">★★★★★ 5 · Muy confiable</option><option value="4">★★★★ 4 · Confiable</option><option value="3">★★★ 3 · Regular</option><option value="2">★★ 2 · Con incidencias</option><option value="1">★ 1 · No cumplió con lo acordado</option></select></div>
        <div className="flex-1 min-w-[160px]"><Label htmlFor={`rate-comment-${td.id}`}>Comentario (opcional)</Label><input id={`rate-comment-${td.id}`} aria-label={`Comentario sobre el organizador de ${td.name}`} placeholder="Ej. Entregó cada monto en la fecha acordada" className={inputCls} value={rateComment[td.id] || ""} onChange={e => setRateComment({ ...rateComment, [td.id]: e.target.value })} /></div>
        <button aria-label={`Enviar calificación al organizador de ${td.name}`} className={btnPrimary} onClick={() => rateOrg.mutate({ tandaId: td.id })} disabled={!rateName[td.id] || rateOrg.isPending}>Calificar</button>
      </div>}
      {rateOrg.error && <p className="text-sm text-[var(--red)] mt-1">{String(rateOrg.error)}</p>}
      {td.ratings.length > 0 && <div className="mt-2 space-y-1">{td.ratings.map((r) => <p key={r.id} className="text-sm"><Stars value={r.stars} size="text-sm" /> <b>{r.raterName}</b>{r.comment ? ` — “${r.comment}”` : ""}</p>)}</div>}
    </CollapsibleCard>
  );
  // Cabecera (las dos vistas): ya no es desplegable. Resumen,
  // importancia con «Cambiar», reglas y «Eliminar» quedan visibles
  // siempre, sin abrir nada. El sorteo, tras el sorteo, queda como
  // línea de estado («Turnos fijados»); antes, «Pendiente de sorteo».
  const headerBlock = (
    <div>
      <div className="flex justify-between flex-wrap gap-2">
        <h3 className="font-display font-bold text-lg">{td.name}</h3>
        <div className="flex gap-2 items-start">
          {p.canManage && <button aria-label={`Eliminar tanda ${td.name}`} className={btnGhost} onClick={() => delTanda.mutate(td.id)}>Eliminar</button>}
          {delTanda.error && <p className="text-sm text-[var(--red)]">{String(delTanda.error)}</p>}
        </div>
      </div>
      <p className="text-xs text-[var(--dim)]">{td.participantCount} participantes · {money(td.amountPerQuincena)} por {td.frequency === "semanal" ? "semana" : td.frequency === "mensual" ? "mes" : "quincena"} · recaudación cada {td.cadenceDays} días · inicio {fmtDate(td.startDate)} · en cada periodo se entrega el monto total de <b className="whitespace-nowrap">{money(td.potPerQuincena)}</b></p>
      {p.canManage && (
        <div className="mt-1.5">
          {startDraft == null ? (
            <button type="button" aria-label={`Cambiar la fecha de inicio de ${td.name}`} className="text-xs underline font-bold" onClick={() => { setStartDraft(td.startDate); setConfirmStart(false); }}>Cambiar fecha de inicio</button>
          ) : confirmStart ? (
            <span className="block border border-dashed border-[var(--gold)] rounded-xl p-3 bg-[var(--surface2)]">
              <span className="block text-xs font-bold">Cambiar la fecha de inicio a {fmtDate(startDraft)}</span>
              <span className="block text-xs mt-1">Se mueven el calendario, los vencimientos y el periodo actual para todos los participantes. Los pagos ya registrados no se tocan.</span>
              <span className="flex gap-2 mt-2 flex-wrap">
                <button aria-label={`Confirmar cambiar la fecha de inicio de ${td.name} a ${startDraft}`} className={btnPrimary} disabled={setStartDate.isPending} onClick={() => { setStartDate.mutate({ tandaId: td.id, startDate: startDraft }, { onSuccess: () => { setStartDraft(null); setConfirmStart(false); } }); }}>Cambiar fecha de inicio</button>
                <button aria-label="Cancelar cambiar la fecha de inicio" className={btnGhost} onClick={() => setConfirmStart(false)}>Cancelar</button>
              </span>
            </span>
          ) : (
            <span className="flex flex-wrap gap-2 items-center">
              <label htmlFor={`tanda-start-${td.id}`} className="text-xs font-bold">Fecha de inicio</label>
              <input id={`tanda-start-${td.id}`} aria-label={`Fecha de inicio de ${td.name}`} type="date" className={inputCls + " w-auto !py-1 !px-2 text-xs"} value={startDraft} onChange={(e) => setStartDraft(e.target.value)} />
              <button aria-label={`Revisar el cambio de fecha de inicio de ${td.name}`} className="text-xs underline font-bold" disabled={!startDraft || startDraft === td.startDate} onClick={() => setConfirmStart(true)}>Cambiar</button>
              <button aria-label="Cancelar la edición de la fecha de inicio" className="text-xs underline" onClick={() => setStartDraft(null)}>Cancelar</button>
            </span>
          )}
          {setStartDate.error && <p className="text-sm text-[var(--red)] mt-1">{String(setStartDate.error)}</p>}
        </div>
      )}
      <p className="text-sm mt-1.5">Organiza <b>{td.organizerName || "—"}</b>{td.treasurerName ? <> · Tesorero: <b>{td.treasurerName}</b></> : ""}{td.substituteName ? <> · Suplente: <b>{td.substituteName}</b></> : ""} {td.organizerRating.count > 0 ? <span><Stars value={td.organizerRating.avg} /> <b>{td.organizerRating.avg} de 5</b> · {td.organizerRating.count} calificación(es) otorgadas por los participantes{td.organizerRating.avg >= 4.5 && td.organizerRating.count >= 2 ? <> · <span className="bg-[var(--gold)] text-[#13262E] text-[11px] font-bold rounded-full px-2 py-0.5">RECOMENDADO POR LOS PARTICIPANTES</span></> : ""}</span> : <span className="text-[var(--dim)]">· Aún sin calificaciones.</span>}</p>
      <p className="text-sm mt-2">Importancia: {"★".repeat(td.importance ?? 3)}{"☆".repeat(5 - (td.importance ?? 3))} {td.importance ?? 3} de 5 {p.canChangeImportance && <button type="button" aria-label={`Cambiar la importancia de ${td.name}`} className="text-xs underline font-bold ml-1" onClick={() => openTandaImpEditor(td)}>Cambiar</button>}</p>
      {renderTandaImpEditor(td)}
      <p className="text-xs text-[var(--dim)] mt-1">Si alguien no paga: <b>{td.coverageRule === "fondo" ? "Fondo solidario" : td.coverageRule === "prorroga" ? "Prórroga" : "Reparto entre los demás"}</b>{td.fineAmount > 0 ? <> · Multa {money(td.fineAmount)} por retardo o falta</> : " · Sin multa"}{td.meetingDay ? <> · Reunión los <b>{td.meetingDay}</b></> : ""}{td.kind === "compartamos" ? <> · <b>Tanda Compartamos</b> (con multas)</> : " · Tanda ordinaria (sin multas)"}{td.turnsLocked === 1 ? <> · <b>Turnos fijados</b></> : " · Pendiente de sorteo"}</p>
    </div>
  );
  // Revisión del comprobante: panel transitorio, fuera de los bloques,
  // justo después de «Pagar». Solo existe mientras dura una revisión.
  const reviewBlock = tandaProofReview && tandaProofReview.tandaId === td.id ? (
    <CollapsibleCard
      flat
      defaultOpen
      title={<h4 className="font-display font-bold text-sm">Revisar comprobante · {tandaProofReview.participantName} · Periodo {tandaProofReview.quincenaIndex + 1}{reviewPeriodDate ? ` · ${fmtDate(reviewPeriodDate)}` : ""}</h4>}
    >
      <TandaProofReviewPanel td={td} review={tandaProofReview} setReview={setTandaProofReview} uploadProof={uploadProof} confirm={confirmTandaProof} accounts={tandaAccounts} />
    </CollapsibleCard>
  ) : null;
  return (
    <div className="space-y-6">
      {headerBlock}
      {orgView ? (
        <>
          {porVerificarBlock}
          {p.myParticipantId != null && (
            <div>
              <MiTurnoSection td={td} p={p} pickTandaProof={pickTandaProof} confirmDelivery={confirmDelivery} />
            </div>
          )}
          {pagarBlock("Pagar y verificar")}
          {reviewBlock}
          {participantesBlock}
          {td.turnsLocked !== 1 && sorteoBlock}
          {dineroBlock}
          {fechasBlock}
          {calificacionBlock}
        </>
      ) : (
        <>
          {p.myParticipantId != null && (
            <div>
              <MiTurnoSection td={td} p={p} pickTandaProof={pickTandaProof} confirmDelivery={confirmDelivery} statusOnly defaultOpen />
            </div>
          )}
          {pagarBlock("Pagar")}
          {reviewBlock}
          {fechasBlock}
          {participantesBlock}
          {calificacionBlock}
        </>
      )}
      {verifiedCard && (() => { const pay = td.payments.find((x) => x.participantId === verifiedCard.participantId && x.quincenaIndex === verifiedCard.quincenaIndex); if (!pay || pay.verified !== 1) return null; return <ComprobanteVerificado data={{ tandaName: td.name, participantName: verifiedCard.participantName, quincenaIndex: verifiedCard.quincenaIndex, amountPerQuincena: td.amountPerQuincena, paidDate: pay.paidDate ?? null, reference: pay.reference, verifiedByName: pay.verifiedByName ?? null, verifiedAt: pay.verifiedAt ?? null, proofUrl: pay.proofUrl ?? null, proofUrls: proofUrlsOf(pay), proofAmount: pay.proofAmount ?? null, proofAmounts: proofAmountsOf(pay) }} onClose={() => setVerifiedCard(null)} onViewPhoto={(url) => setReceiptView(url)} />; })()}
    </div>
  );
}
