import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ConnectorId } from "@t3tools/contracts/connectors";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  openHttpClient,
  type ConnectorClient,
  type UpstreamCallResult,
} from "../../connectors/connectorClient.ts";
import { Connectors } from "../../connectors/Connectors.ts";
import { ConnectorGuard } from "../connectors/ConnectorGuard.ts";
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

const savedClient = Effect.fn("FinanceSync.savedClient")(function* (
  projectId: ProjectId,
  name: keyof typeof urls,
  connectorId: ConnectorId,
) {
  const connectors = yield* Connectors;
  const guard = yield* ConnectorGuard;
  const saved = (yield* connectors.list).find((connector) => connector.id === connectorId);
  if (
    !saved ||
    saved.source._tag !== "mcp" ||
    saved.source.auth._tag !== "oauth" ||
    saved.source.url.replace(/\/+$/, "") !== urls[name]
  )
    return yield* Effect.fail("Company connector unavailable");
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const client: ConnectorClient = {
    listTools: () =>
      run(
        Effect.forEach(
          saved.tools.filter(
            (tool) =>
              tool.name === "listTransactions" || tool.name === "list_available_accounts_or_orgs",
          ),
          (tool) => connectors.describeTool(connectorId, tool.name),
        ),
      ),
    callTool: (tool, args) =>
      run(
        Effect.gen(function* () {
          const review = yield* guard.review({ connectorId, projectId, tool, arguments: args });
          if (review._tag !== "allowed") return yield* Effect.fail("Company read denied");
          return yield* connectors.callTool(connectorId, tool, args);
        }),
      ),
    close: async () => {},
  };
  return client;
});

export const readMcp = Effect.fn("FinanceSync.readMcp")(function* (
  projectId: ProjectId,
  name: keyof typeof urls,
  account: string,
  period: Period,
  connectorId: ConnectorId | undefined,
) {
  const read = name === "stripe" ? readStripe : readMercury;
  if (connectorId) {
    const client = yield* savedClient(projectId, name, connectorId);
    return yield* Effect.tryPromise({
      try: async () => await read(client, account, period),
      catch: () => "Billing request failed",
    });
  }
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
        return await read(client, account, period);
      } finally {
        await client.close();
      }
    },
    catch: () => "Billing request failed",
  });
});
