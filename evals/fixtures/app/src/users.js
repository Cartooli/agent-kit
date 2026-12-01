// Query builders. Values are always passed as parameters, never interpolated.
export function findUserQuery(email) {
  return {
    text: 'SELECT id, email FROM users WHERE email = $1',
    values: [String(email).trim().toLowerCase()],
  };
}
