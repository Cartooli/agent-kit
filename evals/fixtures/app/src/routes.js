export const routes = [
  { path: '/', public: true },
  { path: '/login', public: true },
  { path: '/account', public: false },
  { path: '/admin', public: false },
];

// Unknown paths are private (fail closed).
export function isPublic(path) {
  const route = routes.find((r) => r.path === path);
  return route ? route.public : false;
}
