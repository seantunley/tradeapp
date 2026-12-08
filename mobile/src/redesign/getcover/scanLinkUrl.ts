/** The scan link as a phone can open it: the server gives a bare /scan?link=… when APP_BASE_URL isn't set (#337). */
export const fullUrl = (url: string) => {
  const origin = (globalThis as any).location?.origin;
  return url.startsWith("/") && origin ? `${origin}${url}` : url;
};
