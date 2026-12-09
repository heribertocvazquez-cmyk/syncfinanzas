// Preferencia del recordatorio mensual del respaldo (seguro 2,
// paso 7): el interruptor «Recordatorio de respaldo» vive en el
// dispositivo (localStorage), mismo patrón que el recordatorio de IVA
// (ivaReminderPref.ts). Sin servidor, sin SQL: el servidor es quien
// decide si crea el aviso, y el interruptor solo decide si el cliente
// llama a la revisión diaria.
// NACE ENCENDIDO: el recordatorio protege los datos y es el sentido
// del seguro — el aviso solo se crea si hace más de 30 días que no se
// guarda un respaldo. El usuario lo apaga si quiere: guardar «0» lo
// apaga; cualquier otro valor (o ninguno) lo deja encendido.
export const BACKUP_REMINDER_ON_KEY = "sf-backup-reminder-on";

export function readBackupReminderOn(): boolean {
  try { return localStorage.getItem(BACKUP_REMINDER_ON_KEY) !== "0"; }
  catch { return true; }
}

export function writeBackupReminderOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(BACKUP_REMINDER_ON_KEY);
    else localStorage.setItem(BACKUP_REMINDER_ON_KEY, "0");
  } catch { /* sin almacenamiento no se puede recordar */ }
}
