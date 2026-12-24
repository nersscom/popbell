/** The console is served at /admin/, and as a trial with examples at /try/. Files such as the samples are at /admin/ only. */
export const ROOT = globalThis.location?.pathname?.startsWith('/try/') ? '/try/' : '/admin/';
export const API = `${ROOT}api/`;
