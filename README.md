# CMMS-OLAST

Sistema de Gestión de Mantenimiento Computarizado (CMMS) para la flota de vehículos de **OLAST**.

> **Estado:** modelo aprobado por gerencia · **MVP completo (Sprints 0 a 5)** · siguiente: carga de datos reales, capacitación y piloto en una sede; integración Ituran cuando el proveedor habilite el acceso.

## Objetivo

Maximizar la **disponibilidad segura** de la flota al **menor costo total por kilómetro**, con mantenimiento mayormente planificado, datos de falla codificados y mejora continua basada en evidencia.

## Modelo MGMC-OLAST

`Activos → Planificar → Programar → Ejecutar → Cerrar y verificar → Analizar → Mejorar`, alimentado por la operación (inspección diaria del conductor, lecturas y reportes de falla).

Basado en ISO 55000, EN 13306, ISO 14224, VMRS (ATA/TMC), SAE JA1011 (RCM), métricas SMRP, TPM e ISO 39001.

## Documentación

| # | Documento | Contenido |
|---|---|---|
| 01 | [Marco y principios](docs/01-marco-y-principios.md) | Normas de referencia, principios, estrategias, niveles de mantenimiento, gobernanza, disparadores de RCA |
| 02 | [Procesos](docs/02-procesos.md) | 13 procesos con flujos y reglas de negocio (vehículos, lecturas, inspección, avisos, PM, programación, OT, estados, documentos, mejora, repuestos, combustible, neumáticos) |
| 03 | [Catálogos y codificación](docs/03-catalogos-y-codificacion.md) | Tipos de OT, criticidad A/B/C, matriz de prioridad, codificación de fallas, checklist base |
| 04 | [Modelo de datos](docs/04-modelo-de-datos.md) | Diagrama entidad-relación, tablas y campos, reglas de integridad |
| 05 | [Indicadores](docs/05-indicadores.md) | 14 KPI del MVP con fórmulas y metas, análisis, KPI de fase 2 |
| 06 | [Alcance, roles y hoja de ruta](docs/06-alcance-roles-y-roadmap.md) | Módulos por fase, matriz de permisos, sprints, backlog del MVP, Definition of Done |
| 07 | [Guía de desarrollo](docs/07-guia-de-desarrollo.md) | Arquitectura, stack, estructura del repositorio, convenciones, pruebas, Sprint 0 paso a paso |
| 08 | [Decisiones pendientes](docs/08-decisiones-pendientes.md) | Preguntas para OLAST, respuestas recibidas y lista de aprobación |
| 10 | [Planes de mantenimiento preventivo](docs/10-planes-de-mantenimiento-preventivo.md) | 5 planes por familia (6.000 / 10.000 / 5.000 / 3.000 km), fuentes y tareas que vienen del historial |
| 11 | [Instalación en el servidor de OLAST](docs/11-despliegue-en-servidor-propio.md) | Paso a paso con Docker: HTTPS automático, respaldos diarios, paso de los datos, operación y problemas frecuentes |
| 12 | [MVP en Google (Apps Script + Sheets)](docs/12-mvp-google-apps-script.md) | El CMMS dentro de Google Workspace: instalación en gerencia@olast.co, migración de datos, lectura de Ituran desde Gmail |
| 09 | [Catálogo de componentes y análisis del historial](docs/09-catalogo-componentes-y-analisis-historial.md) | Catálogo OLAST (22 sistemas, 106 componentes, compatible con VMRS), hallazgos del historial 2024–2026 |

Datos semilla en [`data/catalogos/`](data/catalogos/) · herramienta de migración en [`tools/`](tools/).

## Desarrollo

Monorepo TypeScript (pnpm + Turborepo). Arquitectura y convenciones en [docs/07](docs/07-guia-de-desarrollo.md).

| Paquete | Qué es |
|---|---|
| `packages/domain` | Reglas de negocio puras (criticidad, prioridad, lecturas, vencimientos PM, máquina de estados de OT, retrabajo, KPI) con sus pruebas |
| `packages/shared` | Enumeraciones, permisos y roles compartidos |
| `apps/api` | API REST NestJS + Prisma/PostgreSQL · Swagger en `/api/docs` |
| `apps/web` | App web Next.js (PWA, funciona en celular y escritorio) |
| `apps/gas` | MVP en Google Apps Script + Google Sheets (mismas reglas de `@cmms/domain`); ver [docs/12](docs/12-mvp-google-apps-script.md) |

### Arranque local

```bash
corepack enable && pnpm install
docker compose up -d                      # PostgreSQL, MinIO y Mailpit (o use un PostgreSQL 16 propio)
cp apps/api/.env.example apps/api/.env    # complete JWT_SECRET y SEED_ADMIN_PASSWORD
cp apps/web/.env.example apps/web/.env.local
pnpm --filter @cmms/api prisma:deploy     # aplica migraciones
pnpm db:seed                              # catálogos, sedes, roles y usuario administrador
pnpm dev                                  # API en :3001 · web en :3000
```

El primer ingreso del administrador obliga a cambiar la contraseña.

### Inspección diaria (conductores)

1. **Conductores → Dar acceso**: se crea el usuario del conductor (rol Conductor, su sede) con una contraseña temporal que se muestra una sola vez.
2. El conductor entra desde el celular → **Hacer la inspección diaria** → ve solo los vehículos que tiene asignados.
3. Defecto en ítem crítico ⇒ NO APTO, vehículo fuera de servicio, aviso automático y notificación a jefes/supervisores de la sede. Si el defecto ya estaba reportado, se liga al aviso abierto (no se duplica).
4. Correo: configure `SMTP_*` y `APP_URL` en `apps/api/.env`; sin SMTP las notificaciones quedan visibles en Inicio.
5. **Documentos**: SOAT/técnico-mecánica vencidos inmovilizan el vehículo (fuera de servicio administrativo) y la renovación lo libera; alertas a 30/15/7 días, también para licencias.

### Carga del inventario de flota

```bash
# 1. Generar la plantilla pre-llenada desde los archivos de OLAST (fuera del repo: contienen datos internos)
python3 -I tools/plantilla_flota.py LLANTAS_VEHICULOS.xlsx Plantilla_flota_OLAST.xlsx HOJA_DE_VIDA_MANTTO.xlsx
# 2. OLAST completa las celdas amarillas (VIN, km, criticidad, SOAT, técnico-mecánica…)
# 3. Importar (se puede repetir: actualiza por placa y las celdas vacías no borran datos)
pnpm --filter @cmms/api fleet:import Plantilla_flota_OLAST.xlsx
# (También se descarga y se sube desde la app: Flota → Plantilla Excel)
```

### Migración del historial de mantenimiento

```bash
# Crea una OT cerrada (histórica) por cada intervención del Excel, con la codificación del catálogo.
# Reconoce cada fila por su contenido: el archivo actualizado se puede volver a cargar sin duplicar
# (agrega lo nuevo, aplica correcciones, actualiza el kilometraje y el preventivo). --dry-run solo muestra los cambios.
pnpm --filter @cmms/api history:import HOJA_DE_VIDA_DE_MANTTO_DE_VEHICULOS.xlsx --dry-run
# También desde la app: Flota → Plantilla Excel → «Historial de mantenimiento»

# Cuadro de disponibilidad mensual (FDS por día): historial de estados para disponibilidad y días fuera de servicio
pnpm --filter @cmms/api availability:import Calculo_Disponibilidad_Flota.xlsx --dry-run
# También desde la app: Flota → Plantilla Excel → «Cuadro de disponibilidad de flota»

# Licencias de tránsito (tarjetas de propiedad) desde un JSON [{ "plate": "ABC123", "vin": …, "engineNumber": … }]
# El archivo trae datos de propietarios: guárdelo fuera del repositorio.
pnpm --filter @cmms/api registrations:import licencias.json --dry-run
```

### Hoja de vida en PDF

- **Un vehículo:** hoja de vida → «Ficha en PDF» (`GET /api/v1/vehicles/:id/sheet`).
- **Toda la flota o una sede:** Flota → «Fichas en PDF» (`GET /api/v1/vehicle-sheets?site=BOG`); cada vehículo empieza en página nueva.
- Incluye identificación y números (VIN, motor, serie, chasis), licencia de tránsito, operación, llantas, documentos, preventivo y últimas intervenciones (costos solo para quien tiene permiso de ver costos). Fuente Poppins (OFL, en `apps/api/assets/fonts`) y logo del manual de marca.

### Instalación en el servidor de OLAST

Guía completa en [docs/11](docs/11-despliegue-en-servidor-propio.md). Resumen: `cd deploy && cp .env.example .env` (completar) `&& docker compose up -d --build`.

### Despliegue temporal gratuito (Render)

El `Dockerfile` arma una sola imagen con la API (interna, puerto 3001) y la web (pública), y `render.yaml` describe el servicio y una base de datos PostgreSQL gratuita. Al arrancar aplica las migraciones y los datos base (repetible).

1. En [render.com](https://render.com) inicie sesión con GitHub y autorice el acceso al repositorio `CMMS-OLAST`.
2. **New → Blueprint**, elija el repositorio y la rama `claude/olast-cmms-fleet-model-w5umni`.
3. Cuando pida `SEED_ADMIN_PASSWORD`, escriba la contraseña inicial del administrador (`admin@olast.local`); al primer ingreso pide cambiarla.
4. Al terminar (5–10 min) queda en `https://cmms-olast.onrender.com` (o el nombre que Render asigne).

Plan gratuito: se duerme tras 15 min sin uso (tarda ~1 min en despertar), la base de datos vence a los 30 días y las fotos subidas se pierden al reiniciar. Para operación real: plan pago o servidor propio con respaldos.

### Calidad

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build   # lo mismo que corre CI en cada PR
```

Las pruebas de la API usan una base aparte (`TEST_DATABASE_URL`, por defecto `cmms_test` local) y **no la borran**: aplican migraciones pendientes y usan datos únicos por ejecución.

> ⚠️ Este repositorio es **público**: nunca suba archivos `.env`, credenciales (Ituran, base de datos), ni el historial con placas y costos.
