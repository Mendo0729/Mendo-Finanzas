import { prisma } from '../../config/database.js';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from '../../core/audit/audit.constants.js';
import {
  HOUSEHOLD_PERMISSIONS,
  HOUSEHOLD_ROLES,
  roleHasPermission,
} from '../households/household.roles.js';
import {
  INVITATION_STATUS as STATUS,
  INVITATION_TTL_MS,
  MAX_PENDING_INVITATIONS,
  canManageRole,
  canTransferOwnership,
} from './member.policy.js';

const { OWNER, ADMIN } = HOUSEHOLD_ROLES;
const memberKey = (householdId, userId) => ({ householdId_userId: { householdId, userId } });
const memberSelect = {
  userId: true,
  role: true,
  joinedAt: true,
  user: { select: { name: true, email: true, status: true, emailVerifiedAt: true } },
};
const invitationSelect = {
  id: true,
  householdId: true,
  invitedBy: true,
  email: true,
  role: true,
  expiresAt: true,
  createdAt: true,
};
const fail = (error) => ({ error });

async function lockHousehold(db, householdId) {
  const rows = await db.$queryRaw`SELECT id FROM households WHERE id = ${householdId} FOR UPDATE`;
  return rows.length === 1;
}

async function actorRole(db, householdId, userId) {
  const member = await db.householdMember.findUnique({
    where: memberKey(householdId, userId),
    select: { role: true },
  });
  return member?.role;
}

async function verifiedUser(db, userId) {
  return db.user.findFirst({
    where: { id: userId, status: 1, emailVerifiedAt: { not: null } },
    select: { id: true, email: true },
  });
}

async function audit(db, actor, householdId, entityType, entityId, action, metadata) {
  await db.auditLog.create({
    data: { ...actor, householdId, action, entityType, entityId, metadata },
  });
}

function pending(householdId, now) {
  return { householdId, status: STATUS.PENDING, expiresAt: { gt: now } };
}

async function revokeIssued(db, householdId, userIds, now) {
  const result = await db.householdInvitation.updateMany({
    where: { householdId, status: STATUS.PENDING, invitedBy: { in: userIds } },
    data: { status: STATUS.REVOKED, resolvedAt: now },
  });
  return result.count;
}

export function listMembers(householdId, userId) {
  return prisma.$transaction(
    async (db) => {
      const role = await actorRole(db, householdId, userId);
      if (!roleHasPermission(role, HOUSEHOLD_PERMISSIONS.MEMBERS_VIEW)) return fail('DENIED');
      const manage = roleHasPermission(role, HOUSEHOLD_PERMISSIONS.MEMBERS_MANAGE);
      const members = await db.householdMember.findMany({
        where: { householdId },
        select: memberSelect,
        orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }, { userId: 'asc' }],
      });
      const invitations = manage
        ? await db.householdInvitation.findMany({
            where: pending(householdId, new Date()),
            select: invitationSelect,
            orderBy: { createdAt: 'desc' },
          })
        : [];
      return { role, members, invitations };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

export function inviteMember(householdId, actor, input) {
  return prisma.$transaction(async (db) => {
    if (!(await lockHousehold(db, householdId))) return fail('DENIED');
    const role = await actorRole(db, householdId, actor.userId);
    if (!canManageRole(role, input.role)) return fail('DENIED');
    const now = new Date();
    const existingMember = await db.householdMember.findFirst({
      where: { householdId, user: { email: input.email } },
      select: { userId: true },
    });
    if (existingMember) return fail('ALREADY_MEMBER');
    const current = await db.householdInvitation.findFirst({
      where: { ...pending(householdId, now), email: input.email },
      select: { id: true },
    });
    if (current) return fail('INVITATION_PENDING');
    if (
      (await db.householdInvitation.count({ where: pending(householdId, now) })) >=
      MAX_PENDING_INVITATIONS
    ) {
      return fail('INVITATION_LIMIT');
    }
    await db.householdInvitation.updateMany({
      where: { householdId, email: input.email, status: STATUS.PENDING, expiresAt: { lte: now } },
      data: { status: STATUS.EXPIRED, resolvedAt: now },
    });
    const invitation = await db.householdInvitation.create({
      data: {
        householdId,
        invitedBy: actor.userId,
        email: input.email,
        role: input.role,
        expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        createdAt: now,
      },
      select: invitationSelect,
    });
    await audit(
      db,
      actor,
      householdId,
      AUDIT_ENTITY_TYPES.HOUSEHOLD_INVITATION,
      invitation.id,
      AUDIT_ACTIONS.CREATE,
      { role: invitation.role, expiresAt: invitation.expiresAt.toISOString() },
    );
    return { invitation };
  });
}

export function revokeInvitation(householdId, invitationId, actor) {
  return prisma.$transaction(async (db) => {
    if (!(await lockHousehold(db, householdId))) return fail('DENIED');
    const role = await actorRole(db, householdId, actor.userId);
    if (!roleHasPermission(role, HOUSEHOLD_PERMISSIONS.MEMBERS_MANAGE)) return fail('DENIED');
    const now = new Date();
    const invitation = await db.householdInvitation.findFirst({
      where: { ...pending(householdId, now), id: invitationId },
      select: invitationSelect,
    });
    if (!invitation) return fail('INVITATION_NOT_FOUND');
    if (!canManageRole(role, invitation.role)) return fail('DENIED');
    await db.householdInvitation.update({
      where: { id: invitationId },
      data: { status: STATUS.REVOKED, resolvedAt: now },
    });
    await audit(
      db,
      actor,
      householdId,
      AUDIT_ENTITY_TYPES.HOUSEHOLD_INVITATION,
      invitationId,
      AUDIT_ACTIONS.DEACTIVATE,
      { status: STATUS.REVOKED },
    );
    return {};
  });
}

export async function listIncoming(userId) {
  const user = await verifiedUser(prisma, userId);
  if (!user) return fail('VERIFIED_EMAIL_REQUIRED');
  const invitations = await prisma.householdInvitation.findMany({
    where: { email: user.email, status: STATUS.PENDING, expiresAt: { gt: new Date() } },
    select: {
      ...invitationSelect,
      household: { select: { name: true } },
      issuer: { select: { name: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  return { invitations };
}

export function respondToInvitation(invitationId, actor, accept) {
  return prisma.$transaction(async (db) => {
    const user = await verifiedUser(db, actor.userId);
    if (!user) return fail('VERIFIED_EMAIL_REQUIRED');
    // Resolve only an invitation for this verified address; it is the sole
    // explicit exception to requiring a selected household.
    const initial = await db.householdInvitation.findFirst({
      where: { id: invitationId, email: user.email },
      select: { householdId: true },
    });
    if (!initial || !(await lockHousehold(db, initial.householdId)))
      return fail('INVITATION_NOT_FOUND');
    const { householdId } = initial;
    const now = new Date();
    const invitation = await db.householdInvitation.findFirst({
      where: { ...pending(householdId, now), id: invitationId, email: user.email },
      select: invitationSelect,
    });
    if (!invitation) return fail('INVITATION_NOT_FOUND');
    const issuerRole = await actorRole(db, householdId, invitation.invitedBy);
    if (!canManageRole(issuerRole, invitation.role)) return fail('INVITATION_NOT_FOUND');
    if (accept) {
      if (await db.householdMember.findUnique({ where: memberKey(householdId, user.id) })) {
        return fail('ALREADY_MEMBER');
      }
      await db.householdMember.create({
        data: { householdId, userId: user.id, role: invitation.role },
      });
      await audit(
        db,
        actor,
        householdId,
        AUDIT_ENTITY_TYPES.HOUSEHOLD_MEMBER,
        user.id,
        AUDIT_ACTIONS.CREATE,
        { role: invitation.role, invitationId: invitationId.toString() },
      );
    }
    const status = accept ? STATUS.ACCEPTED : STATUS.DECLINED;
    await db.householdInvitation.update({
      where: { id: invitationId },
      data: { status, resolvedAt: now },
    });
    await audit(
      db,
      actor,
      householdId,
      AUDIT_ENTITY_TYPES.HOUSEHOLD_INVITATION,
      invitationId,
      accept ? AUDIT_ACTIONS.ACTIVATE : AUDIT_ACTIONS.DEACTIVATE,
      { status },
    );
    return { householdId };
  });
}

export function changeMember(householdId, targetId, actor, newRole = null) {
  return prisma.$transaction(async (db) => {
    if (!(await lockHousehold(db, householdId))) return fail('DENIED');
    const role = await actorRole(db, householdId, actor.userId);
    if (!roleHasPermission(role, HOUSEHOLD_PERMISSIONS.MEMBERS_MANAGE)) return fail('DENIED');
    const target = await db.householdMember.findUnique({ where: memberKey(householdId, targetId) });
    if (!target) return fail('MEMBER_NOT_FOUND');
    if (
      targetId === actor.userId ||
      !canManageRole(role, target.role) ||
      (newRole !== null && !canManageRole(role, newRole))
    )
      return fail('DENIED');
    if (newRole === target.role) return {};
    if (newRole === null) {
      await db.householdMember.delete({ where: memberKey(householdId, targetId) });
    } else {
      await db.householdMember.update({
        where: memberKey(householdId, targetId),
        data: { role: newRole },
      });
    }
    const revokedInvitations = await revokeIssued(db, householdId, [targetId], new Date());
    await audit(
      db,
      actor,
      householdId,
      AUDIT_ENTITY_TYPES.HOUSEHOLD_MEMBER,
      targetId,
      newRole === null ? AUDIT_ACTIONS.DEACTIVATE : AUDIT_ACTIONS.UPDATE,
      {
        before: { role: target.role },
        after: newRole === null ? null : { role: newRole },
        revokedInvitations,
      },
    );
    return {};
  });
}

export function leaveHousehold(householdId, actor) {
  return prisma.$transaction(async (db) => {
    if (!(await lockHousehold(db, householdId))) return fail('DENIED');
    const role = await actorRole(db, householdId, actor.userId);
    if (!role || role === OWNER) return fail('DENIED');
    await db.householdMember.delete({ where: memberKey(householdId, actor.userId) });
    const revokedInvitations = await revokeIssued(db, householdId, [actor.userId], new Date());
    await audit(
      db,
      actor,
      householdId,
      AUDIT_ENTITY_TYPES.HOUSEHOLD_MEMBER,
      actor.userId,
      AUDIT_ACTIONS.DEACTIVATE,
      { before: { role }, after: null, revokedInvitations },
    );
    return {};
  });
}

export function transferOwnership(householdId, targetId, actor) {
  return prisma.$transaction(async (db) => {
    if (!(await lockHousehold(db, householdId))) return fail('DENIED');
    const role = await actorRole(db, householdId, actor.userId);
    if (role !== OWNER) return fail('DENIED');
    const target = await db.householdMember.findUnique({
      where: memberKey(householdId, targetId),
      select: memberSelect,
    });
    if (!target) return fail('MEMBER_NOT_FOUND');
    if (
      !canTransferOwnership(role, target.role) ||
      target.user.status !== 1 ||
      !target.user.emailVerifiedAt
    ) {
      return fail('DENIED');
    }
    if ((await db.householdMember.count({ where: { householdId, role: OWNER } })) !== 1) {
      return fail('OWNER_INTEGRITY');
    }
    await db.householdMember.update({
      where: memberKey(householdId, actor.userId),
      data: { role: ADMIN },
    });
    await db.householdMember.update({
      where: memberKey(householdId, targetId),
      data: { role: OWNER },
    });
    const revokedInvitations = await revokeIssued(
      db,
      householdId,
      [actor.userId, targetId],
      new Date(),
    );
    await audit(
      db,
      actor,
      householdId,
      AUDIT_ENTITY_TYPES.HOUSEHOLD_MEMBER,
      actor.userId,
      AUDIT_ACTIONS.UPDATE,
      { before: { role: OWNER }, after: { role: ADMIN }, revokedInvitations },
    );
    await audit(
      db,
      actor,
      householdId,
      AUDIT_ENTITY_TYPES.HOUSEHOLD_MEMBER,
      targetId,
      AUDIT_ACTIONS.UPDATE,
      { before: { role: target.role }, after: { role: OWNER } },
    );
    return {};
  });
}
