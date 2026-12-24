import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { prisma } from '../src/config/database.js';
import { AUDIT_ENTITY_TYPES } from '../src/core/audit/audit.constants.js';
import { HOUSEHOLD_ROLES as R } from '../src/modules/households/household.roles.js';
import { INVITATION_STATUS as S } from '../src/modules/members/member.policy.js';
import * as members from '../src/modules/members/member.service.js';
import * as households from '../src/modules/households/household.service.js';
import * as transactions from '../src/modules/transactions/transaction.service.js';

let owner,
  admin,
  editor,
  viewer,
  recipient,
  external,
  unverified,
  space,
  other,
  account,
  category,
  inviteId;
const suffix = Date.now();
const users = [];
const actor = (user, householdId = space.id) => ({
  userId: user.id,
  householdId,
  ipAddress: '127.0.0.1',
  userAgent: 'members-test',
});
const code = (expected) => (error) => error.code === expected;
const membership = (user) =>
  prisma.householdMember.findUnique({
    where: { householdId_userId: { householdId: space.id, userId: user.id } },
  });
const invite = async (user, role = R.EDITOR, inviter = owner) =>
  (await members.inviteMember(space.id, actor(inviter), { email: user.email, role })).invitation;

before(async () => {
  for (const name of [
    'owner',
    'admin',
    'editor',
    'viewer',
    'recipient',
    'external',
    'unverified',
  ]) {
    users.push(
      await prisma.user.create({
        data: {
          name,
          email: `member-${name}-${suffix}@test.local`,
          status: 1,
          passwordHash: 'TEST_ONLY_HASH',
          emailVerifiedAt: name === 'unverified' ? null : new Date(),
        },
      }),
    );
  }
  [owner, admin, editor, viewer, recipient, external, unverified] = users;
  space = await prisma.household.create({
    data: { name: 'Members main', currency: 'USD', createdBy: owner.id },
  });
  other = await prisma.household.create({
    data: { name: 'Members external', currency: 'USD', createdBy: external.id },
  });
  await prisma.householdMember.createMany({
    data: [
      ...[owner, admin, editor, viewer].map((user, i) => ({
        householdId: space.id,
        userId: user.id,
        role: i + 1,
      })),
      { householdId: other.id, userId: external.id, role: R.OWNER },
    ],
  });
  account = await prisma.account.create({
    data: { householdId: space.id, name: 'Cash', accountType: 2, currency: 'USD' },
  });
  category = await prisma.category.create({
    data: { householdId: space.id, name: 'Food', categoryType: 2 },
  });
});

after(async () => {
  await prisma.$executeRawUnsafe('ALTER TABLE "transactions" DISABLE TRIGGER USER');
  try {
    await prisma.household.deleteMany({
      where: { id: { in: [space?.id, other?.id].filter(Boolean) } },
    });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
  } finally {
    await prisma.$executeRawUnsafe('ALTER TABLE "transactions" ENABLE TRIGGER USER');
    await prisma.$disconnect();
  }
});

test('invitaciones concurrentes no duplican; solo el correo verificado puede aceptar una vez', async () => {
  const results = await Promise.allSettled([invite(recipient), invite(recipient)]);
  const success = results.filter((r) => r.status === 'fulfilled');
  assert.equal(success.length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'INVITATION_PENDING');
  inviteId = success[0].value.id;
  assert.equal(await membership(recipient), null);
  assert.equal((await members.listIncoming(recipient.id))[0].id, inviteId.toString());
  assert.equal((await members.listIncoming(external.id)).length, 0);
  await assert.rejects(
    members.respondToInvitation(inviteId, actor(external, other.id), true),
    code('INVITATION_NOT_FOUND'),
  );
  await assert.rejects(members.listIncoming(unverified.id), code('VERIFIED_EMAIL_REQUIRED'));
  const accepted = await Promise.allSettled([
    members.respondToInvitation(inviteId, actor(recipient, null), true),
    members.respondToInvitation(inviteId, actor(recipient, null), true),
  ]);
  assert.equal(accepted.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await membership(recipient)).role, R.EDITOR);
  assert.equal(
    (await prisma.householdInvitation.findUnique({ where: { id: inviteId } })).status,
    S.ACCEPTED,
  );
  assert.equal(
    await prisma.auditLog.count({
      where: {
        householdId: space.id,
        entityType: AUDIT_ENTITY_TYPES.HOUSEHOLD_MEMBER,
        entityId: recipient.id,
      },
    }),
    1,
  );
  assert.equal((await members.listIncoming(recipient.id)).length, 0);
});

test('roles, aislamiento y protección de propiedad se revalidan en transacciones', async () => {
  await assert.rejects(members.listMembers(space.id, external.id), code('DENIED'));
  await assert.rejects(
    members.inviteMember(space.id, actor(viewer), { email: external.email, role: R.VIEWER }),
    code('DENIED'),
  );
  await assert.rejects(invite(external, R.ADMIN, admin), code('DENIED'));
  await assert.rejects(invite(external, R.OWNER), code('DENIED'));
  await assert.rejects(
    members.changeMember(space.id, owner.id, actor(admin), R.VIEWER),
    code('DENIED'),
  );
  await assert.rejects(members.changeMember(space.id, admin.id, actor(admin)), code('DENIED'));
  await assert.rejects(
    members.changeMember(space.id, viewer.id, actor(admin), R.ADMIN),
    code('DENIED'),
  );
  await assert.rejects(
    members.changeMember(space.id, external.id, actor(owner)),
    code('MEMBER_NOT_FOUND'),
  );
  await assert.rejects(members.leaveHousehold(space.id, actor(owner)), code('DENIED'));
  await assert.rejects(
    members.transferOwnership(space.id, viewer.id, actor(admin)),
    code('DENIED'),
  );
  await assert.rejects(
    households.updateHousehold(
      viewer.id,
      space.id,
      { name: 'Denied', currency: 'USD' },
      actor(viewer),
    ),
    code('HOUSEHOLD_UPDATE_DENIED'),
  );
  const list = await members.listMembers(space.id, viewer.id);
  assert.ok(list.members.every((member) => member.email === null && !member.canManage));
  await members.changeMember(space.id, recipient.id, actor(admin), R.VIEWER);
  assert.equal((await membership(recipient)).role, R.VIEWER);
});

test('revocación, rechazo, caducidad, revocación al cambiar emisor y nuevo envío', async () => {
  const emailBound = await invite(unverified, R.VIEWER, admin);
  await assert.rejects(
    members.respondToInvitation(emailBound.id, actor(unverified, null), true),
    code('VERIFIED_EMAIL_REQUIRED'),
  );
  await members.revokeInvitation(space.id, emailBound.id, actor(admin));
  assert.equal(
    (await prisma.householdInvitation.findUnique({ where: { id: emailBound.id } })).status,
    S.REVOKED,
  );
  const first = await invite(external, R.EDITOR, admin);
  await assert.rejects(
    members.revokeInvitation(other.id, first.id, actor(external, other.id)),
    code('INVITATION_NOT_FOUND'),
  );
  await members.respondToInvitation(first.id, actor(external, null), false);
  assert.equal(
    (await prisma.householdInvitation.findUnique({ where: { id: first.id } })).status,
    S.DECLINED,
  );
  assert.equal(await membership(external), null);
  const expired = await invite(external);
  await prisma.householdInvitation.update({
    where: { id: expired.id },
    data: { createdAt: new Date('2020-01-01'), expiresAt: new Date('2020-01-02') },
  });
  await assert.rejects(
    members.respondToInvitation(expired.id, actor(external, null), true),
    code('INVITATION_NOT_FOUND'),
  );
  const replacement = await invite(external, R.EDITOR, admin);
  assert.notEqual(replacement.id, expired.id);
  assert.equal(
    (await prisma.householdInvitation.findUnique({ where: { id: expired.id } })).status,
    S.EXPIRED,
  );
  await members.changeMember(space.id, admin.id, actor(owner), R.EDITOR);
  assert.equal(
    (await prisma.householdInvitation.findUnique({ where: { id: replacement.id } })).status,
    S.REVOKED,
  );
  await assert.rejects(
    members.respondToInvitation(replacement.id, actor(external, null), true),
    code('INVITATION_NOT_FOUND'),
  );
  await members.changeMember(space.id, admin.id, actor(owner), R.ADMIN);
});

test('retirar un integrante conserva autoría histórica y permite editar el movimiento', async () => {
  const input = {
    householdId: space.id,
    accountId: account.id,
    categoryId: category.id,
    createdBy: editor.id,
    transactionType: 2,
    amount: '10.00',
    transactionDate: new Date('2026-12-23'),
    description: 'Histórico',
  };
  const row = await prisma.transaction.create({ data: input });
  await members.changeMember(space.id, editor.id, actor(owner));
  assert.equal(await membership(editor), null);
  const edited = await transactions.updateTransaction(
    space.id,
    row.id,
    {
      accountId: account.id,
      categoryId: category.id,
      transactionType: 2,
      amount: '11.00',
      description: 'Histórico ajustado',
      transactionDate: input.transactionDate,
      notes: null,
    },
    actor(owner),
  );
  assert.equal(edited.description, 'Histórico ajustado');
  const stored = await prisma.transaction.findUnique({ where: { id: row.id } });
  assert.equal(stored.createdBy, editor.id);
  await assert.rejects(prisma.transaction.create({ data: input }));
  await assert.rejects(
    prisma.transaction.update({ where: { id: row.id }, data: { createdBy: external.id } }),
  );
});

test('transferencia concurrente conserva un propietario y los no propietarios pueden salir', async () => {
  const results = await Promise.allSettled([
    members.transferOwnership(space.id, admin.id, actor(owner)),
    members.transferOwnership(space.id, viewer.id, actor(owner)),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const owners = await prisma.householdMember.findMany({
    where: { householdId: space.id, role: R.OWNER },
  });
  assert.equal(owners.length, 1);
  assert.equal((await membership(owner)).role, R.ADMIN);
  assert.equal(
    (await prisma.household.findUnique({ where: { id: space.id } })).createdBy,
    owner.id,
  );
  const newOwner = users.find((user) => user.id === owners[0].userId);
  await assert.rejects(members.leaveHousehold(space.id, actor(newOwner)), code('DENIED'));
  await members.leaveHousehold(space.id, actor(recipient));
  assert.equal(await membership(recipient), null);
  assert.equal(await prisma.transaction.count({ where: { householdId: space.id } }), 1);
});
