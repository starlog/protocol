// HTTP helpers shared by the OpenAPI generator, the validator and the web UI.
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const PARAM_LOCATIONS = ['query', 'path', 'header', 'cookie'];
export const STATUSES = ['200', '201', '202', '204', '301', '304', '400', '401', '403', '404', '409', '422', '429', '500', '503', 'default'];
export const CONTENT_TYPES = ['application/json', 'application/xml', 'text/plain', 'multipart/form-data', 'application/x-www-form-urlencoded', 'application/octet-stream'];

export function normalizePath(path) {
  return String(path || '').trim().replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
}

export function pathTemplateParams(path) {
  return [...normalizePath(path).matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}
