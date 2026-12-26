// Some frontend modules read window.__env at import time.
export const browser = { innerWidth: 1280, location: { href: '' } };
Object.assign(globalThis, { window: browser });
