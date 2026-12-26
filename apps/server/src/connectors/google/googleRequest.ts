// Plain promises over fetch, like the connector clients that call it.
// oxlint-disable effecttsgo/global-date -- Token expiry uses the wall clock outside Effect.
import { type GoogleBroker, refreshTokens } from "./googleOAuth.ts";

/**
 * Asks one of Google's APIs something as the signed-in account. Fails with what Google said and
 * its HTTP status as `code`.
 */
export type GoogleRequest = (
  url: string,
  init?: { readonly method?: string; readonly body?: unknown; readonly raw?: true },
) => Promise<unknown>;

export const makeGoogleRequest = (input: {
  readonly refreshToken: string;
  readonly broker: GoogleBroker;
}): GoogleRequest => {
  let token: { readonly value: string; readonly expiresAtMs: number } | undefined;

  const accessToken = async (force: boolean) => {
    if (!force && token !== undefined && token.expiresAtMs - 60_000 > Date.now()) {
      return token.value;
    }
    const fresh = await refreshTokens(input.broker, input.refreshToken);
    token = { value: fresh.accessToken, expiresAtMs: fresh.expiresAtMs };
    return token.value;
  };

  return async (url, init = {}) => {
    // A 401 here means the access token lapsed before Google ran anything, so one retry is safe.
    for (const force of [false, true]) {
      const response = await input.broker.fetch(url, {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${await accessToken(force)}`,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      if (response.status === 401 && !force) continue;
      if (!response.ok) {
        const json = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        throw Object.assign(
          new Error(json.error?.message ?? `Google returned ${response.status}.`),
          { code: response.status },
        );
      }
      if (init.raw) return response.text();
      if (response.status === 204) return {};
      const text = await response.text();
      return text.trim() === "" ? {} : JSON.parse(text);
    }
    throw new Error("Google refused T4's access token.");
  };
};
