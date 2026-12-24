# Transferencias entre cuentas

SharedWallet registra traslados realizados fuera de la aplicación; no inicia pagos ni órdenes bancarias.

- Las dos cuentas deben estar activas, ser diferentes, pertenecer al espacio seleccionado y utilizar su moneda base.
- El importe usa Decimal(14,2), positivo y con hasta dos decimales. La fecha es civil de Panamá; las fechas futuras pueden registrarse, pero no afectan el saldo actual hasta ese día.
- Cada transferencia genera una salida (tipo 3) y una entrada (tipo 4), de igual monto y fecha, con un UUID común en `transferGroupId`, sin categoría. La creación y la auditoría de ambas filas se confirman en una única transacción SQL.
- El formulario utiliza una clave idempotente que comparte el espacio de claves del alta de movimientos. Una repetición idéntica devuelve la transferencia anterior, mientras que reutilizar la clave con datos distintos devuelve un conflicto.
- Una transferencia registrada no permite editar una sola de sus filas. Para corregirla, se anula la pareja y se registra una nueva. La anulación establece el mismo `deletedAt` y estado anulado para ambas filas, registra auditoría y conserva el historial. Repetirla no genera auditorías duplicadas.
- Los ingresos, gastos, gráficos y presupuestos excluyen las transferencias. El saldo de cada cuenta se calcula a partir de su saldo inicial y operaciones confirmadas no anuladas hasta el día civil actual; no se guarda un saldo redundante. El saldo total del espacio no cambia por una transferencia interna.
- El registro contable permite saldos negativos, igual que los movimientos de ingresos/gastos existentes; no valida disponibilidad bancaria, límites de tarjeta ni sobregiros.
- Los usuarios con permiso `transactions:view` consultan el historial y detalle. El permiso `transactions:manage` permite crear y anular. Las escrituras requieren CSRF. No se admiten transferencias entre espacios ni cambio de divisas.

La séptima migración refuerza la restricción diferida existente de equivalencia de la pareja para exigir su moneda base. No reescribe datos históricos; la moneda se comprueba cuando se crea o modifica una pareja activa. Una transferencia histórica anulada conserva sus registros.

Rutas: `GET /transfers`, `GET /transfers/new`, `POST /transfers`, `GET /transfers/:transferGroupId` y `POST /transfers/:transferGroupId/void`.
