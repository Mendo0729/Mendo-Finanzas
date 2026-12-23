import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { generateTotp, matchTotpCounter } from '../../src/core/security/mfa.js';
import { createTransactionSchema } from '../../src/modules/transactions/transaction.schemas.js';
import { resetPasswordSchema, changePasswordSchema } from '../../src/modules/auth/auth.schemas.js';

test('TOTP obtiene el contador de la ventana coincidente', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const now = 1700000010000;
  assert.equal(
    matchTotpCounter(secret, generateTotp(secret, now), now),
    BigInt(Math.floor(now / 30000)),
  );
  assert.equal(
    matchTotpCounter(secret, generateTotp(secret, now - 30000), now),
    BigInt(Math.floor(now / 30000) - 1),
  );
  assert.equal(matchTotpCounter(secret, 'invalid', now), null);
});

test('el formulario de creación exige una clave de idempotencia UUID', () => {
  const input = {
    transactionType: '2',
    accountId: '1',
    categoryId: '2',
    description: 'Prueba',
    amount: '1',
    transactionDate: '2026-12-23',
  };
  assert.throws(() => createTransactionSchema.parse(input));
  const key = randomUUID();
  assert.equal(
    createTransactionSchema.parse({ ...input, idempotencyKey: key }).idempotencyKey,
    key,
  );
});

test('las contraseñas nuevas se validan y exigen confirmación', () => {
  const password = 'test-password-long';
  const token = 'x'.repeat(43);
  assert.throws(() =>
    resetPasswordSchema.parse({ token, password, passwordConfirmation: 'different' }),
  );
  assert.throws(() => changePasswordSchema.parse({ password, passwordConfirmation: password }));
  assert.equal(
    resetPasswordSchema.parse({ token, password, passwordConfirmation: password }).password,
    password,
  );
});
