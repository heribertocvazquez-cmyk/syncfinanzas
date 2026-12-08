// SeguridadView: vista del módulo «Seguridad» — antes era JSX en
// línea en App.tsx (rama effTab==="seguridad"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { signOut } from "../../api";
import { CollapsibleCard } from "../CollapsibleCard";
import { PasskeySettings } from "../PasskeySettings";
import { pinLock } from "../../lib/pin";
import { Label, btnGhost, btnPrimary, inputCls } from "../../lib/uiShared";
export default function SeguridadView({ ctx }: { ctx: any }) {
  const {
  changePin,
  createPin,
  delAccountOpen,
  delAccountPassword,
  deleteMyAccount,
  passkeysQuery,
  pinCurrent,
  pinMsg,
  pinNew1,
  pinNew2,
  pinSetState,
  qc,
  removePin,
  revokePasskeyId,
  revokePasskeyMut,
  setDelAccountOpen,
  setDelAccountPassword,
  setPinCurrent,
  setPinLocked,
  setPinNew1,
  setPinNew2,
  setRevokePasskeyId,
  } = ctx;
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
