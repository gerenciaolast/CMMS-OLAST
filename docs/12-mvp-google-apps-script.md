# 12 · MVP del CMMS en Google (Apps Script + Google Sheets)

Versión del CMMS que corre **dentro de la cuenta de Google Workspace de OLAST**, sin servidor propio.
La versión para revisar se instala en **gerencia@olast.co**.

| Pieza | En Google |
|---|---|
| Aplicación web (pantallas) | Apps Script · *Aplicación web* (HtmlService) |
| Base de datos | Una hoja de cálculo «CMMS OLAST · Base de datos» (una pestaña por tabla) |
| Fotos de avisos e inspecciones | Carpeta de Drive «CMMS OLAST/Fotos» |
| Kilometraje Ituran | Lectura del Gmail de gerencia@olast.co (**solo lectura**) cada 15 min desde las 8:15 |
| Alertas | Correos enviados desde gerencia@olast.co (cuota de Workspace: 1.500 al día) |
| Ingreso | Usuario y clave sencilla (mínimo 4 caracteres) para todos, incluidos los conductores |

Las reglas de mantenimiento son **las mismas** del CMMS original (paquete `@cmms/domain`): preventivo por km y tiempo,
lecturas a validar, estados del vehículo, OT con codificación de falla, retrabajo, inspección con defectos críticos,
documentos que inmovilizan y prioridad por criticidad.

## Qué incluye el MVP

- **Inicio** con alertas según el rol.
- **Flota** y **hoja de vida**: ficha de la licencia de tránsito, documentos y vencimientos, lecturas (validar las dudosas),
  plan preventivo y línea base, OT, inspecciones, conductores, historial de estados, cambio de estado y criticidad.
- **Preventivo**: previsión de todas las rutinas; las OT preventivas se crean solas al llegar al umbral, con aviso por correo.
- **Inspección diaria** desde el celular (checklist con fotos). Un defecto crítico saca el vehículo de servicio y avisa.
- **Avisos de falla** con fotos, que se aprueban (crean OT), se agrupan o se rechazan.
- **Órdenes de trabajo**: programar, iniciar, espera, terminar (tareas, codificación, costos), verificar y cerrar.
- **Flota cambiante**: ingreso de vehículos (también desde una placa nueva del reporte de Ituran), edición de la ficha,
  **traslado de sede** con fecha y motivo (historial de sedes), baja y **reingreso**. La disponibilidad y los reportes
  por sede usan la sede en la que estaba el vehículo cada día.
- **Lecturas erradas**: una lectura «a validar» se valida o se **descarta** con motivo (p. ej. error del reporte de Ituran).
- **Configuración**: remitente de Ituran y destinatarios adicionales de las alarmas.
- **Selector de sede** en la barra superior: filtra Inicio, Flota, Preventivo, OT, Avisos, Cumplimiento y Disponibilidad
  (se recuerda en cada equipo). Cada usuario solo ve las sedes que tiene asignadas.
- **Planes de mantenimiento** editables: crear, copiar, editar y eliminar planes; agregar, ajustar y quitar rutinas
  (intervalo en km y/o días, rutinas incluidas, tareas, horas); asignar un plan a varios vehículos a la vez.
  Al cambiar una rutina se recalculan los vehículos del plan; las OT ya generadas no cambian.
- **El administrador puede hacer todo**: editar los datos de cada vehículo (placa, marca, línea, tipo, año, licencia,
  propiedad, corrección del kilometraje y **sede**) desde el botón «Editar» de la Flota o de la hoja de vida. Cambiar la sede
  en la edición registra el traslado (fecha y motivo) en el historial de sedes. La Flota tiene filtro por **sucursal**; planes, estados, OT
  y configuración. Cambiar la marca, línea o tipo de un vehículo no afecta a los demás.
- **Umbrales por rutina**: % de alarma «próximo» (80 % por defecto), % en que se genera la OT (90 %) y tolerancia antes
  de «vencido» (10 %), editables en Planes de mantenimiento.

## Velocidad

Apps Script tarda unos segundos en «despertar» la primera vez que se abre el enlace (o después de un rato sin uso); luego
cada acción toma alrededor de 1 a 2 segundos, porque cada consulta lee la hoja de Google. Esto es normal en Google y no
empeora con el uso: el arranque se hace en una sola llamada y al guardar no se releen los historiales.
- **Disponibilidad** (registro diario, ver abajo).
- **Cumplimiento de inspección** del día.
- **Kilometraje Ituran**: lectura automática del correo, carga manual del Excel e historial.
- **Usuarios**: crear, asignar rol y sedes, restablecer clave.

Quedan para la siguiente fase (existen en el CMMS original): tablero de los demás KPI con Pareto, importadores de
Excel de flota e historial, ficha PDF, llantas, traslados entre sedes y catálogos editables.

## Registro de disponibilidad

Reemplaza el cuadro «Cálculo de disponibilidad de flota» que se lleva en Excel, con las mismas reglas:

- **Base: días hábiles** del mes = lunes a sábado, sin domingos ni festivos de Colombia (calculados por ley, incluidos
  los que se trasladan al lunes). El CMMS cuenta los días reales del mes, no un número fijo.
- **Cuadro diario por vehículo**: cada día hábil queda como disponible, **C** (fuera de servicio correctivo),
  **P** (fuera de servicio preventivo), **S** (siniestro) o **A** (administrativo). Se llena solo con los estados del
  vehículo (avisos, OT, documentos): un día es FDS si el vehículo pasó más de medio día en taller o esperando repuesto.
  Una parada es preventiva si su OT es preventiva (PM, inspección, predictivo, campaña).
- **2026: no se descuentan los preventivos**, para no cambiar el registro que se lleva este año (se muestran en azul y
  se informa como referencia cuánto daría descontándolos). Siniestro y administrativo se ven pero no restan.
- **Próximo año**: el administrador elige en *Disponibilidad → Política* desde qué año se descuentan los preventivos
  (2027 o después). Los meses anteriores no cambian.
- **Correcciones**: el jefe de mantenimiento toca un día del cuadro para corregirlo, con motivo; queda marcado y
  auditado. «Quitar corrección» vuelve al cálculo automático.
- **Cuadro en Excel**: *Cargar cuadro Excel* lee el archivo de siempre (una hoja por mes: SUCURSAL · PLACA ·
  MANTENIMIENTO · días con «FDS») y lo pasa al registro sin pisar correcciones; se puede cargar las veces que se quiera.
  Si el cuadro usa días programados distintos a los días hábiles reales del mes, se avisa.
- **Salidas**: *Exportar a Google Sheets* (crea la hoja del mes en la carpeta «CMMS OLAST») y *Descargar CSV*.
  En Inicio aparece la disponibilidad del mes y la tendencia del año.

Disponibilidad = (vehículo-días hábiles − días FDS que cuentan) / vehículo-días hábiles. Meta ≥ 95 %.

## Instalación (una sola vez, unos 15 minutos)

Todo se hace con la sesión de **gerencia@olast.co** abierta en Chrome.

### 1. Preparar los archivos

Un desarrollador ejecuta en el repositorio:

```bash
pnpm install
pnpm --filter @cmms/gas build          # genera apps/gas/dist/Code.gs, Index.html y appsscript.json
pnpm --filter @cmms/api gas:export     # opcional: cmms-migracion.json con los datos actuales (NO subir al repositorio)
```

### 2. Subir los datos actuales (opcional)

Si se quieren conservar los vehículos, OT, planes y lecturas del CMMS actual, suba `cmms-migracion.json` a **Mi unidad**
(la raíz) de gerencia@olast.co. El instalador lo importa y lo envía a la papelera.

### 3. Crear el proyecto de Apps Script

1. Abra <https://script.google.com> → **Nuevo proyecto**. Póngale de nombre **CMMS OLAST**.
2. Engranaje **Configuración del proyecto** → marque **Mostrar el archivo de manifiesto "appsscript.json"**.
3. En **Editor**:
   - Abra `appsscript.json`, borre todo y pegue el contenido de `dist/appsscript.json`.
   - Abra `Código.gs`, borre todo y pegue el contenido de `dist/Code.gs`.
   - **+** → **HTML** → nombre `Index` (sin `.html`). Borre todo y pegue `dist/Index.html`.
4. Guarde (Ctrl + S).

### 4. Instalar

1. En la barra superior elija la función **instalar** → **Ejecutar**.
2. Google pide permisos: **Revisar permisos** → elija gerencia@olast.co → **Permitir**.
   Los permisos son: hojas de cálculo y Drive (base de datos y fotos), **leer** Gmail (reporte de Ituran),
   enviar correos (alertas) y activadores (tareas automáticas).
3. En el **Registro de ejecución** aparecen:
   - el enlace de la hoja «CMMS OLAST · Base de datos»;
   - el **usuario administrador y su clave temporal**;
   - si hubo migración, la clave temporal de cada usuario migrado.

   Copie esas claves y entréguelas **en persona**; cada usuario cambia la suya al primer ingreso.

### 5. Publicar la aplicación web

1. **Implementar** → **Nueva implementación** → tipo **Aplicación web**.
2. *Ejecutar como*: **Yo (gerencia@olast.co)**. *Quién tiene acceso*: **Cualquier usuario**.
   (El acceso real lo controla el usuario y la clave del CMMS; así los conductores no necesitan cuenta de Google.)
3. **Implementar** → copie la **URL de la aplicación web** (termina en `/exec`). Ese es el enlace del CMMS.
4. En el celular de cada conductor: abra el enlace en Chrome → menú ⋮ → **Agregar a la pantalla principal**.

### 6. Comprobar

- Ingrese con el administrador, cambie la clave y cree los usuarios (menú **Usuarios**).
- En **Kilometraje Ituran** pulse **Revisar el correo ahora**: debe leer el último reporte «Vehicles_Management».
- En **Configuración** revise el remitente del reporte de Ituran (por defecto `reporter@worldfleet.com`) y los
  **destinatarios adicionales** de las alarmas (buzones que no son usuarios del CMMS).

## Actualizar a una versión nueva

1. `pnpm --filter @cmms/gas build`.
2. Reemplace el contenido de `Código.gs` e `Index` en el editor y guarde.
3. **Implementar** → **Gestionar implementaciones** → lápiz → *Versión*: **Nueva versión** → **Implementar**.
   La URL no cambia. Los datos (la hoja) no se tocan.

## Tareas automáticas (activadores)

| Función | Cuándo | Qué hace |
|---|---|---|
| `cadaQuinceMinutos` | cada 15 min | Desde las 8:15 busca el reporte de Ituran del día y actualiza el kilometraje (una vez al día). A las 12:00 avisa si no llegó. |
| `cadaSeisHoras` | cada 6 h | Recalcula el preventivo (también vence por tiempo) y crea las OT. |
| `diario` | 6 a. m. | Documentos vencidos (inmoviliza o libera) y limpieza de sesiones. |

## Seguridad y límites

- **Nunca** se guarda en el código ni en la hoja la clave del correo: Gmail se lee con la autorización de Google (OAuth)
  del dueño del proyecto, en modo solo lectura.
- Las claves de los usuarios se guardan cifradas (PBKDF2 con sal); 5 intentos fallidos bloquean 15 minutos.
- La hoja de datos y la carpeta de fotos son privadas de gerencia@olast.co. No las comparta: quien edite la hoja edita
  los datos sin pasar por las reglas del CMMS.
- Límites de Google que aplican: 6 minutos por ejecución, unas 1.500 alertas por correo al día y hasta ~10 millones de
  celdas en la hoja. Para una flota de 20–60 vehículos alcanzan por varios años; si la operación crece mucho, los datos
  se pueden pasar al CMMS completo (PostgreSQL) sin perder información.

## Vista previa local (desarrolladores)

```bash
pnpm --filter @cmms/gas preview   # http://localhost:8787 · admin/1234, jefe/1111, conductor/2222, taller/3333
```

Simula Google con datos de demostración (placas ficticias) para probar las pantallas sin publicar.
