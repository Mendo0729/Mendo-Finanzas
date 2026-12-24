# Integrantes e invitaciones

El módulo `/members` permite a los miembros consultar los integrantes del espacio activo. El propietario administra todos los roles excepto otro propietario; un administrador solo puede administrar editores y lectores. No se permite cambiar el rol propio ni retirar al propietario mediante las acciones ordinarias. Los editores y lectores solo consultan nombres y roles, sin exponer los correos de otros integrantes.

## Invitaciones

1. El propietario o administrador registra el correo del destinatario y un rol permitido.
2. La invitación se guarda pendiente, expira en siete días y puede revocarse. No se envía correo automáticamente: comparte con la persona la dirección de SharedWallet e indícale que abra **Mis invitaciones**.
3. El invitado inicia sesión (o se registra y verifica ese mismo correo), visita `/members/invitations` y acepta o rechaza. La aceptación crea la membresía en una transacción y redirige al selector de espacios, sin cambiar por sorpresa el espacio activo.
4. El correo debe coincidir con el de una cuenta activa y verificada; no hay tokens de invitación transferibles ni acceso a datos financieros antes de aceptar.
5. No se duplican invitaciones pendientes: la base de datos aplica un índice único parcial. Se pueden reemplazar invitaciones vencidas, rechazadas o revocadas. Se limitan a 50 pendientes por espacio y 20 solicitudes de invitación por hora y usuario.

El retiro o cambio de rol de un emisor revoca sus invitaciones pendientes, evitando que un permiso anterior otorgue accesos después de una revocación. Las invitaciones también comprueban la autoridad vigente del emisor al aceptarse.

## Roles y propiedad

- Propietario: puede invitar, promover y retirar administradores, editores o lectores.
- Administrador: puede invitar, editar y retirar editores o lectores.
- Editor: puede editar las finanzas, no administrar integrantes.
- Solo lectura: consulta sin modificaciones.
- Cualquier integrante excepto el propietario puede abandonar el espacio. El propietario puede transferir la propiedad a otro integrante activo y verificado mediante confirmación explícita; queda como administrador. El creador histórico del espacio no cambia.
- Cambios de integrantes, aceptación, revocación y transferencia de propiedad se serializan mediante un bloqueo de la fila del espacio. Se comprueban los roles nuevamente dentro de la transacción. La auditoría se confirma o revierte con cada operación.
- La membresía se comprueba en cada solicitud; un cambio de rol afecta a sesiones ya existentes en la solicitud siguiente y un retiro invalida su selección.

La octava migración crea `household_invitations` y ajusta la validación de autoría de movimientos: se exige membresía al insertar o cambiar creador/espacio, pero no para corregir un movimiento histórico cuyo creador ya no forma parte del espacio. No se reescriben ni borran transacciones ni membresías existentes. El historial de integrantes queda en auditoría, y el historial financiero conserva su autor original. No hay eliminación de espacios en esta fase.

Las pruebas cubren permisos, aislamiento, intentos concurrentes, expiración, retiro, transferencia de propiedad y preservación del historial.
