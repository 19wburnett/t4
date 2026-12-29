import { ConnectorId } from "@t3tools/contracts/connectors";
import * as Schema from "effect/Schema";
import { ProjectId, TrimmedNonEmptyString as Required } from "@t3tools/contracts/baseSchemas";

const identifier = Required.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/));
const stripeAccount = Required.check(Schema.isPattern(/^acct_[a-zA-Z0-9]+$/));
export const Config = Schema.Struct({
  projectId: ProjectId,
  quickbooks: Schema.optionalKey(
    Schema.Struct({
      realmId: identifier,
      clientId: Required,
      clientSecret: Required,
      refreshToken: Required,
    }),
  ),
  stripe: Schema.optionalKey(Required),
  stripeMcpAccount: Schema.optionalKey(stripeAccount),
  stripeConnector: Schema.optionalKey(Schema.Struct({ id: ConnectorId, account: stripeAccount })),
  mercuryConnector: Schema.optionalKey(
    Schema.Struct({ id: ConnectorId, organization: identifier }),
  ),
  mercuryMcpOrganization: Schema.optionalKey(identifier),
  mercury: Schema.optionalKey(Required),
  vercel: Schema.optionalKey(Schema.Struct({ teamId: identifier, token: Required })),
  // Older servers ignore this entire entry. An optional filter on "vercel" would import the whole team on downgrade.
  vercelProject: Schema.optionalKey(
    Schema.Struct({
      teamId: identifier,
      projectId: Required.check(Schema.isPattern(/^prj_[A-Za-z0-9_-]+$/)),
      token: Required,
    }),
  ),
  supabase: Schema.optionalKey(Schema.Struct({ slug: identifier, token: Required })),
  aws: Schema.optionalKey(Schema.Struct({ profile: identifier })),
  googleCloud: Schema.optionalKey(
    Schema.Struct({
      billingTable: Required.check(
        Schema.isPattern(
          /^[a-z][a-z0-9-]+\.[a-zA-Z0-9_]+\.gcp_billing_export_(?:resource_)?v1_[a-zA-Z0-9_-]+$/,
        ),
      ),
      location: identifier,
    }),
  ),
});
export type Config = typeof Config.Type;
type Qbo = NonNullable<Config["quickbooks"]>;
export type Period = { start: string; end: string; lastDay: string };
export type Request = (url: string, options: RequestInit) => Promise<string>;

const object = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected object");
  return value as Record<string, unknown>;
};
const list = (value: unknown) => {
  if (!Array.isArray(value)) throw new Error("Expected list");
  return value.map(object);
};
const required = (value: unknown) => {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected string");
  return value;
};
const number = (value: unknown) => {
  if (typeof value !== "number" && !(typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)))
    throw new Error("Invalid amount");
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error("Invalid amount");
  return n;
};
const usd = (currency: unknown) => {
  if (required(currency).toUpperCase() !== "USD") throw new Error("Currency mismatch");
};
const cents = (value: unknown) => Math.round(number(value) * 100);
const parse = (raw: string) => object(JSON.parse(raw));
const bearer = (token: string) => ({
  headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
});
const iso = (day: string) => day + "T00:00:00Z";

export async function renew(request: Request, account: Qbo) {
  const json = parse(
    await request("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer", {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa(account.clientId + ":" + account.clientSecret),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: account.refreshToken,
      }).toString(),
    }),
  );
  return { access: required(json.access_token), refresh: required(json.refresh_token) };
}

export async function quickbooks(request: Request, period: Period, realmId: string, token: string) {
  const query = new URLSearchParams({
    start_date: period.start,
    end_date: period.lastDay,
    accounting_method: "Accrual",
    summarize_column_by: "Total",
  });
  const report = parse(
    await request(
      `https://quickbooks.api.intuit.com/v3/company/${realmId}/reports/ProfitAndLoss?${query}`,
      bearer(token),
    ),
  );
  const header = object(report.Header);
  usd(header.Currency);
  if (header.StartPeriod !== period.start || header.EndPeriod !== period.lastDay)
    throw new Error("Wrong period");
  const groups = list(object(report.Rows).Row);
  function amount(name: string) {
    const row = groups.find((item) => item.group === name);
    if (!row) return 0;
    const columns = list(object(row.Summary).ColData);
    if (columns.length !== 2) throw new Error("Expected total column");
    return cents(columns[1]?.value);
  }
  if (!groups.some((item) => item.group === "NetIncome")) throw new Error("Missing net income");
  const revenue = amount("Income") + amount("OtherIncome");
  return { revenue: revenue / 100, costs: (revenue - amount("NetIncome")) / 100 };
}

export async function stripe(request: Request, period: Period, token: string) {
  return stripePages(period, async ({ limit, created, starting_after }) => {
    const query = new URLSearchParams({
      limit: String(limit),
      "created[gte]": String(created.gte),
      "created[lt]": String(created.lt),
    });
    if (starting_after) query.set("starting_after", starting_after);
    return parse(
      await request("https://api.stripe.com/v1/balance_transactions?" + query, bearer(token)),
    );
  });
}

export async function stripePages(
  period: Period,
  read: (params: {
    limit: number;
    created: { gte: number; lt: number };
    starting_after?: string;
  }) => Promise<Record<string, unknown>>,
) {
  const created = {
    gte: Date.parse(iso(period.start)) / 1000,
    lt: Date.parse(iso(period.end)) / 1000,
  };
  let cursor: string | undefined;
  let sales = 0,
    fees = 0;
  const seen = new Set<string>();
  for (let page = 0; page < 250; page++) {
    const json = await read({ limit: 100, created, ...(cursor ? { starting_after: cursor } : {}) });
    const rows = list(json.data);
    for (const row of rows) {
      const id = required(row.id);
      if (seen.has(id)) throw new Error("Duplicate transaction");
      seen.add(id);
      usd(row.currency);
      const category = required(row.reporting_category);
      if (
        [
          "charge",
          "refund",
          "refund_failure",
          "dispute",
          "dispute_reversal",
          "partial_capture_reversal",
        ].includes(category)
      )
        sales += number(row.amount);
      if (["fee", "network_cost"].includes(category)) fees -= number(row.amount);
      fees += number(row.fee);
    }
    if (json.has_more === false) return { sales: sales / 100, fees: fees / 100 };
    if (json.has_more !== true) throw new Error("Missing pagination");
    cursor = required(rows.at(-1)?.id);
  }
  throw new Error("Too many pages");
}

export async function mercury(request: Request, period: Period, token: string) {
  return mercuryPages(period, async (params) => {
    const query = new URLSearchParams({ ...params, limit: String(params.limit) });
    const data = parse(
      await request("https://api.mercury.com/api/v1/transactions?" + query, bearer(token)),
    );
    const transactions = list(data.transactions);
    const nextPage =
      data.page != null
        ? object(data.page).nextPage
        : transactions.length === params.limit
          ? required(transactions.at(-1)?.id)
          : undefined;
    return { transactions, nextPage };
  });
}

export async function mercuryPages(
  period: Period,
  read: (params: {
    limit: number;
    postedStart: string;
    postedEnd: string;
    status: string;
    start_after?: string;
  }) => Promise<{ transactions: unknown; nextPage: unknown }>,
) {
  const postedStart = iso(period.start),
    postedEnd = iso(period.end);
  let cursor: string | undefined;
  let inflow = 0,
    outflow = 0;
  const seen = new Set<string>();
  const cursors = new Set<string>();
  for (let page = 0; page < 100; page++) {
    const json = await read({
      limit: 500,
      postedStart,
      postedEnd,
      status: "sent",
      ...(cursor ? { start_after: cursor } : {}),
    });
    const rows = list(json.transactions);
    for (const row of rows) {
      const id = required(row.id);
      if (seen.has(id)) throw new Error("Duplicate transaction");
      seen.add(id);
      const posted = Date.parse(required(row.postedAt));
      if (!Number.isFinite(posted)) throw new Error("Invalid posting date");
      if (
        row.status !== "sent" ||
        posted < Date.parse(iso(period.start)) ||
        posted >= Date.parse(iso(period.end))
      )
        continue;
      const amount = cents(row.amount);
      if (amount < 0) outflow -= amount;
      else inflow += amount;
    }
    if (json.nextPage == null) return { inflow: inflow / 100, outflow: outflow / 100 };
    cursor = required(json.nextPage);
    if (cursors.has(cursor)) throw new Error("Repeated transaction cursor");
    cursors.add(cursor);
  }
  throw new Error("Too many pages");
}

export async function vercel(
  request: Request,
  period: Period,
  account: NonNullable<Config["vercel"] | Config["vercelProject"]>,
) {
  const query = new URLSearchParams({
    teamId: account.teamId,
    from: iso(period.start),
    to: iso(period.end),
  });
  const raw = await request("https://api.vercel.com/v1/billing/charges?" + query, {
    headers: { Authorization: "Bearer " + account.token },
  });
  let total = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const charge = parse(line);
    if ("projectId" in account && object(charge.Tags).ProjectId !== account.projectId) continue;
    usd(charge.BillingCurrency);
    total += number(charge.BilledCost);
  }
  return { cost: cents(total) / 100 };
}

export async function supabase(
  request: Request,
  period: Period,
  account: NonNullable<Config["supabase"]>,
) {
  const query = new URLSearchParams({
    start_at: iso(period.start),
    end_at: iso(period.end),
    "page[limit]": "10",
  });
  let total = 0;
  const seen = new Set<string>();
  for (let page = 0; page < 50; page++) {
    query.set("page[offset]", String(seen.size));
    const json = parse(
      await request(
        `https://api.supabase.com/v2/organizations/${account.slug}/billing/invoices?${query}`,
        bearer(account.token),
      ),
    );
    const rows = list(json.data);
    for (const row of rows) {
      const id = required(row.id);
      if (seen.has(id)) throw new Error("Duplicate invoice");
      seen.add(id);
      const invoice = object(row.attributes);
      if (invoice.currency !== undefined) usd(invoice.currency);
      if (["open", "paid", "uncollectible"].includes(required(invoice.status)))
        total += cents(invoice.total);
      else if (invoice.status !== "void") throw new Error("Unknown invoice status");
    }
    if (!object(json.links).next) return { cost: total / 100 };
    if (!rows.length) throw new Error("Missing invoices");
  }
  throw new Error("Too many pages");
}

export function awsCost(raw: string) {
  const rows = list(parse(raw).ResultsByTime);
  if (rows.length !== 1) throw new Error("Missing AWS billing month");
  const cost = object(object(rows[0]!.Total).UnblendedCost);
  usd(cost.Unit);
  return { cost: cents(cost.Amount) / 100 };
}

function googleQuery(account: NonNullable<Config["googleCloud"]>, period: Period) {
  const query =
    "SELECT currency, SUM(cost + IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c),0)) AS total FROM `" +
    account.billingTable +
    "` WHERE invoice.month = '" +
    period.start.slice(0, 7).replace("-", "") +
    "' GROUP BY currency";
  return {
    query,
    useLegacySql: false,
    location: account.location,
    maximumBytesBilled: "10000000000",
    timeoutMs: 30000,
  };
}

export async function googleCost(
  request: Request,
  account: NonNullable<Config["googleCloud"]>,
  period: Period,
  token: string,
) {
  const project = account.billingTable.split(".")[0];
  const result = parse(
    await request(`https://bigquery.googleapis.com/bigquery/v2/projects/${project}/queries`, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(googleQuery(account, period)),
    }),
  );
  if (result.jobComplete !== true || result.pageToken || number(result.totalRows) !== 1)
    throw new Error("Incomplete Google Cloud bill");
  const fields = list(list(result.rows)[0]?.f);
  usd(fields[0]?.v);
  return { cost: cents(fields[1]?.v) / 100 };
}
