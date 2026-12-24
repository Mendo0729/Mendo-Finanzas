import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOUSEHOLD_ROLES as R } from '../../src/modules/households/household.roles.js';
import {
  assignableRoles,
  canManageRole,
  canTransferOwnership,
} from '../../src/modules/members/member.policy.js';
import {
  inviteSchema,
  memberIdSchema,
  memberRoleSchema,
  confirmSchema,
} from '../../src/modules/members/member.schemas.js';

test('solo propietario puede administrar administradores; nadie asigna propiedad por un cambio ordinario', () => {
  assert.deepEqual(assignableRoles(R.OWNER), [R.ADMIN, R.EDITOR, R.VIEWER]);
  assert.deepEqual(assignableRoles(R.ADMIN), [R.EDITOR, R.VIEWER]);
  for (const role of Object.values(R)) assert.equal(canManageRole(role, R.OWNER), false);
  assert.deepEqual(assignableRoles(R.EDITOR), []);
  assert.deepEqual(assignableRoles(R.VIEWER), []);
  assert.equal(canTransferOwnership(R.OWNER, R.ADMIN), true);
  assert.equal(canTransferOwnership(R.ADMIN, R.EDITOR), false);
  assert.equal(canTransferOwnership(R.OWNER, R.OWNER), false);
});

test('valida correo, roles, IDs y confirmación sin confiar en datos de espacio enviados', () => {
  assert.deepEqual(
    inviteSchema.parse({ email: ' Test@Example.com ', role: '4', householdId: '555' }),
    { email: 'test@example.com', role: R.VIEWER },
  );
  for (const role of ['1', '0', '5', '2.0', 2, ['2']]) {
    assert.throws(() => memberRoleSchema.parse({ role }));
  }
  assert.throws(() => inviteSchema.parse({ email: 'bad', role: '3' }));
  assert.deepEqual(memberIdSchema.parse({ userId: '9223372036854775807' }), {
    userId: 9223372036854775807n,
  });
  for (const userId of ['0', '9223372036854775808', '-1', 'foo']) {
    assert.throws(() => memberIdSchema.parse({ userId }));
  }
  assert.throws(() => confirmSchema.parse({}));
  assert.deepEqual(confirmSchema.parse({ confirm: 'yes' }), {});
});
