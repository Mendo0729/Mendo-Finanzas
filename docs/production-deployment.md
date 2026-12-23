# Producción: Docker, respaldo y recuperación

## Diseño

El directorio `deploy/` incluye una imagen web sin dependencias de desarrollo, una imagen exclusiva para migraciones, un Compose de producción y herramientas Linux para respaldo y verificación. Esto no sustituye el Compose de desarrollo. Tampoco sobrescribe los archivos locales `Dockerfile`, `.dockerignore` y `compose.prod.yml` del servidor existente.

- Node.js 22 Bookworm slim, paquetes instalados con `npm ci` a partir del lockfile.
- PostgreSQL 17, volumen externo obligatorio y red de base de datos interna; no hay puertos publicados al host.
- La aplicación utiliza un usuario no root, sistema de archivos de solo lectura, capacidades eliminadas y un `tmpfs` limitado.
- La red externa `proxy` conecta únicamente la aplicación al proxy inverso. El proxy debe terminar TLS, sobrescribir las cabeceras `X-Forwarded-*` recibidas del cliente y no publicar directamente el puerto 3000. La aplicación confía en un salto de proxy.
- Los logs JSON de cada contenedor rotan a 10 MiB, tres archivos. La ruta `/health` comprueba la conexión a PostgreSQL. Un estado unhealthy no provoca por sí solo un reinicio en Docker Compose.
- La migración se ejecuta explícitamente mediante el servicio `migrate`. No ejecutar el seed en producción.
- No se utilizan registros de imágenes ni despliegues automáticos; CI solo prueba recursos aislados.

Las etiquetas mayores de las bases de imagen son actualizables; para una reproducción exacta se debe anotar y conservar el ID/digest de las imágenes verificadas. El Compose admite `POSTGRES_IMAGE` para conservar el digest de PostgreSQL existente. No mezclar una actualización mayor de PostgreSQL con la aplicación.

## 1. Inventario previo (solo lectura)

En un checkout de la versión candidata, ejecutar:

```bash
bash deploy/scripts/preflight.sh
```

El script muestra el proyecto Compose, volumen de PostgreSQL, red del proxy, versiones e identificadores de imagen. **No imprime variables de entorno ni modifica contenedores.** Se detiene si el almacenamiento no es un volumen nombrado en `/var/lib/postgresql/data`, si `PGDATA` es distinto o si los servicios no pertenecen al mismo proyecto. No usar el nuevo Compose si la topología real es distinta: ajustar primero la plantilla.

En el servidor Mendo1029, la instalación conocida utiliza los servicios `app` y `postgres`, los contenedores `mendo-finanzas-app` y `mendo-finanzas-db` y PostgreSQL 17. La información del volumen y proyecto debe obtenerse del inventario real, nunca adivinarse.

## 2. Variables y secretos fuera del repositorio

Crear un directorio privado para la configuración, copiar `deploy/production.env.example` a un archivo fuera del repositorio y aplicar modo 600. Rellenar **localmente** los valores existentes; no enviar el contenido por chat, correo ni commits.

Ejemplo de ubicación: `/srv/containers/config/mendo-finanzas/production.env`.

- `COMPOSE_PROJECT_NAME`, `POSTGRES_VOLUME_NAME` y `PROXY_NETWORK_NAME`: exactamente los obtenidos del inventario.
- `APP_IMAGE_TAG`: identificador único del commit aprobado.
- `POSTGRES_IMAGE`: preferiblemente el digest de PostgreSQL 17 usado actualmente.
- `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` y `DATABASE_URL`: mismos valores de la instalación actual; en la nueva red, el nombre DNS del servicio es `postgres`. Codificar caracteres especiales de la contraseña en la URL.
- `APP_URL`: URL HTTPS real.
- **Conservar `SESSION_SECRET` y `MFA_ENCRYPTION_KEY`**. Rotar la segunda sin migrar los secretos TOTP cifrados puede impedir el acceso a los usuarios con MFA.
- Conservar la configuración de Resend y el remitente verificado.

El volumen externo evita que Compose cree uno nuevo si el nombre especificado no existe. No garantiza que un nombre existente sea el correcto: contrastarlo siempre con la instalación en ejecución.

Validar sin imprimir la configuración resuelta:

```bash
docker compose --env-file /srv/containers/config/mendo-finanzas/production.env \
  -f deploy/compose.production.yml config --quiet
```

No ejecutar `docker compose config` sin `--quiet` al compartir diagnósticos: puede mostrar credenciales.

## 3. Respaldos lógicos

El script funciona también con el PostgreSQL actual, sin adoptar el nuevo Compose:

```bash
export BACKUP_DIR=/srv/containers/backups/mendo-finanzas
export DB_CONTAINER_NAME=mendo-finanzas-db
export BACKUP_DB_NAME=mendo_finanzas
export BACKUP_RETENTION_DAYS=30
bash deploy/scripts/backup.sh
```

Crear el directorio privado como el usuario que operará los respaldos (modo 700) y asegurar capacidad suficiente. Cada ejecución usa `pg_dump --format=custom`, comprueba la lista del archivo, genera SHA-256 y publica un conjunto atómico `sharedwallet-YYYYMMDDTHHMMSSZ-...`. Un bloqueo `flock` evita ejecuciones simultáneas. El respaldo fallido no publica archivos parciales ni activa la retención. La retención elimina únicamente conjuntos reconocibles con más de 30 días según la edad del directorio, después de una copia nueva exitosa.

El respaldo incluye la base de datos, no roles globales, configuración del host ni secretos externos. Debido a que contiene datos personales, contraseñas hasheadas y secretos MFA cifrados, mantener permisos restrictivos; copiar a almacenamiento externo cifrado con acceso limitado. Preservar las claves de cifrado y la configuración de correo en un almacén de secretos separado. SHA-256 detecta corrupción accidental, no cifra ni autentica frente a un atacante con acceso de escritura.

### Programar en el servidor

Una vez validado el respaldo manual, agregar al crontab del usuario que ya tiene acceso a Docker. Ejemplo diario a las 02:00, **hora del servidor** (verificar `timedatectl` y usar America/Panama o ajustar el horario):

```cron
0 2 * * * BACKUP_DIR=/srv/containers/backups/mendo-finanzas BACKUP_DB_NAME=mendo_finanzas BACKUP_RETENTION_DAYS=30 /bin/bash /srv/containers/apps/mendo-finanzas/deploy/scripts/backup.sh
```

La salida y el código de retorno pueden integrarse con correo de cron o monitoreo del servidor. No asumir que hay correo local configurado. Comprobar periódicamente el estado:

```bash
BACKUP_DIR=/srv/containers/backups/mendo-finanzas \
  MAX_BACKUP_AGE_HOURS=26 bash deploy/scripts/backup-status.sh
```

Este comando devuelve un código distinto de cero si no hay copia completa, está vencida o falla su checksum. Configurar el monitoreo para alertar ante un error. Con respaldo diario y exitoso, el RPO lógico puede aproximarse a 24 horas; no hay recuperación a un punto exacto del tiempo (PITR) ni copia fuera del servidor configurada automáticamente.

## 4. Ensayo de restauración aislado

Ejecutar con un conjunto de respaldo concreto; usar `postgres:17-alpine` ya presente o indicar el digest local exacto mediante `RESTORE_POSTGRES_IMAGE`.

```bash
bash deploy/scripts/verify-restore.sh /srv/containers/backups/mendo-finanzas/sharedwallet-YYYYMMDDTHHMMSSZ-XXXXXXXX
```

Verifica el SHA-256 antes de iniciar PostgreSQL, crea un contenedor nuevo sin red, ejecuta `pg_restore --single-transaction --exit-on-error` y comprueba las tablas de la aplicación y conteos básicos. El contenedor y sus volúmenes anónimos se eliminan al finalizar; no se conecta a producción. El ensayo requiere espacio libre adicional para la base restaurada. Repetir después de cambios de esquema y periódicamente.

## 5. Actualización controlada (requiere aprobación y ventana)

No ejecutar los siguientes pasos hasta confirmar el backup, la topología y el commit aprobado. La primera adopción recrea el contenedor PostgreSQL para aplicar la nueva red; habrá una interrupción. El volumen persistente debe conservarse.

1. Mantener una copia privada de los archivos productivos originales y registrar los IDs de las imágenes y el commit vigente. Etiquetar la imagen web anterior con un nombre de rollback para evitar perderla; conservar el Compose original.
2. Trabajar con un checkout del commit aprobado; no borrar ni sustituir los archivos locales. Validar el inventario y la configuración nueva.
3. Construir previamente las imágenes sin cambiar los contenedores actuales:

   ```bash
   dc=(docker compose --env-file /srv/containers/config/mendo-finanzas/production.env -f deploy/compose.production.yml)
   "${dc[@]}" build app migrate
   ```

4. En la ventana, retirar el tráfico en Nginx Proxy Manager y detener la aplicación antigua con su Compose original. Verificar que no haya otros clientes escribiendo en PostgreSQL. Crear **un respaldo nuevo** y completar la verificación aislada. Si falla, no continuar.
5. Aplicar el Compose nuevo con el proyecto y volumen existentes. No usar `down -v`, `docker volume rm` ni `db:reset` en producción:

   ```bash
   "${dc[@]}" up -d --wait --wait-timeout 120 postgres
   "${dc[@]}" run --rm --no-deps migrate
   "${dc[@]}" run --rm --no-deps migrate ./node_modules/.bin/prisma migrate status
   "${dc[@]}" up -d --no-deps --wait --wait-timeout 120 app
   "${dc[@]}" ps
   ```

   Si cualquier comando falla, detener el procedimiento y mantener el tráfico retirado. No ejecutar repetidamente una migración fallida sin revisar su estado. No aplicar el seed.

6. Validar `/health`, login, MFA, correo real, movimientos, presupuestos y saldos. Confirmar HTTPS y cabeceras del proxy, y que los logs del proxy no incluyan parámetros de consulta de enlaces de verificación y restablecimiento. Rehabilitar el tráfico solo tras comprobar todo.

## 6. Rollback y recuperación real

- Si falla únicamente la imagen web y se ha confirmado compatibilidad con el esquema migrado, restaurar la imagen y configuración anteriores sin tocar PostgreSQL. No asumir que toda migración es reversible.
- Si falla la base de datos o la migración, mantener tráfico retirado. Ejecutar primero el ensayo aislado sobre la copia previa; no ejecutar `pg_restore --clean` sobre una base activa.
- Para una recuperación duradera, preparar **un volumen nuevo** con nombre único y un PostgreSQL 17 temporal sin red pública, con el usuario y base correctos y la contraseña suministrada mediante un archivo privado. Inicializar esa base vacía, comprobar SHA-256 y restaurar el archivo con `pg_restore --single-transaction --exit-on-error --no-owner --no-privileges`. Consultar los conteos críticos y verificar el estado de las migraciones. Si se utiliza el usuario/bootstrap original, revisar permisos; los roles globales no forman parte del dump.
- Tras comprobar la recuperación, detener el PostgreSQL temporal, conservar el volumen original intacto y preparar un **cambio controlado de volumen** usando el nuevo nombre externo y la misma configuración de secretos. Verificar la compatibilidad de la versión de aplicación con ese esquema. Repetir las validaciones de aplicación antes de abrir tráfico. No eliminar el volumen original hasta que el propietario apruebe explícitamente su retiro.

Una restauración previa al incidente puede perder las escrituras posteriores a esa copia. No automatizar una restauración destructiva ni un cambio de volumen productivo. Si el backup no es verificable, conservar la base existente y diagnosticar antes de tomar cualquier otra acción.

## CI

El workflow ejecuta también `deploy/scripts/ci-smoke.sh` en un runner desechable: construye ambas imágenes, valida Compose, aplica dos veces las migraciones, comprueba el usuario no root y el healthcheck, crea una fila de prueba, respalda, restaura en un contenedor sin red, verifica datos y rechaza una copia corrupta. No utiliza credenciales ni datos de producción.
