// Entradas de biblioteca de la pista #10 (IVA retenido separado) —
// formato del contrato compartido §3. Archivo de datos separado: la
// pantalla «Biblioteca» la construye la pista #7
// (client/src/lib/bibliotecaContable.ts); la integración añade estas
// entradas a ese archivo, sin tocar la vista. Estado inicial de
// todas: «pendiente de revisión con el contador».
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

export const RETENIDO_BIBLIOTECA_ENTRIES: BibliotecaEntry[] = [
  {
    id: "iva-retenido",
    tema: "IVA retenido en facturas recibidas",
    queCalcula: "el IVA retenido del mes y el IVA acreditable después de restarlo",
    formula: "IVA retenido = Σ vat_withheld de las facturas recibidas del mes; IVA acreditable = IVA trasladado − IVA retenido; IVA a pagar = IVA cobrado − IVA acreditable",
    ejemplo: "mes de ejemplo compartido, §7.3 (trasladado $3,053.38 − retenido $1,066.67 = acreditable $1,986.71; cobrado $2,800.00 − acreditable $1,986.71 = IVA a pagar $813.29)",
    baseLegal: "LIVA, art. 1-A (quiénes retienen); Reglamento de la LIVA, art. 3 (retención menor: dos terceras partes y 4%)",
    fuenteOficial: "https://www.diputados.gob.mx/LeyesBiblio/pdf/LIVA.pdf — consultada el 2026-12-06; https://www.diputados.gob.mx/LeyesBiblio/regley/Reg_LIVA_250914.pdf — consultada el 2026-12-06",
    versionNorma: "LIVA, texto vigente (última reforma DOF 12-11-2021); RLIVA, texto vigente (última reforma DOF 25-09-2014)",
    revisadoPorContador: "pendiente",
  },
  {
    id: "iva-retenido-credito-mes-siguiente",
    tema: "Crédito del IVA retenido y enterado en el mes siguiente",
    queCalcula: "cuándo se acredita el IVA que usted retuvo y enteró",
    formula: "el IVA retenido y enterado se acredita en la declaración de pago mensual siguiente a la declaración en la que se efectuó el entero de la retención; en el mes del pago solo se acredita lo pagado al proveedor (trasladado − retenido)",
    ejemplo: "mes de ejemplo compartido, §7.3 (los $1,066.67 retenidos en diciembre se acreditan en la declaración de enero de 2027, si se enteran en diciembre; en diciembre solo se acreditan $533.33)",
    baseLegal: "LIVA, art. 5, fr. IV",
    fuenteOficial: "https://www.diputados.gob.mx/LeyesBiblio/pdf/LIVA.pdf — consultada el 2026-12-06",
    versionNorma: "LIVA, texto vigente (última reforma DOF 12-11-2021)",
    revisadoPorContador: "pendiente",
  },
];
