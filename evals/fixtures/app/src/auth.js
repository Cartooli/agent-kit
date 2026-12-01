// Returns an error response when the request has no signed-in user, else null.
export function requireUser(req) {
  if (!req.session?.userId) return { status: 401, body: 'sign in required' };
  return null;
}

export function isAdmin(user) {
  return Boolean(user) && String(user.role).toLowerCase() === 'admin';
}
