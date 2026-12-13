import { isAppModalPage } from "~/components/sidebar/mainAppLocation";

/** Where the window was: the page itself and the page a Settings or Usage modal sits over. */
export interface ZmLastLocation {
  readonly href: string;
  readonly returnHref: string | null;
}

const pathnameOf = (href: string) => new URL(href, "http://z3.invalid").pathname;

export function nextZmLastLocation(previous: ZmLastLocation | null, href: string): ZmLastLocation {
  return isAppModalPage(pathnameOf(href))
    ? { href, returnHref: previous?.returnHref ?? null }
    : { href, returnHref: href };
}

/**
 * The navigations that put a restarted window back where it was. Only from the landing page or
 * the draft it opens: anywhere else the user or an app link already chose a page. A modal
 * reopens over its page.
 */
export function zmRestoreHrefs(saved: ZmLastLocation | null, currentPathname: string): string[] {
  if (saved === null) return [];
  if (currentPathname !== "/" && !currentPathname.startsWith("/draft/")) return [];
  const hrefs =
    isAppModalPage(pathnameOf(saved.href)) && saved.returnHref !== null
      ? [saved.returnHref, saved.href]
      : [saved.href];
  return hrefs.filter((href) => href !== "/");
}
