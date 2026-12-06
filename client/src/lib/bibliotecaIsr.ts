// Entradas de la biblioteca contable de la pista ISR (estimación de
// ISR por régimen), en el formato del contrato compartido del paquete
// contable (§3). Archivo de datos separado: la pantalla «Biblioteca»
// la construye la pista #7 (recordatorio día 17 + Finanzas) y recoge
// estas entradas en `bibliotecaContable.ts`; esta pista no toca la
// vista. Todas las entradas quedan en estado «pendiente de revisión
// con el contador». Fuentes consultadas el 6 de diciembre de 2026.
// Versión de la norma: LISR vigente 2026 y RMF 2026 (Anexo 8, DOF
// 28-12-2025), salvo donde se indica otra cosa.
//
// Nada de lo marcado como «no verificado» en la especificación §10 se
// afirma aquí: las tarifas del art. 106 de febrero a noviembre de 2026
// no aparecen con valores (solo diciembre y la anual, verificadas), la
// vigencia de la regla 3.13.7 en la RMF 2026 queda como pregunta para
// el contador y el límite RESICO de 2027 no se usa (v1 usa el de 2026,
// $3,500,000.00).

export type BibliotecaEntry = {
  id: string;
  tema: string;
  queCalcula: string;
  formula: string;
  ejemplo: string;
  baseLegal: string;
  fuenteOficial: string;
  versionNorma: string;
  revisadoPorContador: string;
};

export const ISR_LIBRARY_ENTRIES: BibliotecaEntry[] = [
  {
    id: "isr-resico-mensual",
    tema: "ISR mensual en RESICO personas físicas",
    queCalcula: "El ISR del mes en RESICO, con una tasa sobre los ingresos cobrados sin IVA y sin deducciones.",
    formula: "ISR del mes = ingresos del mes sin IVA × tasa del renglón (1.00% hasta $25,000.00; 1.10% hasta $50,000.00; 1.50% hasta $83,333.33; 2.00% hasta $208,333.33; 2.50% hasta $3,500,000.00). La tasa se aplica a todo el ingreso del mes.",
    ejemplo: "Mes de ejemplo, §6.4: $25,000.00 × 1.00% = $250.00.",
    baseLegal: "LISR, art. 113-E, quinto párrafo.",
    fuenteOficial: "https://wwwmat.sat.gob.mx/articulo/58780/articulo-113-e? — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-resico-limite-3-5-millones",
    tema: "Límite de ingresos para tributar en RESICO personas físicas",
    queCalcula: "Si la persona puede optar por RESICO: los ingresos propios de la actividad del ejercicio inmediato anterior no deben exceder $3,500,000.00.",
    formula: "Puede optar si ingresos del ejercicio inmediato anterior ≤ $3,500,000.00. Quien inicia actividades, si estima que sus ingresos del ejercicio no excederán ese límite.",
    ejemplo: "No aplica al mes de ejemplo (la app no conoce el ejercicio anterior; la persona lo confirma con una casilla al elegir el régimen, §6.1).",
    baseLegal: "LISR, art. 113-E, primer y segundo párrafos.",
    fuenteOficial: "https://wwwmat.sat.gob.mx/articulo/58780/articulo-113-e? — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-resico-pago-definitivo",
    tema: "Pagos mensuales definitivos en RESICO y relevo de la declaración anual",
    queCalcula: "Nada numérico: establece que el pago mensual de RESICO es definitivo y releva de presentar la declaración anual solo por los ingresos de RESICO.",
    formula: "Pago mensual (art. 113-E) = definitivo; declaración anual por ingresos RESICO = no se presenta (únicamente por esos ingresos).",
    ejemplo: "Mes de ejemplo, §6.4: el ISR de diciembre de $250.00 es el pago del mes; no se acumula para una anual de RESICO.",
    baseLegal: "LISR, arts. 113-E, cuarto párrafo, y 113-F; RMF, regla 3.13.7 (Segunda Resolución de Modificaciones a la RMF 2024, DOF 11-10-2024). La vigencia de la regla 3.13.7 en la RMF 2026 no se verificó en el texto oficial: queda como pregunta para el contador (§13, pregunta 5).",
    fuenteOficial: "http://omawww.sat.gob.mx/documentossat/Documents/gobmxsat/Minuta_CuartaReunionConjunta_2024.pdf — consultada el 2026-12-06",
    versionNorma: "RMF 2024 (regla 3.13.7); LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-actividad-empresarial-provisional",
    tema: "Pago provisional mensual de ISR en actividad empresarial y profesional",
    queCalcula: "El pago provisional del mes, sobre la base acumulada de enero al mes, menos los pagos anteriores y las retenciones.",
    formula: "Base acumulada = ingresos acumulados (enero–mes) − deducciones autorizadas acumuladas − PTU pagada en el ejercicio − pérdidas fiscales de ejercicios anteriores pendientes. ISR acumulado = tarifa del art. 96 elevada a los meses del periodo, aplicada a la base acumulada. ISR a pagar en el mes = ISR acumulado − pagos provisionales anteriores − retenciones.",
    ejemplo: "Mes de ejemplo, §6.4 (supuesto: diciembre como único mes del ejercicio): base acumulada $17,400.00; ISR acumulado $659.54; ISR a pagar $659.54 con $0.00 de pagos anteriores y $0.00 de retenciones.",
    baseLegal: "LISR, art. 106, primer y tercer párrafos.",
    fuenteOficial: "https://wwwmat.sat.gob.mx/ordenamiento/18355/ley-del-impuesto-sobre-la-renta — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-tarifa-mensual-art-96",
    tema: "Tarifa mensual del ISR (art. 96)",
    queCalcula: "El ISR de un mes aislado sobre una base, con cuota fija más un porcentaje sobre el excedente del límite inferior.",
    formula: "ISR = cuota fija del renglón + (base − límite inferior del renglón) × % sobre el excedente. Tabla de 11 renglones, §6.3.",
    ejemplo: "Mes de ejemplo, §6.4: base $17,400.00 → $1,339.14 + ($17,400.00 − $14,644.65) × 17.92% = $1,832.90.",
    baseLegal: "LISR, art. 96; Anexo 8 de la RMF 2026, apartado B, fracción V.",
    fuenteOficial: "https://wwwnp.sat.gob.mx/minisitio/NormatividadRMFyRGCE/documentos2026/rmf/anexos/Anexo-8-RMF-2026_DOF-28122025.pdf — consultada el 2026-12-06",
    versionNorma: "RMF 2026, Anexo 8 (DOF 28-12-2025)",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-tarifa-anual-art-152",
    tema: "Tarifa anual del ISR (arts. 97 y 152)",
    queCalcula: "El ISR del ejercicio sobre la base anual, con cuota fija más un porcentaje sobre el excedente.",
    formula: "ISR anual = cuota fija del renglón + (base anual − límite inferior del renglón) × % sobre el excedente. Tabla de 11 renglones, §6.3.",
    ejemplo: "Mes de ejemplo, §6.4: base acumulada $17,400.00 → $194.59 + ($17,400.00 − $10,135.12) × 6.40% = $659.54.",
    baseLegal: "LISR, arts. 97 y 152; Anexo 8 de la RMF 2026, apartado C, fracción II.",
    fuenteOficial: "https://wwwnp.sat.gob.mx/minisitio/NormatividadRMFyRGCE/documentos2026/rmf/anexos/Anexo-8-RMF-2026_DOF-28122025.pdf — consultada el 2026-12-06",
    versionNorma: "RMF 2026, Anexo 8 (DOF 28-12-2025)",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-tarifa-acumulada-art-106",
    tema: "Tarifa del art. 96 elevada a los meses del periodo (pagos provisionales)",
    queCalcula: "La tarifa aplicable al pago provisional de un periodo de N meses: se suman las columnas de límite inferior, límite superior y cuota fija de cada uno de los meses del periodo, en el mismo renglón.",
    formula: "Para cada renglón, límite inferior (N meses) = Σ límites inferiores mensuales; cuota fija (N meses) = Σ cuotas fijas mensuales; el % sobre el excedente es el mismo del renglón.",
    ejemplo: "Mes de ejemplo, §6.4: para diciembre (N = 12) la tarifa coincide con la anual del art. 152 (12 × $844.59 = $10,135.08, frente a $10,135.11 de la tabla anual; la diferencia es de redondeo de la publicación). Las tarifas de febrero a noviembre no se verificaron renglón por renglón y no se usan en v1.",
    baseLegal: "LISR, art. 106, tercer párrafo; Anexo 8 de la RMF 2026, apartado B, fracción VI (una tarifa por mes, de enero a diciembre de 2026).",
    fuenteOficial: "https://wwwnp.sat.gob.mx/minisitio/NormatividadRMFyRGCE/documentos2026/rmf/anexos/Anexo-8-RMF-2026_DOF-28122025.pdf — consultada el 2026-12-06",
    versionNorma: "RMF 2026, Anexo 8 (DOF 28-12-2025)",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-deducciones-autorizadas-art-103",
    tema: "Deducciones autorizadas en actividad empresarial y profesional",
    queCalcula: "Qué gastos se restan de los ingresos para formar la base: devoluciones, descuentos o bonificaciones; adquisiciones de mercancías, materias primas o insumos; gastos de la actividad; inversiones (conforme al art. 104); intereses pagados por capitales invertidos en la actividad; cuotas patronales al IMSS; impuesto local sobre los ingresos por actividades empresariales o servicios profesionales.",
    formula: "Base = ingresos − deducciones autorizadas del art. 103 que cumplan los requisitos del art. 105.",
    ejemplo: "Mes de ejemplo, §6.4: deducciones que cumplen $7,600.00 (renta de oficina, gasolina, papelería); por revisar $3,600.00.",
    baseLegal: "LISR, art. 103.",
    fuenteOficial: "https://wwwmat.sat.gob.mx/ordenamiento/18355/ley-del-impuesto-sobre-la-renta — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-requisitos-deduccion-art-27-105",
    tema: "Requisitos para que un gasto sea deducible",
    queCalcula: "Nada numérico: las condiciones que debe cumplir una deducción (ser estrictamente indispensable; estar amparada con CFDI; pagarse por un medio rastreable cuando pasa de $2,000.00; estar registrada en contabilidad).",
    formula: "Deducible si y solo si cumple el art. 27, fracciones I, III y IV, por remisión del último párrafo del art. 105 (que remite a las fracciones III, IV, V, VI, X, XI, XIII, XIV, XVII, XVIII, XIX y XXI del art. 27).",
    ejemplo: "Mes de ejemplo, §8.2 de la especificación de la #6: cumplen $7,600.00; por revisar $3,600.00 (comida de negocio sin factura; mantenimiento en efectivo mayor a $2,000).",
    baseLegal: "LISR, art. 27, fracciones I, III y IV; art. 105, último párrafo.",
    fuenteOficial: "https://wwwmat.sat.gob.mx/ordenamiento/18355/ley-del-impuesto-sobre-la-renta — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-arrendamiento-deduccion-35",
    tema: "Deducción en arrendamiento (no se estima en v1)",
    queCalcula: "La base del arrendamiento: ingresos del mes menos las deducciones del art. 115 (reales: predial, mantenimiento, agua, intereses reales, sueldos y honorarios, seguros, inversiones en construcciones) o la deducción opcional del 35% de los ingresos más el predial, en sustitución de las demás.",
    formula: "Base = ingresos del mes − deducciones del art. 115 (reales o 35% + predial). Pago provisional: tarifa del art. 106, tercer párrafo, para un periodo de un mes, a más tardar el día 17 del mes siguiente.",
    ejemplo: "No hay ejemplo con el mes compartido: la app no distingue qué ingreso es renta ni guarda el predial, por eso el régimen no se ofrece en v1 (§3, decisión 1).",
    baseLegal: "LISR, arts. 114, 115 y 116.",
    fuenteOficial: "https://wwwmat.sat.gob.mx/ordenamiento/18355/ley-del-impuesto-sobre-la-renta — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-retenciones-113-j-106",
    tema: "Retenciones de ISR que se acreditan en el pago mensual",
    queCalcula: "Lo que terceros retienen y que se resta del ISR del mes: 1.25% sobre el monto sin IVA cuando una persona moral paga a alguien en RESICO (art. 113-J); 10% sobre el monto sin IVA cuando una persona moral paga honorarios a alguien en actividad empresarial o profesional (art. 106, último párrafo) o rentas en arrendamiento (art. 116).",
    formula: "ISR a pagar en el mes = ISR del periodo − retenciones acumuladas − pagos provisionales anteriores.",
    ejemplo: "No hay ejemplo con el mes compartido: la app no guarda las retenciones que le hicieron a la persona (pregunta 3 del §13).",
    baseLegal: "LISR, art. 113-J; art. 106, último párrafo; art. 116, quinto párrafo.",
    fuenteOficial: "https://wwwmat.sat.gob.mx/ordenamiento/18355/ley-del-impuesto-sobre-la-renta — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "isr-declaracion-anual-personas-fisicas",
    tema: "Declaración anual de personas físicas",
    queCalcula: "Nada numérico: quiénes presentan la declaración anual y con qué tarifa (la anual del art. 152), y que en RESICO los pagos mensuales son definitivos (ver isr-resico-pago-definitivo).",
    formula: "ISR anual = tarifa del art. 152 sobre la base anual (ingresos acumulados del ejercicio menos deducciones autorizadas y deducciones personales del art. 151, cuando apliquen) − pagos provisionales y retenciones del ejercicio.",
    ejemplo: "No hay ejemplo con el mes compartido: la anual necesita el ejercicio completo y las deducciones personales, que la app no guarda.",
    baseLegal: "LISR, arts. 150 y 152 (obligación de presentar la anual y tarifa anual); art. 151 (deducciones personales); art. 113-F (declaración anual de RESICO).",
    fuenteOficial: "https://wwwmat.sat.gob.mx/ordenamiento/18355/ley-del-impuesto-sobre-la-renta — consultada el 2026-12-06",
    versionNorma: "LISR vigente 2026",
    revisadoPorContador: "pendiente",
  },
];
