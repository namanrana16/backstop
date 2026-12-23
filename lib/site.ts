/** The site's public address. Practice samples and practice apps go through it, like everyone else. */
export function publicUrl(request: Request): string {
  return (process.env.PUBLIC_URL || new URL(request.url).origin).replace(/\/$/, '');
}
