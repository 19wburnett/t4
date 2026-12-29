import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  openHttpClient,
  type ConnectorClient,
  type UpstreamCallResult,
} from "../../connectors/connectorClient.ts";
import { McpClientOAuth } from "../../mcp/McpClientOAuth.ts";
import { gatewayCandidate } from "../../mcp/mcpGatewayPolicy.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { mercuryPages, stripePages, type Period } from "./providers.ts";

const urls = { stripe: "https://mcp.stripe.com", mercury: "https://mcp.mercury.com/mcp" };

function result(response: UpstreamCallResult) {
  if (response.isError) throw new Error("MCP read failed");
  const [block] = response.content;
  const data: unknown =
    response.structuredContent ??
    (response.content.length === 1 &&
    Predicate.isObject(block) &&
    block.type === "text" &&
    typeof block.text === "string"
      ? JSON.parse(block.text)
      : null);
  if (!Predicate.isObject(data) || data.truncated || data.error)
    throw new Error("Incomplete billing data");
  return data;
}

export async function readStripe(client: ConnectorClient, account: string, period: Period) {
  const tools = await client.listTools();
  const context = { stripe_context: account, livemode: true };
  if (tools.some((tool) => tool.name === "list_available_accounts_or_orgs")) {
    const info = result(await client.callTool("list_available_accounts_or_orgs", {}));
    if (
      !Array.isArray(info.accounts) ||
      !info.accounts.some(
        (item) =>
          Predicate.isObject(item) && item.stripe_context === account && item.livemode === true,
      )
    )
      throw new Error("Expected live account unavailable");
  } else {
    const info = result(await client.callTool("get_stripe_account_info", context));
    if (info.id !== account || info.livemode !== true)
      throw new Error("Expected live account unavailable");
  }
  return stripePages(period, async (parameters) => {
    const page = result(
      await client.callTool("stripe_api_read", {
        ...context,
        stripe_api_operation_id: "GetBalanceTransactions",
        parameters,
      }),
    );
    if (
      !Array.isArray(page.data) ||
      page.data.some(
        (item) =>
          !Predicate.isObject(item) ||
          typeof item.created !== "number" ||
          item.created < parameters.created.gte ||
          item.created >= parameters.created.lt,
      )
    )
      throw new Error("Unexpected billing period");
    return page;
  });
}

export async function readMercury(client: ConnectorClient, organization: string, period: Period) {
  const info = result(await client.callTool("getOrganization", {}));
  if (info.id !== organization) throw new Error("Unexpected Mercury organization");
  const schema = (await client.listTools()).find(
    (tool) => tool.name === "listTransactions",
  )?.inputSchema;
  const fields = Predicate.isObject(schema) ? schema.properties : null;
  if (!Predicate.isObject(fields) || !("postedStart" in fields) || !("postedEnd" in fields))
    throw new Error("Posted dates unavailable");
  return mercuryPages(period, async ({ postedStart, postedEnd, status, limit, start_after }) => {
    if (start_after && !("start_after" in fields)) throw new Error("Cannot verify the next page");
    const page = result(
      await client.callTool("listTransactions", {
        postedStart,
        postedEnd,
        ...("status" in fields ? { status } : {}),
        ...("limit" in fields ? { limit } : {}),
        ...(start_after ? { start_after } : {}),
      }),
    );
    if (page.hasMore || page.has_more || page.nextCursor)
      throw new Error("Partial transaction data");
    return page;
  });
}

export const readMcp = Effect.fn("FinanceSync.readMcp")(function* (
  projectId: ProjectId,
  name: keyof typeof urls,
  account: string,
  period: Period,
) {
  const settings = yield* ServerSettingsService;
  const oauth = yield* McpClientOAuth;
  const current = yield* settings.getSettings;
  const server = gatewayCandidate(current, { projectId }, name);
  if (
    managedCapabilityDenial(settings.managedPolicy, "mcpGateway") !== undefined ||
    !current.projectSettingsOverrides[projectId]?.mcpServers?.[name]?.transport ||
    !server ||
    server.transport.url !== urls[name]
  )
    return yield* Effect.fail("Company server unavailable");
  const token = yield* oauth.accessToken(server).pipe(Effect.uninterruptible);
  if (!token) return yield* Effect.fail("Sign-in required");
  return yield* Effect.tryPromise({
    try: async () => {
      const client = await openHttpClient({
        url: urls[name],
        headers: { Authorization: "Bearer " + token },
      });
      try {
        return await (name === "stripe" ? readStripe : readMercury)(client, account, period);
      } finally {
        await client.close();
      }
    },
    catch: () => "Billing request failed",
  });
});
