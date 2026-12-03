export const PHILIPSHUEBRIDGE_DEFAULT_TIMEOUT = 5;
export const logDebug = () => {};
export const logError = (m) => { globalThis.__errors?.push(String(m)); };
export const isExternalMonitorOn = () => true;
export const removeFromArray = (arr, v) => arr.filter((x) => x !== v);
