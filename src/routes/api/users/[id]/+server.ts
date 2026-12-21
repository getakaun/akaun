import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { hash } from 'argon2';
import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db/client.js';
import { revokeUserGrants } from '$lib/server/oauth/service.js';
import { sessions, users } from '$lib/server/db/schema.js';
import { findIdentity, setLinkedOidcAccess } from '$lib/server/oidc/accounts.js';
import { can, loadRoleAccess } from '$lib/server/permissions.js';
import {
	auditUser,
	keepsASuperuser,
	LAST_SUPERUSER_MESSAGE,
	memberships,
	readUserGrants,
	userAuditSnapshot
} from '$lib/server/admin/access.js';
import { allowsPassword, AuthenticationSettingsError, keepsRecoveryAdministrator, readAuthentication } from '$lib/server/oidc/settings.js';
import { listTokens, revokeAllTokens } from '$lib/server/tokens/manage.js';

export const GET: RequestHandler = async ({ locals, params }) => {
	if (!can(locals, 'users.manage')) return new Response('Forbidden', { status: 403 });

	const userId = parseInt(params.id);
	const user = db.select().from(users).where(eq(users.id, userId)).get();
	if (!user) return new Response('Not Found', { status: 404 });

	const groupsOf = memberships(db, userId);
  const settings = readAuthentication(db);
	return json({
		id: user.id,
		name: user.name,
		email: user.email,
		username: user.username,
		tokenCount: listTokens(db, userId).length,
		groups: groupsOf.map((m) => ({ id: m.id, name: m.name })),
		isSuperuser: groupsOf.some((m) => m.isSuperuser),
		extraGrants: user.oidcAccessIssuer ? [] : readUserGrants(db, userId),
    oidcLinked: !!findIdentity(db, settings.stored.authority, user.id),
    oidcPermissionManagement: !!user.oidcAccessIssuer,
    disabled: user.disabled,
    managed: !!user.oidcManagedBy,
    passwordAllowed: !user.oidcManagedBy && allowsPassword(settings, user.id),
    createdAt: user.createdAt
	});
};

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
	if (!can(locals, 'users.manage')) return new Response('Forbidden', { status: 403 });

	const userId = parseInt(params.id);
	const user = db.select({ id: users.id }).from(users).where(eq(users.id, userId)).get();
	if (!user) return new Response('Not Found', { status: 404 });

	const body = await request.json();
  if (body.disabled !== undefined && typeof body.disabled !== 'boolean')
    return json({ error: 'Choose whether the account is enabled.' }, { status: 400 });
  if (body.oidcPermissionManagement !== undefined && typeof body.oidcPermissionManagement !== 'boolean')
    return json({ error: 'Choose how to manage the account’s permissions.' }, { status: 400 });
  if (body.password && typeof body.password !== 'string')
    return json({ error: 'Enter a password.' }, { status: 400 });
  const passwordHash = body.password ? await hash(body.password) : undefined;
  try {
    const problem = db.transaction((tx) => {
      const account = tx.select().from(users).where(eq(users.id, userId)).get();
      if (body.oidcPermissionManagement !== undefined && !loadRoleAccess(tx, locals.user!.id).leaves.has('users.manage'))
        return 'Administrator access is required to change permission management.';
      if (!account) return 'User not found.';
      const identityChange = body.name !== undefined || !!body.email || !!body.username;
      if (account.oidcManagedBy && (identityChange || passwordHash))
        return 'Account details are managed by the sign-in provider.';
      if (passwordHash && !allowsPassword(readAuthentication(tx), userId))
        return 'Password changes are unavailable for this account.';
      if (body.disabled && !account.disabled) {
        const change = { disableUserId: userId };
        if (!keepsASuperuser(tx, change)) return LAST_SUPERUSER_MESSAGE;
        if (!keepsRecoveryAdministrator(tx, change)) return 'Keep at least one enabled recovery administrator.';
      }

      const before = userAuditSnapshot(tx, userId);
      const patch: Partial<typeof users.$inferInsert> = {};
      if (body.name !== undefined) patch.name = body.name || null;
      if (body.email) patch.email = body.email;
      if (body.username) patch.username = body.username;
      if (passwordHash) patch.passwordHash = passwordHash;
      if (body.disabled !== undefined) patch.disabled = body.disabled;
      const accessModeChanged = body.oidcPermissionManagement !== undefined &&
        body.oidcPermissionManagement !== !!account.oidcAccessIssuer;
      if (accessModeChanged) setLinkedOidcAccess(tx, userId, body.oidcPermissionManagement);
      if (Object.keys(patch).length) tx.update(users).set(patch).where(eq(users.id, userId)).run();
      if (body.disabled && !keepsRecoveryAdministrator(tx, { disableUserId: userId }))
        throw new AuthenticationSettingsError('Keep an enabled local administrator outside OIDC permission management.');
      auditUser(tx, locals.user!.id, userId, before, userAuditSnapshot(tx, userId), [
        ...(accessModeChanged ? [{ field: 'oidcPermissionManagement', before: !!account.oidcAccessIssuer, after: body.oidcPermissionManagement }] : []),
        ...(passwordHash ? [{ field: 'password', before: null, after: 'changed' }] : []),
        ...(body.disabled !== undefined && body.disabled !== account.disabled
          ? [{ field: 'disabled', before: account.disabled, after: body.disabled }] : []),
      ]);
      if (passwordHash || body.disabled) {
        tx.delete(sessions).where(eq(sessions.userId, userId)).run();
        revokeUserGrants(tx, userId, locals.user!.id);
        revokeAllTokens(tx, userId, locals.user!.id);
      }
      return null;
    }, { behavior: 'immediate' });
    return problem ? json({ error: problem }, { status: 400 }) : json({ success: true });
  } catch (cause) {
    if (!(cause instanceof AuthenticationSettingsError)) throw cause;
    return json({ error: cause.message }, { status: 400 });
  }
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
	if (!can(locals, 'users.manage')) return new Response('Forbidden', { status: 403 });

	const userId = parseInt(params.id);
	if (locals.user?.id === userId) {
		return json({ error: 'Cannot delete your own account' }, { status: 400 });
	}

	const user = db.select({ id: users.id }).from(users).where(eq(users.id, userId)).get();
	if (!user) return new Response('Not Found', { status: 404 });

  const problem = db.transaction((tx) => {
    const change = { deleteUserId: userId };
    if (!keepsASuperuser(tx, change)) return LAST_SUPERUSER_MESSAGE;
    if (!keepsRecoveryAdministrator(tx, change)) return 'Keep at least one enabled recovery administrator.';
    const before = userAuditSnapshot(tx, userId);
    tx.delete(users).where(eq(users.id, userId)).run();
    auditUser(tx, locals.user!.id, userId, before, null);
    return null;
  }, { behavior: 'immediate' });
  return problem ? json({ error: problem }, { status: 400 }) : json({ success: true });
};
