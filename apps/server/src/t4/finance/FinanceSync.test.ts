import { describe, it, expect } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import type { ConnectorClient } from "../../connectors/connectorClient.ts";
import { readMercury, readStripe } from "./financeMcp.ts";
import * as FinanceSync from "./FinanceSync.ts";
import * as Providers from "./providers.ts";

const period = { start: "2024-02-01", end: "2024-03-01", lastDay: "2024-02-29" };

describe("monthly billing feeds", () => {
  it("uses exact UTC month boundaries, including leap years", () => {
    expect(FinanceSync.periods(DateTime.makeUnsafe("2024-03-31T23:56:00Z"))[1]).toEqual(period);
  });
  it("limits MCP reads to the selected live Stripe account and Mercury organization", async () => {
    const client: ConnectorClient = {
      close: async () => {},
      listTools: async () => [
        {
          name: "list_available_accounts_or_orgs",
          readOnly: true,
          description: "",
          inputSchema: {},
        },
        {
          name: "listTransactions",
          readOnly: true,
          description: "",
          inputSchema: {
            properties: {
              postedStart: {},
              postedEnd: {},
              status: { type: "array" },
              limit: {},
              start_after: {},
              order: {},
            },
          },
        },
      ],
      callTool: async (name, args) => {
        if (name === "list_available_accounts_or_orgs")
          return {
            content: [],
            structuredContent: {
              accounts: [
                { stripe_context: "acct_A", livemode: true },
                { stripe_context: "acct_B", livemode: false },
              ],
            },
            isError: false,
          };
        if (name === "getOrganization")
          return {
            content: [{ type: "text", text: '{"organization":{"id":"org1"}}' }],
            isError: false,
          };
        if (name === "stripe_api_read") {
          expect(args).toMatchObject({
            stripe_context: "acct_A",
            livemode: true,
            stripe_api_operation_id: "GetBalanceTransactions",
            parameters: { created: { gte: 1706745600, lt: 1709251200 } },
          });
          return {
            isError: false,
            content: [],
            structuredContent: {
              has_more: false,
              data: [
                {
                  created: 1706745600,
                  id: "tx",
                  currency: "usd",
                  reporting_category: "charge",
                  fee: 35,
                  amount: 200,
                },
              ],
            },
          };
        }
        expect(name).toBe("listTransactions");
        if (args.limit === 500 && args.start_after === undefined)
          return { isError: true, content: [{ type: "text", text: "Result too long, truncated" }] };
        const second = args.start_after !== undefined;
        expect(args).toEqual({
          postedStart: "2024-02-01T00:00:00Z",
          postedEnd: "2024-03-01T00:00:00Z",
          status: ["sent"],
          order: "asc",
          limit: 250,
          ...(second ? { start_after: "opaque-cursor" } : {}),
        });
        return {
          isError: false,
          content: [],
          structuredContent: {
            transactions: [
              {
                id: second ? "tx2" : "tx",
                status: "sent",
                amount: second ? 17 : -42,
                postedAt: "2024-02-18T12:00:00Z",
              },
            ],
            truncatedAt: second ? null : 1,
            page: second ? {} : { nextPage: "opaque-cursor" },
          },
        };
      },
    };
    await expect(readStripe(client, "acct_B", period)).rejects.toThrow("live account");
    await expect(readMercury(client, "other", period)).rejects.toThrow("organization");
    expect(await readStripe(client, "acct_A", period)).toEqual({ sales: 2, fees: 0.35 });
    expect(await readMercury(client, "org1", period)).toEqual({ inflow: 17, outflow: 42 });
    await expect(
      readMercury({ ...client, listTools: async () => [] }, "org1", period),
    ).rejects.toThrow("Posted dates");
  });
  it("rejects partial Mercury totals when a cursor is missing or repeats", async () => {
    const client = (page: Record<string, unknown>): ConnectorClient => ({
      close: async () => {},
      listTools: async () => [
        {
          name: "listTransactions",
          readOnly: true,
          description: "",
          inputSchema: { properties: { postedStart: {}, postedEnd: {}, start_after: {} } },
        },
      ],
      callTool: async (name) => ({
        isError: false,
        content: [],
        structuredContent:
          name === "getOrganization"
            ? { organization: { id: "org1" } }
            : { transactions: [], truncatedAt: 1, page },
      }),
    });
    await expect(readMercury(client({}), "org1", period)).rejects.toThrow("Missing Mercury cursor");
    await expect(readMercury(client({ nextPage: "same" }), "org1", period)).rejects.toThrow(
      "Repeated transaction cursor",
    );
  });
  it("follows cursors and separates Stripe fees, refunded sales and payouts", async () => {
    const charge = {
      id: "charge1",
      amount: 3200,
      fee: 140,
      reporting_category: "charge",
      currency: "usd",
    };
    const result = await Providers.stripe(
      async (url) => {
        const q = new URL(url).searchParams;
        expect(q.get("created[lt]")).toBe(String(Date.parse(period.end) / 1000));
        return q.get("starting_after") === "charge1"
          ? JSON.stringify({
              has_more: false,
              data: [
                { ...charge, id: "refund", amount: -1000, fee: 0, reporting_category: "refund" },
                { ...charge, id: "payout", amount: -1500, fee: 0, reporting_category: "payout" },
              ],
            })
          : JSON.stringify({ has_more: true, data: [charge] });
      },
      period,
      "test",
    );
    expect(result).toEqual({ sales: 22, fees: 1.4 });
    await expect(
      Providers.stripe(
        async () => JSON.stringify({ has_more: false, data: [{ ...charge, currency: "eur" }] }),
        period,
        "test",
      ),
    ).rejects.toThrow("Currency");
  });
  it("uses billed amounts, paginated invoices and credits in the cloud queries", async () => {
    expect(
      await Providers.vercel(
        async () =>
          [0.004, 0.005]
            .map((BilledCost) =>
              JSON.stringify({ BilledCost, BillingCurrency: "USD", ListCost: "10" }),
            )
            .join("\n"),
        period,
        { teamId: "t", token: "sample" },
      ),
    ).toEqual({ cost: 0.01 });
    expect(
      await Providers.vercel(
        async () =>
          [
            { Tags: { ProjectId: "prj_selected" }, BilledCost: 5.25 },
            { Tags: { ProjectId: "prj_selected" }, BilledCost: -0.25 },
            { Tags: { ProjectId: "prj_other", ProjectName: "selected" }, BilledCost: 150 },
            { Tags: {}, BilledCost: 20 },
          ]
            .map((charge) => JSON.stringify({ ...charge, BillingCurrency: "USD" }))
            .join("\n"),
        period,
        { teamId: "t", projectId: "prj_selected", token: "sample" },
      ),
    ).toEqual({ cost: 5 });
    expect(
      await Providers.supabase(
        async (url) => {
          const cursor = new URL(url).searchParams.get("page[offset]");
          return JSON.stringify({
            data: [
              {
                id: cursor,
                attributes: { status: cursor === "0" ? "paid" : "void", total: "27.50" },
              },
            ],
            links: { next: cursor === "0" ? "next" : null },
          });
        },
        period,
        { slug: "test", token: "sample" },
      ),
    ).toEqual({ cost: 27.5 });
    expect(
      Providers.awsCost(
        '{"ResultsByTime":[{"Total":{"UnblendedCost":{"Amount":"12.123","Unit":"USD"}}}]}',
      ),
    ).toEqual({ cost: 12.12 });
    expect(
      await Providers.googleCost(
        async (_, init) => {
          expect(String(init.body)).toContain("UNNEST(credits)");
          expect(String(init.body)).toContain("202402");
          return '{"jobComplete":true,"totalRows":"1","rows":[{"f":[{"v":"USD"},{"v":"14.122"}]}]}';
        },
        { billingTable: "test.cloud.gcp_billing_export_v1_ACCOUNT", location: "US" },
        period,
        "sample",
      ),
    ).toEqual({ cost: 14.12 });
  });
  it("uses posted bank activity, excluding the boundary, pending and reversed items", async () => {
    const transfer = { id: "1", amount: -100, status: "sent", postedAt: "2024-02-01T00:00:00Z" };
    expect(
      await Providers.mercury(
        async () =>
          JSON.stringify({
            transactions: [
              transfer,
              { ...transfer, id: "2", amount: 23 },
              { ...transfer, id: "3", status: "pending" },
              { ...transfer, id: "4", postedAt: "2024-03-01T00:00:00Z" },
              { ...transfer, id: "5", status: "reversed" },
            ],
          }),
        period,
        "test",
      ),
    ).toEqual({ inflow: 23, outflow: 100 });
  });
  it("uses accrual income and net income without adding nested subtotals or doubling other income", async () => {
    const group = (group: string, value: string) => ({
      group,
      Summary: { ColData: [{ value: group }, { value }] },
    });
    const result = await Providers.quickbooks(
      async (url, init) => {
        const q = new URL(url).searchParams;
        expect(q.get("accounting_method")).toBe("Accrual");
        expect(init.headers).toMatchObject({ Authorization: "Bearer short" });
        return JSON.stringify({
          Header: {
            Currency: "USD",
            StartPeriod: q.get("start_date"),
            EndPeriod: q.get("end_date"),
          },
          Rows: {
            Row: [
              group("Income", "500.00"),
              group("OtherIncome", "25.50"),
              group("GrossProfit", "490"),
              group("NetIncome", "225.50"),
            ],
          },
        });
      },
      period,
      "123",
      "short",
    );
    expect(result).toEqual({ revenue: 525.5, costs: 300 });
  });
});
