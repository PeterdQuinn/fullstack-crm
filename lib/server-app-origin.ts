/** Resolve same-app server calls without silently routing production to localhost. */
export function serverAppOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL;
  if (configured) return configured.replace(/\/$/, "");

  if (process.env.VERCEL_URL) {
    const host = process.env.VERCEL_URL.replace(/^https?:\/\//, "").replace(/\/$/, "");
    return `https://${host}`;
  }

  if (process.env.NODE_ENV !== "production") return "http://localhost:3000";
  throw new Error("Application origin is not configured for this production runtime");
}
