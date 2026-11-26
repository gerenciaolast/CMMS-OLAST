# 11 · Instalación del CMMS en el servidor de OLAST

Guía paso a paso para instalar el CMMS en un servidor propio, con dirección web segura (HTTPS), respaldos diarios y los datos que ya están cargados. Está escrita para un ingeniero que no es desarrollador: cada comando se copia y se pega tal cual.

## 1. Cómo funciona (en una imagen)

```
 Navegador / celular ──HTTPS──▶  Caddy  ──▶  CMMS (web + API)  ──▶  PostgreSQL
  https://cmms.olast.co          certificado     un contenedor         base de datos
                                 automático                              + respaldo diario
```

Todo corre en **Docker**: un programa que ejecuta cada pieza en una «caja» aislada (contenedor) con exactamente lo que necesita. No hay que instalar Node.js ni PostgreSQL a mano; Docker los trae. Los cuatro contenedores se describen en `deploy/docker-compose.yml` y se encienden con un solo comando.

| Contenedor | Qué hace |
|---|---|
| `db` | Base de datos PostgreSQL 16. Los datos viven en un volumen de Docker (sobreviven a reinicios y actualizaciones). |
| `app` | El CMMS: la web y la API en un solo contenedor. Al arrancar aplica las actualizaciones de la base de datos automáticamente. |
| `caddy` | Recibe el tráfico en los puertos 80/443 y obtiene y renueva solo el certificado HTTPS (Let's Encrypt, gratuito). |
| `backup` | Cada 24 h guarda una copia de la base en `deploy/backups/` y borra las de más de 14 días. |

## 2. Qué debe tener el servidor

| Requisito | Mínimo | Recomendado |
|---|---|---|
| Sistema operativo | Linux de 64 bits | **Ubuntu Server 24.04 LTS** |
| Memoria RAM | 2 GB | 4 GB (la primera construcción usa ~2–3 GB) |
| Procesador | 2 núcleos | 2–4 núcleos |
| Disco libre | 20 GB | 40 GB (imágenes, base, fotos y 14 respaldos) |
| Red | Puertos **80 y 443** abiertos hacia internet | IP pública fija |
| Acceso | Usuario con permisos de administrador (`sudo`) por SSH | |

**Si el servidor es Windows Server:** se puede con Docker Desktop + WSL2, pero es más frágil para un servicio 24/7. Lo recomendable es una máquina virtual Ubuntu dentro de ese servidor (Hyper-V) y seguir esta guía en ella.

**Si es un hosting compartido (cPanel, Plesk, «hosting web»):** no sirve; esos planes no permiten Docker ni procesos permanentes. Se necesita un servidor virtual (VPS) o físico.

**Si el servidor solo es accesible dentro de la red de OLAST** (sin IP pública): funciona igual dentro de la oficina, pero los conductores no podrían hacer la inspección desde la calle. Ver la sección 9.

## 3. Preparar el dominio

En el proveedor donde está registrado `olast.co` (donde se administra el DNS), cree un registro:

| Tipo | Nombre | Valor | TTL |
|---|---|---|---|
| `A` | `cmms` | la IP pública del servidor | 3600 |

Así `cmms.olast.co` apuntará al servidor. El cambio puede tardar de minutos a unas horas. Para comprobarlo, desde cualquier computador: `ping cmms.olast.co` debe responder con la IP del servidor.

## 4. Instalar Docker y descargar el CMMS (una sola vez)

Conéctese al servidor por SSH (por ejemplo con PuTTY o la terminal: `ssh usuario@IP-del-servidor`) y ejecute, uno por uno:

```bash
# 4.1 Actualizar el sistema e instalar Docker (instalador oficial)
sudo apt update && sudo apt upgrade -y
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER        # para usar docker sin sudo
exit                                  # salga y vuelva a entrar por SSH para que tome efecto

# 4.2 Comprobar
docker --version && docker compose version

# 4.3 Firewall: solo SSH, HTTP y HTTPS
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable

# 4.4 Descargar el CMMS
sudo apt install -y git
git clone https://github.com/gerenciaolast/CMMS-OLAST.git ~/cmms
cd ~/cmms && git checkout claude/olast-cmms-fleet-model-w5umni
```

> Cuando el código pase a la rama principal (`main`), use `git checkout main`.

## 5. Configurar (una sola vez)

```bash
cd ~/cmms/deploy
cp .env.example .env
openssl rand -base64 32      # ejecútelo 3 veces y copie cada resultado
nano .env                    # editor de texto: complete los valores, Ctrl+O para guardar, Ctrl+X para salir
```

| Variable | Qué poner |
|---|---|
| `DOMAIN` | `cmms.olast.co` (el nombre del paso 3) |
| `DB_PASSWORD` | el 1.er resultado de `openssl rand` |
| `JWT_SECRET` | el 2.º resultado |
| `SEED_ADMIN_PASSWORD` | una contraseña para `admin@olast.local` (el sistema pedirá cambiarla al primer ingreso) |
| `SMTP_*` | opcional: servidor de correo para las alertas (lo da quien administra el correo de olast.co) |

**El archivo `.env` tiene las llaves del sistema: no lo comparta ni lo suba a GitHub** (ya está excluido del repositorio).

## 6. Encender el CMMS

```bash
cd ~/cmms/deploy
docker compose up -d --build      # la primera vez tarda 5–10 minutos (construye la aplicación)
docker compose ps                 # los 4 servicios deben decir "Up" (db: "healthy")
```

Abra **https://cmms.olast.co** en el navegador. Debe aparecer la pantalla de ingreso con el logo de OLAST y el candado de conexión segura. Ingrese con `admin@olast.local` y la contraseña de `SEED_ADMIN_PASSWORD`.

Si no abre, revise los mensajes con `docker compose logs app` y `docker compose logs caddy` (en la sección 10 están los problemas más comunes).

## 7. Pasar los datos que ya están cargados

La instalación nueva empieza solo con los catálogos, sedes y planes preventivos. Para traer todo lo trabajado (flota, conductores, licencias, historial 2024–2026, disponibilidad, usuarios), se restaura el respaldo `cmms-olast.dump` que entrega el equipo de desarrollo:

```bash
# Desde su computador, copie el archivo al servidor (o súbalo con WinSCP / FileZilla en modo SFTP):
scp cmms-olast.dump usuario@IP-del-servidor:~/cmms/deploy/

# En el servidor:
cd ~/cmms/deploy
sh restore.sh cmms-olast.dump      # escriba SI cuando lo pida
```

El script valida el archivo antes de tocar nada, reemplaza los datos y vuelve a encender la aplicación. Después **cambie las contraseñas** de los usuarios de prueba (o desactívelos) y cree los usuarios reales.

## 8. Operación diaria

| Tarea | Comando (desde `~/cmms/deploy`) |
|---|---|
| Ver estado | `docker compose ps` |
| Ver mensajes de error | `docker compose logs --tail 100 app` |
| Reiniciar el CMMS | `docker compose restart app` |
| **Actualizar a una versión nueva** | `git pull && docker compose up -d --build` |
| Apagar todo | `docker compose down` (los datos se conservan) |
| Respaldo manual inmediato | `docker compose exec db pg_dump -U cmms -d cmms -Fc > backups/manual-$(date +%F).dump` |
| Restaurar un respaldo | `sh restore.sh backups/cmms-AAAAMMDD-HHMM.dump` |

**Respaldos:** quedan en `~/cmms/deploy/backups/`. Si el disco del servidor falla, se pierden con él: **cópielos también fuera del servidor** (otro equipo, un NAS o la nube) al menos una vez por semana. Por ejemplo, con una tarea programada (`crontab -e`):

```bash
# Todos los domingos a las 2 a. m., copiar los respaldos a otro servidor (ajuste destino y usuario)
0 2 * * 0 rsync -a ~/cmms/deploy/backups/ respaldo@otro-servidor:/respaldos/cmms/
```

Docker reinicia los contenedores automáticamente si el servidor se reinicia (`restart: unless-stopped`); no hay que hacer nada.

## 8.1 Kilometraje automático desde el reporte de Ituran (correo)

Ituran envía todos los días a las 8 a. m. el reporte «Administración de vehículos» (`Vehicles_Management.xls`) a gerencia@olast.co. El CMMS lo lee del correo a partir de las 8:15, registra el kilometraje de cada vehículo como lectura «GPS Ituran» y recalcula el preventivo (alarmas y OT automáticas). Si a las 12:00 no ha llegado, avisa a mantenimiento. También se puede subir a mano en *Flota → Plantilla Excel → Kilometraje GPS (Ituran)*.

**Nunca use la contraseña normal del correo.** Cree una *contraseña de aplicación* de Google:

1. Inicie sesión en el correo y abra **https://myaccount.google.com/security**.
2. Active la **Verificación en dos pasos** (si no lo está).
3. Abra **https://myaccount.google.com/apppasswords**, escriba el nombre «CMMS Ituran» y pulse **Crear**. Google muestra una clave de 16 letras: cópiela (no se vuelve a mostrar).
   - Si la página dice que la opción no está disponible, el administrador de Google Workspace de olast.co debe permitir las contraseñas de aplicación o la verificación en dos pasos.
4. En el servidor, en `deploy/.env`:

   ```
   ITURAN_MAIL_USER=gerencia@olast.co
   ITURAN_MAIL_PASSWORD=la clave de 16 letras, sin espacios
   ITURAN_MAIL_FROM=          (opcional: dirección desde la que llega el reporte de Ituran)
   ```

5. Aplique el cambio: `docker compose up -d` y revise `docker compose logs app | grep Ituran` (debe decir «Lectura del reporte de Ituran activa»). En la tarjeta de la app puede pulsar **Revisar el correo ahora** para probar.

El CMMS abre el buzón en **solo lectura**: no marca correos como leídos, no los mueve ni los borra, y solo descarga los mensajes que traen el adjunto del reporte. Aun así, la contraseña de aplicación da acceso al buzón completo; si prefiere limitarlo, cree un buzón aparte (p. ej. `reportes.ituran@olast.co`), haga que Ituran envíe ahí el reporte (o una regla de reenvío en gerencia) y use ese buzón en `ITURAN_MAIL_USER`. Para revocar el acceso en cualquier momento, borre la contraseña de aplicación en la misma página del paso 3.

## 9. Variantes

- **Servidor sin IP pública (solo red interna):** en `.env` use como `DOMAIN` el nombre interno o la IP (por ejemplo `cmms.olast.local`). Caddy usará un certificado propio y el navegador mostrará una advertencia la primera vez (se acepta una vez). Para acceso desde la calle sin abrir puertos, se puede añadir más adelante un túnel (Cloudflare Tunnel o una VPN).
- **El servidor ya tiene un sitio web en los puertos 80/443** (Apache, Nginx, IIS): no use el contenedor `caddy`; configure ese servidor web para reenviar `cmms.olast.co` a `http://127.0.0.1:10000` y, en `docker-compose.yml`, agregue al servicio `app` la línea `ports: ['127.0.0.1:10000:10000']`. Pídale el cambio a quien administra ese servidor web.
- **Fotos de avisos e inspecciones:** se guardan en el volumen `uploads`. No están dentro del respaldo de la base de datos; si son importantes, respalde también ese volumen (`docker run --rm -v cmms-olast_uploads:/d -v $PWD/backups:/b alpine tar czf /b/fotos-$(date +%F).tgz -C /d .`).

## 10. Problemas frecuentes

| Síntoma | Causa probable | Solución |
|---|---|---|
| El navegador no encuentra `cmms.olast.co` | El DNS aún no apunta al servidor | Revise el registro `A` del paso 3; espere y pruebe con `ping` |
| Error de certificado / «conexión no segura» | Puertos 80/443 cerrados en el firewall o en el router | Abra 80 y 443 (paso 4.3 y en el firewall de la red) y `docker compose restart caddy` |
| `docker compose up` falla con «Defina … en .env» | Falta un valor en `.env` | Complete el `.env` (paso 5) |
| La construcción se detiene sin terminar | Memoria insuficiente | Mínimo 2 GB de RAM; agregue memoria de intercambio (swap) de 2 GB |
| Ingreso dice «credenciales inválidas» después de restaurar | Las contraseñas son las del respaldo, no las de `.env` | Use las del entorno anterior o pida un restablecimiento |

## 11. Seguridad mínima

- Acceso SSH solo con llave (no con contraseña) y sin usuario `root`.
- Actualizaciones del sistema una vez al mes: `sudo apt update && sudo apt upgrade -y`.
- Contraseñas de los usuarios del CMMS personales; desactivar los usuarios de quien sale de la empresa.
- El `.env` y los respaldos contienen datos sensibles: acceso solo para el administrador del servidor.
