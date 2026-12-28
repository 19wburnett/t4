const parseWebUrl = (value: string) => {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
};

/** `scheme://host[:port]` for an http(s) URL; undefined for anything else. */
export const normalizeCredentialOrigin = (value: string): string | undefined => {
  const url = parseWebUrl(value);
  return url === undefined ? undefined : `${url.protocol}//${url.host}`;
};

// A subdomain can have a different owner, including on shared hosting.
export const credentialMatchesUrl = (origin: string, pageUrl: string): boolean => {
  const credential = parseWebUrl(origin);
  const page = parseWebUrl(pageUrl);
  return credential !== undefined && page !== undefined && credential.origin === page.origin;
};
