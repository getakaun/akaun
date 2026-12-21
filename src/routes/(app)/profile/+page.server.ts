import type { PageServerLoad, Actions } from './$types.js';
import { fail, redirect } from '@sveltejs/kit';
import { hash, verify } from 'argon2';
import { and, eq, ne } from 'drizzle-orm';
import { db } from '$lib/server/db/client.js';
import { oidcAttempts, sessions, users } from '$lib/server/db/schema.js';
import { getUserNavOrder, setUserNavOrder } from '$lib/server/navPreferences.js';
import { oauth } from '$lib/server/oauth/runtime.js';
import { revokeUserGrants } from '$lib/server/oauth/service.js';
import { auditUser, userAuditSnapshot } from '$lib/server/admin/access.js';
import { allowsPassword, readAuthentication } from '$lib/server/oidc/settings.js';
import { canUnlinkIdentity, findIdentity, unlinkIdentity, UnlinkIdentityError } from '$lib/server/oidc/accounts.js';
import { setSessionCookie } from '$lib/server/auth.js';
import { beginBrowserFlow } from '$lib/server/oidc/browser.js';
import { hit } from '$lib/server/rate-limit.js';
import { MAX_MOBILE_NAV_ITEMS } from '$lib/nav-config.js';
import { canAll } from '$lib/server/permissions.js';
import {
	listTokens,
	regenerateToken,
	revokeAllTokens,
	revokeToken
} from '$lib/server/tokens/manage.js';

export const load: PageServerLoad = async ({ locals, url, cookies }) => {
	const userId = locals.user!.id;

	const navItems = getUserNavOrder(db, userId)
		.filter((item) => canAll(locals, [item.permission, ...(item.requires ?? [])]))
		.map((item) => ({ id: item.id, label: item.label, showOnMobile: item.showOnMobile }));

  const account = db.select().from(users).where(eq(users.id, userId)).get();
  const settings = readAuthentication(db);
  const sessionId = cookies.get('session');
  const session = sessionId ? db.select().from(sessions).where(eq(sessions.id, sessionId)).get() : null;
  const managed = !!account?.oidcManagedBy;
  const linked = !!findIdentity(db, settings.stored.authority, userId);

	return {
    managed,
    passwordAllowed: !managed && allowsPassword(settings, userId),
    sso: {
      enabled: settings.enabled,
      displayName: settings.displayName,
      linked,
      permissionsManaged: !!account?.oidcAccessIssuer,
      canUnlink: linked && !!account && canUnlinkIdentity(settings, account),
      revision: settings.revision,
      canLink: settings.enabled && settings.internalEnabled && !managed && !!session && !session.oidcConfiguration,
      result: url.searchParams.get('sso'),
    },
    name: locals.user!.name,
		email: locals.user!.email,
		username: locals.user!.username,
		tokens: listTokens(db, userId),
		navItems,
		connectedApps: oauth?.listGrants(userId) ?? []
	};
};

export const actions: Actions = {
  linkSso: async ({ locals, cookies, request, getClientAddress }) => {
    const sessionId = cookies.get('session');
    if (!sessionId || !locals.user) return fail(401, { action: 'link', error: 'Sign in again.' });
    if (hit(`oidc-link:${getClientAddress()}`, 5, 60_000).limited)
      return fail(429, { action: 'link', error: 'Too many attempts. Try again in a minute.' });
    const data = await request.formData();
    const password = String(data.get('password') ?? '');
    let target: string | null;
    try {
      target = await beginBrowserFlow(db, cookies, null, { sessionId, userId: locals.user.id, password });
    } catch {
      return fail(400, { action: 'link', error: 'Could not confirm this account. Check your password or sign in again.' });
    }
    if (!target) return { action: 'link', passwordRequired: true };
    redirect(303, target);
  },
  unlinkSso: async ({ locals, cookies, request, url }) => {
    const sessionId = cookies.get('session');
    if (!sessionId || !locals.user) return fail(401, { action: 'unlink', error: 'Sign in again.' });
    const data = await request.formData();
    try {
      const replacement = await unlinkIdentity(db, {
        userId: locals.user.id,
        sessionId,
        revision: String(data.get('revision') ?? ''),
        password: String(data.get('password') ?? '')
      });
      if (replacement)
        setSessionCookie(cookies, replacement, url.protocol === 'https:' || process.env.NODE_ENV === 'production');
    } catch (cause) {
      if (!(cause instanceof UnlinkIdentityError)) throw cause;
      return fail(cause.status, { action: 'unlink', error: cause.message });
    }
    redirect(303, '/profile?tab=security&sso=unlinked');
  },
	revokeApp: async ({ locals, request }) => {
		const data = await request.formData();
		oauth?.revokeGrant(String(data.get('grantId') ?? ''), locals.user!.id);
		return { action: 'apps', success: true };
	},
	updateProfile: async ({ locals, request }) => {
		const userId = locals.user!.id;
		const data = await request.formData();

		const name = String(data.get('name') ?? '').trim() || null;
		const email = String(data.get('email') ?? '').trim();
		const username = String(data.get('username') ?? '').trim();

		if (!email) return fail(400, { action: 'profile', error: 'Email is required.' });
		if (!username) return fail(400, { action: 'profile', error: 'Username is required.' });
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
			return fail(400, { action: 'profile', error: 'Enter a valid email address.' });

		try {
			const updated = db.transaction((tx) => {
        const account = tx.select().from(users).where(eq(users.id, userId)).get();
        if (!account || account.disabled || account.oidcManagedBy) return false;
				const before = userAuditSnapshot(tx, userId);
				tx.update(users).set({ name, email, username }).where(eq(users.id, userId)).run();
				auditUser(tx, userId, userId, before, userAuditSnapshot(tx, userId));
        return true;
			}, { behavior: 'immediate' });
      if (!updated) return fail(403, { action: 'profile', error: 'Account details are managed by your sign-in provider.' });
		} catch {
			return fail(400, { action: 'profile', error: 'Email or username is already taken.' });
		}

		return { action: 'profile', success: true };
	},

	changePassword: async ({ locals, request, cookies }) => {
		const userId = locals.user!.id;
		const data = await request.formData();

		const currentPassword = String(data.get('currentPassword') ?? '');
		const newPassword = String(data.get('newPassword') ?? '');
		const confirmPassword = String(data.get('confirmPassword') ?? '');

		if (!currentPassword)
			return fail(400, { action: 'security', error: 'Current password is required.' });
		if (newPassword.length < 8)
			return fail(400, { action: 'security', error: 'New password must be at least 8 characters.' });
		if (newPassword !== confirmPassword)
			return fail(400, { action: 'security', error: 'Passwords do not match.' });

		const row = db
			.select()
			.from(users)
			.where(eq(users.id, userId))
			.get();

		if (!row || row.disabled || row.oidcManagedBy || !allowsPassword(readAuthentication(db), userId))
      return fail(403, { action: 'security', error: 'Password changes are unavailable for this account.' });

		const valid = await verify(row.passwordHash, currentPassword);
		if (!valid)
			return fail(400, { action: 'security', error: 'Current password is incorrect.' });

		const passwordHash = await hash(newPassword);
    const currentSession = cookies.get('session');
    const updated = db.transaction((tx) => {
      const account = tx.select().from(users).where(eq(users.id, userId)).get();
      if (!account || account.disabled || account.oidcManagedBy || account.passwordHash !== row.passwordHash ||
          !allowsPassword(readAuthentication(tx), userId)) return false;
			tx.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
			// The log keeps only that the password changed, never the value.
			const snapshot = userAuditSnapshot(tx, userId);
			auditUser(tx, userId, userId, snapshot, snapshot, [
				{ field: 'password', before: null, after: 'changed' }
			]);
      tx.delete(sessions).where(and(eq(sessions.userId, userId), currentSession ? ne(sessions.id, currentSession) : undefined)).run();
      if (currentSession) tx.delete(oidcAttempts).where(eq(oidcAttempts.linkSessionId, currentSession)).run();
      revokeUserGrants(tx, userId);
      revokeAllTokens(tx, userId);
      return true;
		}, { behavior: 'immediate' });
    if (!updated) return fail(400, { action: 'security', error: 'Authentication changed. Sign in again.' });

		return { action: 'security', success: true };
	},

	// Personal access tokens. Form actions, never an /api route: these are only
	// reached with a signed-in browser session, so a token can never be used
	// to make, widen or keep alive another token. Making one is its own page,
	// /profile/tokens/new.
	regenerateToken: async ({ locals, request }) => {
		const data = await request.formData();
		const result = regenerateToken(db, {
			ownerId: locals.user!.id,
			tokenId: Number(data.get('tokenId')),
			owner: locals.role!
		});
		if (!result.ok) return fail(400, { action: 'token', error: result.reason });
		return { action: 'token', success: true, newToken: result.value.token };
	},

	revokeToken: async ({ locals, request }) => {
		const data = await request.formData();
		if (!revokeToken(db, locals.user!.id, Number(data.get('tokenId'))))
			return fail(404, { action: 'token', error: 'That token no longer exists.' });
		return { action: 'token', success: true };
	},

	revokeAllTokens: async ({ locals }) => {
		revokeAllTokens(db, locals.user!.id);
		return { action: 'token', success: true };
	},

	saveNavOrder: async ({ locals, request }) => {
		const userId = locals.user!.id;
		const data = await request.formData();

		let items: { itemId: string; showOnMobile: boolean }[];
		try {
			items = JSON.parse(String(data.get('items') ?? '[]'));
		} catch {
			return fail(400, { action: 'navigation', error: 'Invalid navigation order.' });
		}

		const mobileCount = items.filter((i) => i.showOnMobile).length;
		if (mobileCount > MAX_MOBILE_NAV_ITEMS) {
			return fail(400, {
				action: 'navigation',
				error: `At most ${MAX_MOBILE_NAV_ITEMS} items can be shown on mobile.`
			});
		}

		setUserNavOrder(db, userId, items);

		return { action: 'navigation', success: true };
	}
};
