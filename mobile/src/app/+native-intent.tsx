/**
 * Links that open the app from outside. Google sign-in comes back to mastore://auth; the sign-in screen
 * reads that return itself, so the router only needs to stay where it is (the app's home).
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    if (/^(mastore:\/\/)?\/?auth([?#/]|$)/.test(path)) return "/";
  } catch {
    // Fall through to the link as given.
  }
  return path;
}
