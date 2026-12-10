// SeguridadView: vista del módulo «Seguridad» — antes era JSX en
// línea en App.tsx (rama effTab==="seguridad"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { useState } from "react";
import { fetchSession, signOut } from "../../api";
import { supabase } from "../../supabase";
import { passwordChecks } from "../AuthGate";
import { CollapsibleCard } from "../CollapsibleCard";
import { PasskeySettings } from "../PasskeySettings";
import { pinLock } from "../../lib/pin";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function SeguridadView({ ctx }: { ctx: any }) {
  const {
  backupError,
  backupMsg,
  backupPassword,
  backupPassword2,
  changePin,
  clearRestore,
  confirmRestore,
  createPin,
  delAccountOpen,
  delAccountPassword,
  deleteMyAccount,
  exportBackup,
  exportingBackup,
  goToRestoredHousehold,
  isAdmin,
  lastBackupAt,
  passkeysQuery,
  pickRestoreFile,
  pinCurrent,
  pinMsg,
  pinNew1,
  pinNew2,
  pinSetState,
  qc,
  removePin,
  restoreError,
  restoreNeedsPassword,
  restorePassword,
  restorePreview,
  restoreResult,
  restoring,
  revokePasskeyId,
  revokePasskeyMut,
  setBackupPassword,
  setBackupPassword2,
  setDelAccountOpen,
  setDelAccountPassword,
  setPinCurrent,
  setPinLocked,
  setPinNew1,
  setPinNew2,
  setRestorePassword,
  setRevokePasskeyId,
  submitRestorePassword,
  } = ctx;
  // Último respaldo (seguro 2, paso 7): días desde la fecha que el
  // servidor trae en getOverview (household.lastBackupAt); null si
  // nunca se guardó uno. Solo se muestra al administrador.
  const lastBackupDays = (() => {
    if (!lastBackupAt) return null;
    const d = Math.floor((Date.now() - new Date(lastBackupAt).getTime()) / 86400000);
    return Number.isNaN(d) ? null : d;
  })();
  // Cambiar contraseña (2026-12-09): la app no tenía cambio de contraseña
  // para un usuario que ya entró — el único updateUser vivía en el modo
  // recovery de AuthGate. La tarjeta pide la contraseña actual, la
  // verifica y luego cambia la contraseña con el mismo llamado que usa
  // recovery. El estado y la lógica viven aquí, en la vista, y no en
  // App.tsx: así este cambio no se cruza con el trabajo paralelo de
  // borradores del gasto (App.tsx + persDraftPref.ts). No se revocan las
  // otras sesiones en esta versión.
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwNew2, setPwNew2] = useState("");
  const [pwError, setPwError] = useState("");
  const [pwMsg, setPwMsg] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  async function changePassword() {
    setPwError("");
    setPwMsg("");
    if (!pwCurrent || !pwNew || !pwNew2) {
      setPwError("Escriba su contraseña actual y la nueva.");
      return;
    }
    if (pwNew !== pwNew2) {
      setPwError("La contraseña nueva no coincide con la repetición.");
      return;
    }
    const check = passwordChecks(pwNew);
    if (!check.ok) {
      setPwError(check.message);
      return;
    }
    setPwBusy(true);
    try {
      // El correo para verificar la contraseña actual sale de la sesión
      // del servidor (fetchSession), como App hace para myEmail.
      const sessionUser = await fetchSession().catch(() => null);
      const email = (sessionUser?.email || "").trim().toLowerCase();
      if (!email) throw new Error("No se pudo verificar su sesión. Inicie sesión de nuevo.");
      // signInWithPassword verifica la contraseña actual Y deja la sesión
      // en memoria en este cliente, que es la que updateUser necesita: el
      // cliente no persiste la sesión (la sesión de la app vive en la
      // cookie del servidor), así que sin este paso updateUser no tendría
      // con qué llamar a Supabase.
      // OJO: esta verificación va directa a Supabase Auth y no consulta la
      // tabla auth_lockouts de la app (el borrado de cuenta y el registro
      // de passkey sí la consultan, porque verifican en el servidor con
      // checkCurrentPassword). Supabase Auth sí limita los intentos por su
      // lado. Si se quiere el mismo bloqueo de 5 intentos de la app, la
      // verificación tendría que pasar por una acción del servidor.
      const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: pwCurrent });
      if (signInError) {
        setPwError("La contraseña actual no es correcta.");
        return;
      }
      const { error: updateError } = await supabase.auth.updateUser({ password: pwNew });
      if (updateError) throw new Error("No se pudo cambiar su contraseña. Inténtelo de nuevo.");
      setPwCurrent("");
      setPwNew("");
      setPwNew2("");
      setPwMsg("Su contraseña se cambió.");
    } catch (e) {
      setPwError(e instanceof Error ? e.message : "No se pudo cambiar su contraseña. Inténtelo de nuevo.");
    } finally {
      setPwBusy(false);
    }
  }
  return (
          <section className="max-w-2xl space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Seguridad</h2>
              <p className="text-[13px] text-[var(--dim)]">Su información y el bloqueo con PIN en este dispositivo.</p>
            </div>
            <div className="divide-y divide-[var(--border)]">
            <CollapsibleCard flat
              toggleLabel="la seguridad de su información"
              title={<h3 className="font-display font-bold text-lg">Seguridad de su información</h3>}
              above={<p className="text-sm text-[var(--dim)] mt-1">8 puntos</p>}
              below={<button type="button" aria-label="Cerrar sesión en este dispositivo" className="rounded-full border px-3 py-2 text-sm font-bold mt-3" onClick={()=>{ void signOut().then(()=>window.location.reload()); }}>Cerrar sesión en este dispositivo</button>}
            >
              <ul className="list-disc ml-5 text-sm space-y-1.5 mt-2 text-[var(--dim)]">
                <li>Contraseña de 12 caracteres; bloqueo 15 min tras 5 intentos.</li>
                <li>Cada registro se valida en el servidor.</li>
                <li>Lo privado no se comparte con otros miembros; solo lo ven su autor y el administrador.</li>
                <li>Límite de peticiones por minuto.</li>
                <li>Sin claves en el código.</li>
                <li>Bloqueo con PIN en este dispositivo (opcional).</li>
                <li>Acceso con Face ID o huella en este dispositivo (opcional).</li>
                <li>Cierre de sesión en este dispositivo.</li>
              </ul>
            </CollapsibleCard>
            <CollapsibleCard flat
              toggleLabel="la contraseña de su cuenta"
              title={<h3 className="font-display font-bold text-lg">Cambiar contraseña</h3>}
              above={<p className="text-sm text-[var(--dim)] mt-1">La contraseña con la que entra a la app</p>}
            >
              <p className="text-sm text-[var(--dim)] mt-1">Para cambiarla, escriba su contraseña actual y luego la nueva. La nueva debe tener mínimo 12 caracteres, con mayúscula, minúscula, número y símbolo.</p>
              <div className="mt-3 space-y-2">
                <div><Label htmlFor="change-password-current">Contraseña actual</Label><input id="change-password-current" aria-label="Contraseña actual" type="password" autoComplete="current-password" className={inputCls} value={pwCurrent} onChange={e=>setPwCurrent(e.target.value)} /></div>
                <div><Label htmlFor="change-password-new">Contraseña nueva</Label><input id="change-password-new" aria-label="Contraseña nueva" type="password" autoComplete="new-password" className={inputCls} value={pwNew} onChange={e=>setPwNew(e.target.value)} /></div>
                <div><Label htmlFor="change-password-new2">Repita la contraseña nueva</Label><input id="change-password-new2" aria-label="Repita la contraseña nueva" type="password" autoComplete="new-password" className={inputCls} value={pwNew2} onChange={e=>setPwNew2(e.target.value)} /></div>
              </div>
              {pwError && <p className="text-sm text-[var(--red)] mt-2" role="alert">{pwError}</p>}
              {pwMsg && <p className="text-sm text-[var(--green)] mt-2">{pwMsg}</p>}
              <button type="button" aria-label="Cambiar contraseña" className={btnPrimary + " mt-3"} disabled={pwBusy || !pwCurrent || !pwNew || !pwNew2} onClick={()=>void changePassword()}>{pwBusy ? "Cambiando…" : "Cambiar contraseña"}</button>
            </CollapsibleCard>
            <CollapsibleCard flat
              toggleLabel="el bloqueo con PIN"
              title={<h3 className="font-display font-bold text-lg">Bloqueo con PIN en este dispositivo</h3>}
              above={<p className="text-sm text-[var(--dim)] mt-1">{pinSetState ? "PIN activo" : "Sin PIN"}</p>}
            >
              <p className="text-sm text-[var(--dim)] mt-1">Pide un PIN de 4 dígitos al reabrir la app en este dispositivo. Es un bloqueo local: no cifra sus datos y no impide entrar desde otro dispositivo con su cuenta.</p>
              {pinSetState ? (
                <div className="mt-3 space-y-2">
                  <p className="text-sm"><b>PIN activo</b> en este dispositivo.</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div><Label htmlFor="pin-current">PIN actual</Label><input id="pin-current" aria-label="PIN actual" type="password" inputMode="numeric" maxLength={4} autoComplete="off" className={inputCls} value={pinCurrent} onChange={e=>setPinCurrent(e.target.value.replace(/\D/g,""))} /></div>
                    <div><Label htmlFor="pin-new">PIN nuevo</Label><input id="pin-new" aria-label="PIN nuevo de 4 dígitos" type="password" inputMode="numeric" maxLength={4} autoComplete="off" className={inputCls} value={pinNew1} onChange={e=>setPinNew1(e.target.value.replace(/\D/g,""))} /></div>
                    <div><Label htmlFor="pin-new2">Repita el PIN nuevo</Label><input id="pin-new2" aria-label="Repita el PIN nuevo" type="password" inputMode="numeric" maxLength={4} autoComplete="off" className={inputCls} value={pinNew2} onChange={e=>setPinNew2(e.target.value.replace(/\D/g,""))} /></div>
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    <button type="button" className={btnPrimary} onClick={()=>void changePin()}>Cambiar PIN</button>
                    <button type="button" className={btnGhost} onClick={()=>void removePin()}>Quitar PIN</button>
                    <button type="button" className={btnGhost} onClick={()=>{ pinLock(); setPinLocked(true); }}>Bloquear ahora</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div><Label htmlFor="pin-new1">PIN de 4 dígitos</Label><input id="pin-new1" aria-label="PIN nuevo de 4 dígitos" type="password" inputMode="numeric" maxLength={4} autoComplete="off" className={inputCls} value={pinNew1} onChange={e=>setPinNew1(e.target.value.replace(/\D/g,""))} /></div>
                    <div><Label htmlFor="pin-new2b">Repita el PIN</Label><input id="pin-new2b" aria-label="Repita el PIN nuevo" type="password" inputMode="numeric" maxLength={4} autoComplete="off" className={inputCls} value={pinNew2} onChange={e=>setPinNew2(e.target.value.replace(/\D/g,""))} /></div>
                  </div>
                  <button type="button" className={btnPrimary} onClick={()=>void createPin()}>Activar PIN</button>
                </div>
              )}
              {pinMsg && <p className="text-sm text-[var(--green)] mt-2">{pinMsg}</p>}
            </CollapsibleCard>
            <CollapsibleCard flat
              toggleLabel="el acceso con Face ID / huella"
              title={<h3 className="font-display font-bold text-lg">Acceso con Face ID / huella</h3>}
              above={<p className="text-sm text-[var(--dim)] mt-1">{passkeysQuery.data ? `${passkeysQuery.data.passkeys.length} ${passkeysQuery.data.passkeys.length===1?"llave":"llaves"}` : "Sin llaves"}</p>}
            >
              <PasskeySettings
                passkeys={passkeysQuery.data?.passkeys ?? []}
                loading={passkeysQuery.isPending}
                loadError={passkeysQuery.isError}
                tableMissing={passkeysQuery.data?.tableMissing ?? false}
                revokingId={revokePasskeyId}
                onRevoke={(id)=>{ setRevokePasskeyId(id); revokePasskeyMut.mutate(id); }}
                onAdded={()=>qc.invalidateQueries({queryKey:["passkeys"]})}
              />
            </CollapsibleCard>
            <CollapsibleCard flat
              toggleLabel="el respaldo de su hogar"
              title={<h3 className="font-display font-bold text-lg">Respaldo de su hogar</h3>}
              above={<p className="text-sm text-[var(--dim)] mt-1">Copia de todo el hogar en un archivo</p>}
            >
              <p className="text-sm text-[var(--dim)] mt-1">Guarda en este dispositivo un archivo con todo su hogar: cuentas, movimientos, fondos, metas y sus planes, presupuestos, categorías, perfiles, tandas, acuerdos, patrimonio, gastos recurrentes y los ajustes del hogar. Si los datos se borran o se dañan, ese archivo sirve para restablecerlos. Guárdelo fuera de este dispositivo (por ejemplo, en su computadora) para que no se pierda con el teléfono.</p>
              <p className="text-sm text-[var(--dim)] mt-2">El archivo no incluye las fotos de los comprobantes (solo su referencia), ni las facturas, ni lo que vive solo en este dispositivo (tema, PIN y Face ID o huella).</p>
              {isAdmin ? (
                <div className="mt-3">
                  {lastBackupAt == null ? (
                    <p className="text-sm text-[var(--dim)]">Aún no ha guardado un respaldo.</p>
                  ) : lastBackupDays != null && lastBackupDays > 30 ? (
                    <p className="text-sm text-[var(--dim)]">Hace más de 30 días que no guarda un respaldo.</p>
                  ) : lastBackupDays != null ? (
                    <p className="text-sm text-[var(--dim)]">Último respaldo: hace {lastBackupDays} {lastBackupDays === 1 ? "día" : "días"}.</p>
                  ) : null}
                  <div className="mt-3 space-y-2">
                    <p className="text-sm font-bold">Proteger con contraseña (opcional)</p>
                    <p className="text-sm text-[var(--dim)]">El archivo lleva los identificadores y los correos de los miembros del hogar: si cae en otras manos, la contraseña lo protege.</p>
                    <div className="grid grid-cols-2 gap-2">
                      <div><Label htmlFor="backup-password">Contraseña</Label><input id="backup-password" aria-label="Contraseña del respaldo" type="password" autoComplete="new-password" className={inputCls} value={backupPassword} onChange={e=>setBackupPassword(e.target.value)} /></div>
                      <div><Label htmlFor="backup-password2">Repita la contraseña</Label><input id="backup-password2" aria-label="Repita la contraseña del respaldo" type="password" autoComplete="new-password" className={inputCls} value={backupPassword2} onChange={e=>setBackupPassword2(e.target.value)} /></div>
                    </div>
                    <p className="text-sm text-[var(--dim)]">Si olvida la contraseña, el respaldo no se puede recuperar.</p>
                  </div>
                  <button type="button" aria-label="Guardar respaldo" className={btnPrimary} disabled={exportingBackup} onClick={()=>void exportBackup()}>{exportingBackup?"Guardando…":"Guardar respaldo"}</button>
                  {backupMsg && <p className="text-sm text-[var(--green)] mt-2">{backupMsg}</p>}
                  {backupError && <p className="text-sm text-[var(--red)] mt-2">{backupError}</p>}
                </div>
              ) : (
                <p className="text-sm text-[var(--dim)] mt-3">Solo el administrador del hogar puede guardar el respaldo.</p>
              )}
            </CollapsibleCard>
            <CollapsibleCard flat
              toggleLabel="el restablecimiento desde respaldo"
              title={<h3 className="font-display font-bold text-lg">Restablecer desde respaldo</h3>}
              above={<p className="text-sm text-[var(--dim)] mt-1">Crea un hogar nuevo con los datos de un archivo</p>}
            >
              <p className="text-sm text-[var(--dim)] mt-1">Si los datos de su hogar se borraron o se dañaron, elija el archivo de respaldo que guardó antes. Se crea un hogar NUEVO con esos datos; su hogar actual no se toca. El hogar nuevo nace sin premium y solo usted queda como administrador: los demás integrantes se vuelven a invitar.</p>
              <p className="text-sm text-[var(--dim)] mt-2">El archivo no trae las fotos de los comprobantes: los movimientos que tenían foto quedan sin comprobante y se le avisa cuáles.</p>
              {restoreResult ? (
                <div className="mt-3 space-y-2">
                  <p className="text-sm text-[var(--green)]">Hogar restablecido: «{restoreResult.householdName}».</p>
                  <p className="text-sm text-[var(--dim)]">{Object.entries({ "Cuentas": restoreResult.counts.accounts, "Movimientos": restoreResult.counts.movements, "Fondos": restoreResult.counts.funds, "Movimientos de fondo": restoreResult.counts.fundMovements, "Metas": restoreResult.counts.goals, "Planes de meta": restoreResult.counts.goalPlans, "Presupuestos": restoreResult.counts.budgets, "Categorías": restoreResult.counts.categories, "Perfiles": restoreResult.counts.profiles, "Tandas": restoreResult.counts.tandas, "Acuerdos": restoreResult.counts.agreements, "Patrimonio": restoreResult.counts.patrimony, "Gastos recurrentes": restoreResult.counts.recurrents, "Facturas": restoreResult.counts.invoices, "Validaciones SAT": restoreResult.counts.satValidations, "Proveedores DIOT": restoreResult.counts.diotProviders, "Arqueos": restoreResult.counts.cashCounts, "Reglas": restoreResult.counts.categoryRules, "Propuestas de ajuste": restoreResult.counts.spendingAdjustments }).filter(([, n]) => n > 0).map(([label, n]) => `${n} ${label.toLowerCase()}`).join(" · ") || "Sin datos que restablecer."}</p>
                  {restoreResult.migratedFromVersion != null && <p className="text-sm text-[var(--dim)]">Este respaldo era de la versión {restoreResult.migratedFromVersion} y se actualizó a la versión 2.</p>}
                  {restoreResult.missingSections.length > 0 && <p className="text-sm text-[var(--dim)]">Faltan por asignar: {restoreResult.missingSections.join(", ")}.</p>}
                  {restoreResult.warnings.map((w: string, i: number) => <p key={i} className="text-sm text-[var(--dim)]">{w}</p>)}
                  {restoreResult.lostReceipts.length > 0 && (
                    <div>
                      <p className="text-sm font-bold mt-2">Comprobantes sin foto ({restoreResult.lostReceipts.length}):</p>
                      <ul className="list-disc ml-5 text-sm text-[var(--dim)] space-y-1 mt-1">
                        {restoreResult.lostReceipts.map((r: { kind: string; concept: string; amount: number; date: string | null }, i: number) => <li key={i}>{r.concept} — ${r.amount.toFixed(2)}{r.date ? ` · ${r.date}` : ""}</li>)}
                      </ul>
                    </div>
                  )}
                  {restoreResult.reinviteNames.length > 0 && <p className="text-sm text-[var(--dim)]">Vuelva a invitar a: {restoreResult.reinviteNames.join(", ")}.</p>}
                  <div className="flex gap-2 flex-wrap">
                    <button type="button" aria-label="Ir al hogar restablecido" className={btnPrimary} onClick={()=>goToRestoredHousehold()}>Ir al hogar restablecido</button>
                    <button type="button" aria-label="Cerrar el resultado del restablecimiento" className={btnGhost} onClick={()=>clearRestore()}>Cerrar</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  <div>
                    <Label htmlFor="restore-file">Archivo de respaldo</Label>
                    <input id="restore-file" aria-label="Elegir archivo de respaldo" type="file" accept=".json,application/json" className={inputCls} onChange={e=>{ void pickRestoreFile(e.target.files?.[0]); e.target.value = ""; }} />
                  </div>
                  {restoreNeedsPassword && (
                    <div className="bg-[var(--surface)] border rounded-2xl p-4 space-y-2" role="region" aria-label="Contraseña del respaldo protegido">
                      <p className="text-sm">Este respaldo está protegido con contraseña. Escríbala para ver su contenido.</p>
                      <div>
                        <Label htmlFor="restore-password">Contraseña del respaldo</Label>
                        <input id="restore-password" aria-label="Contraseña del respaldo protegido" type="password" autoComplete="off" className={inputCls} value={restorePassword} onChange={e=>setRestorePassword(e.target.value)} />
                      </div>
                      <div className="flex gap-2 flex-wrap">
                        <button type="button" aria-label="Abrir el respaldo protegido" className={btnPrimary} onClick={()=>void submitRestorePassword()}>Abrir respaldo</button>
                        <button type="button" aria-label="Cancelar el restablecimiento" className={btnGhost} onClick={()=>clearRestore()}>Cancelar</button>
                      </div>
                    </div>
                  )}
                  {restorePreview && (
                    <div className="bg-[var(--surface)] border rounded-2xl p-4 space-y-2" role="region" aria-label="Vista previa del respaldo">
                      <p className="text-sm"><b>Hogar:</b> «{restorePreview.householdName}» ({restorePreview.mode === "familiar" ? "Familiar" : "Personal"})</p>
                      {restorePreview.protected && <p className="text-sm text-[var(--dim)]">Respaldo protegido con contraseña.</p>}
                      {restorePreview.exportedAt && <p className="text-sm text-[var(--dim)]">Exportado el {restorePreview.exportedAt.slice(0, 10)} · versión {restorePreview.version}</p>}
                      <p className="text-sm text-[var(--dim)]">{restorePreview.counts.map((c: { label: string; n: number }) => `${c.n} ${c.label.toLowerCase()}`).join(" · ") || "Sin datos que restablecer."}</p>
                      {restorePreview.profileNames.length > 0 && <p className="text-sm text-[var(--dim)]">Perfiles: {restorePreview.profileNames.join(", ")}. Solo usted queda como administrador; los demás se vuelven a invitar.</p>}
                      {restorePreview.missingSections.length > 0 && <p className="text-sm text-[var(--dim)]">Este respaldo es de la versión 1: se restablecen los datos disponibles y faltan por asignar: {restorePreview.missingSections.join(", ")}.</p>}
                      {restorePreview.receiptCount > 0 && <p className="text-sm text-[var(--dim)]">{restorePreview.receiptCount} comprobantes no vienen en el archivo: esos movimientos quedan sin foto.</p>}
                      <div className="flex gap-2 flex-wrap">
                        <button type="button" aria-label="Restablecer en un hogar nuevo" className={btnPrimary} disabled={restoring} onClick={()=>void confirmRestore()}>{restoring ? "Restableciendo…" : "Restablecer en un hogar nuevo"}</button>
                        <button type="button" aria-label="Cancelar el restablecimiento" className={btnGhost} disabled={restoring} onClick={()=>clearRestore()}>Cancelar</button>
                      </div>
                    </div>
                  )}
                  {restoreError && <p className="text-sm text-[var(--red)]" role="alert">{restoreError}</p>}
                </div>
              )}
            </CollapsibleCard>
            <CollapsibleCard flat
              toggleLabel="el borrado de su cuenta"
              title={<h3 className="font-display font-bold text-lg text-[var(--red)]">Eliminar mi cuenta</h3>}
              above={<p className="text-sm text-[var(--dim)] mt-1">Borra su cuenta y sus datos de forma permanente</p>}
            >
              <p className="text-sm text-[var(--dim)] mt-1">Se borra su cuenta de acceso y todos sus datos personales: si es la única persona de su hogar, se borra el hogar completo; si hay más personas, usted sale del hogar y se borran sus datos privados (lo compartido se queda). También se borran sus aceptaciones legales y sus llaves de Face ID o huella. No se puede recuperar.</p>
              <p className="text-sm text-[var(--dim)] mt-2">Esto no es lo mismo que «Reiniciar la aplicación»: al reiniciar se borran los datos del hogar pero su cuenta sigue existiendo; al eliminar su cuenta, usted ya no podrá entrar con ese correo.</p>
              {!delAccountOpen ? (
                <button type="button" aria-label="Eliminar mi cuenta" className="rounded-full border border-[var(--red)] text-[var(--red)] px-3 py-2 text-sm font-bold mt-3" onClick={()=>{ setDelAccountOpen(true); setDelAccountPassword(""); }}>Eliminar mi cuenta</button>
              ) : (
                <div className="mt-3 bg-[var(--surface)] border border-[var(--red)] rounded-2xl p-4 sm:p-5 space-y-3" role="dialog" aria-label="Confirmación para eliminar su cuenta">
                  <p className="text-sm">Se borrará su cuenta de acceso y todos sus datos personales, de forma permanente y sin vuelta atrás. Para confirmar, escriba su contraseña actual.</p>
                  <div>
                    <Label htmlFor="delete-account-password">Contraseña actual</Label>
                    <input id="delete-account-password" aria-label="Contraseña actual para eliminar su cuenta" type="password" autoComplete="current-password" className={inputCls} value={delAccountPassword} onChange={e=>setDelAccountPassword(e.target.value)} />
                  </div>
                  {deleteMyAccount.error && <p className="text-sm text-[var(--red)]" role="alert">{String(deleteMyAccount.error)}</p>}
                  <div className="flex gap-2 flex-wrap">
                    <button type="button" aria-label="Confirmar: sí, eliminar mi cuenta" className="rounded-full border border-[var(--red)] text-[var(--red)] px-5 py-2.5 text-sm font-bold disabled:opacity-50" disabled={!delAccountPassword || deleteMyAccount.isPending} onClick={()=>deleteMyAccount.mutate(delAccountPassword)}>{deleteMyAccount.isPending?"Eliminando…":"Sí, eliminar mi cuenta"}</button>
                    <button type="button" aria-label="Cancelar la eliminación de su cuenta" className={btnGhost} onClick={()=>{ setDelAccountOpen(false); setDelAccountPassword(""); }}>Cancelar</button>
                  </div>
                </div>
              )}
            </CollapsibleCard>
            </div>
          </section>
        );
}
