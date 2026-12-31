/** Where a link in stored text leads. One that is a script leads nowhere. */
export function linkAddress(href: string): string {
  // Browsers skip control characters and spaces when they read the scheme.
  // eslint-disable-next-line no-control-regex
  return /^javascript:/i.test(href.replace(/[\u0000-\u0020]+/g, '')) ? '#' : href;
}
