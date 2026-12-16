// Paso 3 de los dos seguros (2026-12-08): el switch para apagar módulos.
// El dueño apaga un módulo en Desarrollador y eso vale para todos los
// hogares. La lista global vive en el servidor (app_settings, clave
// disabled_modules) y llega en getOverview como `disabledModules`.
//
// Módulos que NO se pueden apagar: Inicio (es la pantalla principal),
// Seguridad (guarda el borrado de cuenta, las passkeys y el respaldo) y
// Desarrollador (ahí vive el propio switch).
//
// Cada módulo trae su aviso en cascada: qué otros flujos se apagan con
// él, leído del código (no inventado). La regla general: apagar un módulo
// esconde su fila del cajón, sus atajos fijados y los botones que apuntan
// a él, y el servidor rechaza sus acciones con 400. Los datos no se
// borran: al volver a encenderlo todo sigue como estaba.
export type ModuleId =
  | "personal"
  | "movimientos"
  | "cuentas"
  | "categorias"
  | "presupuestos"
  | "fondos"
  | "aportaciones"
  | "metas"
  | "acuerdos"
  | "patrimonio"
  | "perfiles"
  | "hogar"
  | "tandas"
  | "recurrentes"
  | "analisis"
  | "guia"
  | "legales";

export type SwitchableModule = {
  id: ModuleId;
  label: string;
  /** Qué hace el módulo, en una línea. */
  what: string;
  /** Qué más se apaga o cambia con él (cascada real, leída del código). */
  cascade: string;
};

export const SWITCHABLE_MODULES: SwitchableModule[] = [
  { id: "personal", label: "Personal", what: "Su sueldo y sus gastos del día.", cascade: "El gasto del día también se apaga: es un movimiento. El sueldo queda guardado." },
  { id: "movimientos", label: "Movimientos", what: "Registro de gastos e ingresos, con filtros y comprobantes.", cascade: "Se apagan el gasto del día en Personal, el botón Nuevo y el pago de presupuestos desde Inicio. El pago de una tanda sigue creando su movimiento vinculado, porque es parte del flujo de la tanda." },
  { id: "cuentas", label: "Cuentas", what: "Cuentas con saldo automático y arqueo.", cascade: "Se apaga crear, editar y borrar cuentas y el arqueo. Sin cuentas no se puede registrar ningún gasto ni aportar a una meta: esos botones quedan sin efecto hasta volver a encender Cuentas. Los avisos de corte de tarjeta dejan de crearse." },
  { id: "categorias", label: "Categorías", what: "Categorías y subcategorías de gastos e ingresos.", cascade: "Se apaga crear y editar categorías. Los gastos guardan su categoría y el formulario sigue ofreciendo las que ya existen." },
  { id: "presupuestos", label: "Presupuestos", what: "Límites mensuales por categoría.", cascade: "Se apaga crear y editar presupuestos y el pago desde Inicio. El formulario de gasto ya no pregunta a qué presupuesto va." },
  { id: "fondos", label: "Fondos", what: "Apartados en sus cuentas.", cascade: "Se apaga ver y gestionar fondos. Los aportes a metas siguen entrando al fondo de su plan, porque el fondo es donde vive el ahorro de la meta." },
  { id: "aportaciones", label: "Aportaciones", what: "Reparto del gasto compartido.", cascade: "Solo se esconde la vista del reparto. Nada más depende de ella." },
  { id: "metas", label: "Metas", what: "Ahorro con fecha y plan mensual.", cascade: "Se apagan las metas, el abono rápido de Inicio y «Te queda del mes». El fondo de cada meta sigue en Fondos con su dinero, y sus avisos de plan dejan de crearse." },
  { id: "acuerdos", label: "Acuerdos", what: "Votos de gastos mayores.", cascade: "Solo se esconde la vista de acuerdos. Nada más depende de ella." },
  { id: "patrimonio", label: "Patrimonio", what: "Activos, pasivos y neto.", cascade: "Se apaga el patrimonio. En Inicio solo se esconde su parte de la tarjeta «Metas y patrimonio»." },
  { id: "perfiles", label: "Perfiles", what: "Personas del hogar.", cascade: "Se apaga crear y editar personas. Los gastos siguen usando los perfiles que ya existen." },
  { id: "hogar", label: "Hogar", what: "Nombre, modo y reglas del hogar.", cascade: "Se apagan el nombre, el modo y las reglas, y las invitaciones: nadie puede unirse mientras esté apagado. Cambiar de hogar sigue funcionando." },
  { id: "tandas", label: "Tandas", what: "Reunión, pase de lista y saldos.", cascade: "Se apagan las tandas y sus invitados no pueden entrar ni pagar. Los movimientos vinculados a pagos ya hechos quedan en Movimientos." },
  { id: "recurrentes", label: "Recurrentes", what: "Gastos que se repiten cada semana, quincena o mes.", cascade: "Se apaga crear reglas y el interruptor «Repetir» del gasto. Las reglas que ya existen dejan de crear gastos." },
  { id: "analisis", label: "Análisis financiero", what: "Análisis financiero con IVA por mes y categoría, apartados 50/30/20, ISR, DIOT y biblioteca.", cascade: "Se apagan el análisis, los apartados 50/30/20, la declaración de IVA, el ISR, la DIOT y la biblioteca, y el recordatorio del día 17 deja de crearse." },
  { id: "guia", label: "Guía de uso", what: "Instalación y guías.", cascade: "Solo se esconde la guía. Sus botones «Abrir» dejan de llevar a los módulos apagados." },
  { id: "legales", label: "Documentos legales", what: "Aviso de privacidad, términos, reembolsos y versión de prueba.", cascade: "Solo se esconde la vista de documentos. La puerta legal al entrar sigue igual." },
];

/** ¿Está apagado este módulo? `disabled` es la lista que trae getOverview. */
export function isModuleOff(disabled: readonly string[] | undefined | null, moduleId: string): boolean {
  return Array.isArray(disabled) && disabled.includes(moduleId);
}
