# Previa dibujada con PIL del Paso 3 (switch para apagar módulos).
# No es captura de la app: reproduce la tarjeta «Módulos de la app» de
# Desarrollador tal como queda construida (mismos textos, mismo orden,
# mismo interruptor), en tema oscuro Marfil.
from PIL import Image, ImageDraw, ImageFont

W, H = 1290, 1700
BG = (21, 21, 21)          # Negro Piano #151515
SURFACE = (38, 38, 38)
SURFACE2 = (52, 52, 52)
BORDER = (70, 70, 70)
TEXT = (238, 227, 204)     # Marfil Antiguo #EEE3CC
DIM = (150, 148, 140)
GOLD = (0, 194, 181)       # Turquesa Surf #00C2B5
GOLD_DIM = (0, 140, 132)
WHITE = (245, 245, 245)

FD = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FDB = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def font(size, bold=False):
    return ImageFont.truetype(FDB if bold else FD, size)


def wrap(d, text, f, maxw):
    words = text.split()
    lines, cur = [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if d.textlength(t, font=f) <= maxw:
            cur = t
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def switch(d, x, y, on):
    # Interruptor 44x24 como en la app (w-11 h-6).
    d.rounded_rectangle([x, y, x + 44, y + 24], radius=12,
                        fill=GOLD if on else SURFACE2)
    kx = x + 24 if on else x + 2
    d.ellipse([kx, y + 2, kx + 20, y + 22], fill=WHITE, outline=BORDER)


def phone_frame(d, x, y, w, h):
    d.rounded_rectangle([x, y, x + w, y + h], radius=36,
                        outline=BORDER, width=2, fill=(16, 16, 16))
    d.text((x + 28, y + 18), "9:41", font=font(22, True), fill=TEXT)
    # Batería
    d.rounded_rectangle([x + w - 62, y + 22, x + w - 26, y + 36], radius=4,
                        outline=DIM, width=2)
    d.rectangle([x + w - 52, y + 25, x + w - 30, y + 33], fill=DIM)


def module_row(d, x, y, w, label, what, cascade, on, note_bold=False):
    d.text((x, y), label, font=font(26, True), fill=TEXT)
    switch(d, x + w - 46, y + 2, on)
    y += 34
    for ln in wrap(d, what, font(21), w - 10):
        d.text((x, y), ln, font=font(21), fill=DIM)
        y += 26
    note = ("Apagado: " if not on else "Al apagarlo: ") + cascade
    for ln in wrap(d, note, font(21, bold=not on), w - 10):
        d.text((x, y), ln, font=font(21, bold=not on),
               fill=TEXT if not on else DIM)
        y += 26
    y += 10
    d.line([x, y, x + w, y], fill=BORDER, width=1)
    return y + 12


img = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(img)

d.text((W // 2, 26), "PREVIA DIBUJADA · Paso 3 — Interruptor de módulos",
       font=font(34, True), fill=TEXT, anchor="mt")
d.text((W // 2, 72), "Desarrollador · Solo lo ve el dueño · No es captura de la app",
       font=font(24), fill=DIM, anchor="mt")

PW, PH = 590, 1320
PX1, PX2, PY = 30, 670, 150
phone_frame(d, PX1, PY, PW, PH)
phone_frame(d, PX2, PY, PW, PH)
d.text((PX1, PY + PH + 10), "A · La tarjeta, todo encendido", font=font(24, True), fill=TEXT)
d.text((PX2, PY + PH + 10), "B · Tandas apagado: aviso y cajón", font=font(24, True), fill=TEXT)

# ---- Panel A ----
x, y = PX1 + 28, PY + 52
d.text((x, y), "Desarrollador", font=font(34, True), fill=TEXT)
y += 44
d.text((x, y), "Herramientas del dueño de la app.", font=font(21), fill=DIM)
y += 46
d.text((x, y), "Módulos de la app", font=font(28, True), fill=TEXT)
d.text((x + PW - 56 - 130, y + 4), "Todos encendidos", font=font(20), fill=DIM)
y += 40
d.text((x, y), "Al apagar un módulo se esconde para", font=font(21), fill=DIM)
y += 26
d.text((x, y), "todos los hogares y nadie puede usarlo.", font=font(21), fill=DIM)
y += 26
d.text((x, y), "Los datos no se borran.", font=font(21), fill=DIM)
y += 40
rows_a = [
    ("Personal", "Su sueldo y sus gastos del día.",
     "El gasto del día también se apaga: es un movimiento.", True),
    ("Movimientos", "Registro de gastos e ingresos, con filtros y comprobantes.",
     "Se apagan el gasto del día en Personal, el botón Nuevo y el pago de presupuestos desde Inicio.", True),
    ("Cuentas", "Cuentas con saldo automático y arqueo.",
     "Se apaga crear, editar y borrar cuentas y el arqueo.", True),
    ("Categorías", "Categorías y subcategorías de gastos e ingresos.",
     "Se apaga crear y editar categorías.", True),
    ("Presupuestos", "Límites mensuales por categoría.",
     "Se apaga crear y editar presupuestos y el pago desde Inicio.", True),
    ("Fondos", "Apartados en sus cuentas.",
     "Se apaga ver y gestionar fondos.", True),
]
for r in rows_a:
    y = module_row(d, x, y, PW - 56, *r)
d.text((x, y), "▼  11 módulos más", font=font(21, True), fill=GOLD)

# ---- Panel B ----
x, y = PX2 + 28, PY + 52
d.text((x, y), "Desarrollador", font=font(34, True), fill=TEXT)
y += 44
d.text((x, y), "Herramientas del dueño de la app.", font=font(21), fill=DIM)
y += 46
d.text((x, y), "Módulos de la app", font=font(28, True), fill=TEXT)
d.text((x + PW - 56 - 96, y + 4), "1 apagado", font=font(20), fill=GOLD)
y += 40
d.text((x, y), "Al apagar un módulo se esconde para", font=font(21), fill=DIM)
y += 26
d.text((x, y), "todos los hogares y nadie puede usarlo.", font=font(21), fill=DIM)
y += 26
d.text((x, y), "Los datos no se borran.", font=font(21), fill=DIM)
y += 40
rows_b = [
    ("Metas", "Ahorro con fecha y plan mensual.",
     "Se apagan las metas, el abono rápido de Inicio y «Te queda del mes».", True),
    ("Acuerdos", "Votos de gastos mayores.",
     "Solo se esconde la vista de acuerdos.", True),
    ("Patrimonio", "Activos, pasivos y neto.",
     "Se apaga el patrimonio.", True),
    ("Perfiles", "Personas del hogar.",
     "Se apaga crear y editar personas.", True),
    ("Hogar", "Nombre, modo y reglas del hogar.",
     "Se apagan el nombre, el modo y las reglas, y las invitaciones.", True),
    ("Tandas", "Reunión, pase de lista y saldos.",
     "Se apagan las tandas y sus invitados no pueden entrar ni pagar. Los movimientos vinculados a pagos ya hechos quedan en Movimientos.", False),
]
for r in rows_b:
    y = module_row(d, x, y, PW - 56, *r)
# Cajón resultante
y += 6
d.text((x, y), "En el cajón, el grupo queda así:", font=font(22, True), fill=TEXT)
y += 34
d.text((x, y), "PLANES Y TANDAS", font=font(19, True), fill=DIM)
y += 28
for item in ["Presupuestos", "Metas", "Fondos", "Aportaciones"]:
    d.text((x, y), "▸  " + item, font=font(22), fill=TEXT)
    y += 30
d.text((x, y), "Tandas ya no aparece.", font=font(22, True), fill=GOLD)

# ---- Pie ----
fy = PY + PH + 72
d.text((W // 2, fy), "Versión viva d01ee4a · Paso 3 construido, sin desplegar",
       font=font(22), fill=DIM, anchor="mt")
d.text((W // 2, fy + 32),
       "El interruptor vale para todos los hogares. Inicio, Seguridad y Desarrollador no se pueden apagar.",
       font=font(22), fill=DIM, anchor="mt")
d.text((W // 2, fy + 64),
       "Al volver a encender el módulo, todo sigue como estaba.",
       font=font(22), fill=DIM, anchor="mt")

img.save("/home/hatch/workspace/your_files/syncfinanzas-despliegue/seguro1-paso3-previa.png")
print("ok")
