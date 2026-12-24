# Autenticación y sesiones

## Flujo implementado

Mendo Finanzas permite registrar usuarios, iniciar sesión y cerrar sesión mediante formularios HTML. Las rutas públicas están bajo `/auth`.

- `GET /auth/register` y `POST /auth/register`.
- `GET /auth/login` y `POST /auth/login`.
- `GET /` redirige al inicio de sesión si no hay una sesión autenticada; conserva el panel financiero (o la selección de espacio) si ya existe una sesión válida.
- `POST /auth/logout`.

Después de un registro o login correcto, el identificador de sesión se regenera para impedir fijación de sesión. La sesión almacena únicamente identificadores y marcas de tiempo mínimas: `userId`, `authenticatedAt` y, después de una selección válida, `householdId` y `householdSelectedAt`. Nunca se guarda el usuario, la membresía, el rol, los permisos ni la contraseña completa.

## Contraseñas

Las contraseñas se procesan con Argon2id usando 19 MiB de memoria, dos iteraciones, un hilo y una salida de 32 bytes. Los formularios aceptan contraseñas de 12 a 128 caracteres y permiten frases largas sin imponer reglas de composición arbitrarias.

Los mensajes de login son genéricos para no confirmar si una dirección de correo existe. Cuando el correo no existe, se ejecuta una verificación Argon2id contra un hash ficticio para reducir diferencias de tiempo observables.

## Sesiones PostgreSQL

`express-session` utiliza `PrismaSessionStore`, que persiste los datos en la tabla `sessions` ya definida en Prisma.

Configuración principal:

- Cookie `mendo.sid`.
- `HttpOnly` habilitado.
- `SameSite=Lax`.
- `Secure` en producción.
- Duración máxima de siete días con renovación durante la actividad.
- `saveUninitialized=false` y `resave=false`.

`SESSION_SECRET` es obligatorio, debe tener al menos 32 caracteres y nunca debe almacenarse en el repositorio.

El `householdId` guardado en sesión no concede acceso por sí mismo. `loadHouseholdContext` vuelve a consultar la membresía en PostgreSQL durante cada solicitud y elimina selecciones inválidas o ajenas.

## CSRF

Cada formulario de autenticación y selección de espacio recibe un token aleatorio asociado a la sesión. Los métodos que modifican estado verifican `_csrf` antes de ejecutar validaciones o trabajo criptográfico. Un token ausente o inválido devuelve HTTP 403.

## Rate limiting

- Login: cinco intentos por combinación de IP y correo cada 15 minutos.
- Registro: tres intentos por IP cada hora.

Los límites se almacenan en PostgreSQL y son compartidos entre instancias.

## Datos de desarrollo

El usuario `demo@mendofinanzas.local` creado por el seed conserva datos financieros de demostración, pero su contraseña histórica no es un hash válido. Para probar autenticación se debe registrar un usuario nuevo desde `/auth/register`.

## Refuerzo de seguridad

- El inicio de configuración MFA requiere POST con CSRF, contraseña actual y un límite de intentos. La configuración pendiente caduca a los 10 minutos. Recargar GET no genera un secreto nuevo.
- El contador TOTP consumido se conserva en PostgreSQL. Una actualización condicional impide consumirlo dos veces, incluso con solicitudes concurrentes. Tras activar MFA, espera al siguiente código antes de usarlo para iniciar sesión.
- El proceso limpia sesiones vencidas al iniciar y cada hora, sin eliminar las que aún están vigentes.
- El cambio de contraseña exige la contraseña actual. El restablecimiento usa enlaces aleatorios de un solo uso, almacenados como hash SHA-256, con vigencia de 30 minutos y envío mediante Resend. No cambia la configuración MFA.
- Ambos incrementan `sessionVersion`, invalidando sesiones existentes y desafíos MFA pendientes. Los usuarios deben volver a iniciar sesión.
- Los endpoints de recuperación están limitados por IP y correo; la respuesta visible es genérica. La entrega de correo es síncrona, por lo que aún pueden existir diferencias de latencia observables.
- En producción, configura el proxy para no registrar parámetros de consulta de las rutas de recuperación/verificación. La aplicación no registra el token de restablecimiento y la página usa `Referrer-Policy: no-referrer` y `Cache-Control: no-store`.
- El formulario de alta de movimientos genera un UUID por operación. Una restricción única por espacio, creador y UUID evita registrar dos veces el mismo envío. Movimientos iguales con UUID diferentes son legítimos.

La migración aditiva agrega columnas e índice; no cambia importes ni elimina registros históricos. El proveedor real de correo y el proxy se deben validar en el entorno de prueba antes de desplegar.
