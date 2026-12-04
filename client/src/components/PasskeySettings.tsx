// Gestión de llaves de acceso (passkeys) en Configuración → Seguridad.
// Recibe los datos y las acciones por props: App.tsx es quien consulta y
// revoca (useQuery/useMutation); aquí solo va la interfaz y el registro,
// que pide la contraseña actual una sola vez.
import { useState, type FormEvent } from "react";
import { passkeyErrorMessage, registerPasskey } from "../lib/passkeys";

export interface PasskeyItem {
  id: number;
  deviceName: string;
  createdAt: string;
}

function fmtFecha(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
  } catch {
    return iso.slice(0, 10);
  }
}

export function PasskeySettings(props: {
  passkeys: PasskeyItem[];
  loading: boolean;
  loadError: boolean;
  tableMissing: boolean;
  revokingId: number | null;
  onRevoke: (id: number) => void;
  onAdded: () => void;
}) {
  const [deviceName, setDeviceName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    const name = deviceName.trim();
    if (name.length < 1) {
      setError("Escriba un nombre para este dispositivo.");
      return;
    }
    if (password.length < 1) {
      setError("Escriba su contraseña actual para autorizar la llave.");
      return;
    }
    setBusy(true);
    try {
      await registerPasskey(name, password);
      setDeviceName("");
      setPassword("");
      setInfo("Llave registrada en este dispositivo.");
      props.onAdded();
    } catch (err) {
      setError(passkeyErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1 space-y-3">
      <p className="text-sm text-[var(--dim)]">
        Entre con Face ID o con su huella, sin escribir la contraseña. La llave vive en este dispositivo y la
        contraseña sigue funcionando como respaldo.
      </p>
      {props.tableMissing ? (
        <p className="text-sm text-[var(--dim)]">
          Falta correr supabase/add-passkey-credentials.sql en casa. La app sigue funcionando igual.
        </p>
      ) : props.loading ? (
        <p className="text-sm text-[var(--dim)]">Cargando llaves…</p>
      ) : props.loadError ? (
        <p className="text-sm text-[var(--red)]">No se pudieron cargar sus llaves. Inténtelo de nuevo.</p>
      ) : props.passkeys.length === 0 ? (
        <p className="text-sm text-[var(--dim)]">Sin llaves registradas todavía.</p>
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {props.passkeys.map((p) => (
            <li key={p.id} className="py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold truncate">{p.deviceName}</p>
                <p className="text-xs text-[var(--dim)]">Registrada el {fmtFecha(p.createdAt)}</p>
              </div>
              <button
                type="button"
                aria-label={`Quitar la llave ${p.deviceName}`}
                disabled={props.revokingId === p.id}
                onClick={() => props.onRevoke(p.id)}
                className="shrink-0 rounded-full border px-3 py-2 text-sm font-bold disabled:opacity-50"
              >
                Quitar
              </button>
            </li>
          ))}
        </ul>
      )}
      {!props.tableMissing && (
        <form onSubmit={submit} className="space-y-2 pt-1">
          <p className="text-sm font-semibold">Agregar este dispositivo</p>
          <label className="block text-sm font-semibold">
            Nombre del dispositivo
            <input
              aria-label="Nombre del dispositivo"
              type="text"
              autoComplete="off"
              maxLength={60}
              className="mt-1 w-full rounded-xl border px-3 py-2.5 font-normal"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="Ej.: iPhone de Heriberto"
            />
          </label>
          <label className="block text-sm font-semibold">
            Contraseña actual
            <input
              aria-label="Contraseña actual"
              type="password"
              autoComplete="current-password"
              className="mt-1 w-full rounded-xl border px-3 py-2.5 font-normal"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Se pide una sola vez para autorizar la llave"
            />
          </label>
          {error && <p className="text-sm text-[var(--red)]" role="alert">{error}</p>}
          {info && <p className="text-sm text-[var(--green)]" role="status">{info}</p>}
          <button
            type="submit"
            disabled={busy}
            className="rounded-full bg-[var(--accent)] text-[var(--accent-text)] font-bold px-5 py-2.5 disabled:opacity-50"
          >
            {busy ? "Espere…" : "Agregar este dispositivo"}
          </button>
        </form>
      )}
    </div>
  );
}
