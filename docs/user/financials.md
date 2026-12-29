# Connect financial accounts to the CEO view

Open **Overview → CEO** for the company. Anyone with access to its shared
records can read the monthly totals. Check the company and account owners
before connecting a provider. The server saves totals, the time it checked
and the names of unavailable sources. Credentials and individual transactions
stay out of the shared records.

## Use Stripe and Mercury through MCP

QuickBooks is optional. On the company host, open **Settings → Tools & connectors**
on web or desktop. Under **Quick connect**, sign in to [Stripe](https://docs.stripe.com/mcp)
and [Mercury](https://docs.mercury.com/docs/connecting-mercury-mcp) with read
access to the company's live accounts. Reuse existing sign-ins if available.

For saved connections, replace the `stripe` and `mercury` entries in the server
configuration below with the following fields. Use each saved connector's ID,
the live Stripe account ID and the Mercury organization ID.

```json
{
  "stripeConnector": { "id": "stripe-xxxx", "account": "acct_..." },
  "mercuryConnector": { "id": "mercury-xxxx", "organization": "your-organization-id" }
}
```

If you signed in under **MCP servers → This project's servers**, use
`"stripeMcpAccount": "acct_..."` and `"mercuryMcpOrganization": "your-organization-id"`
instead. Name these project servers `stripe` and `mercury` and use
`https://mcp.stripe.com` and `https://mcp.mercury.com/mcp` respectively.

Use only one connection per provider. Sync checks the account before reading
transactions. If the session expires, reconnect the same service under
**Tools & connectors**. A different account or missing read permission will
mark that source unavailable.

Stripe sales and Mercury cash flows appear separately. For company profit
and margin without QuickBooks, enter the month's revenue and costs manually.

## Set up the company server

Sync is off by default. It supports one company per server and USD accounts.
On the host running that company's server, have the server administrator
create `secrets/finance.bin` under the server's state directory (normally
`~/.t3/userdata`). Use a private editor and UTF-8 JSON. Restrict the file
to the server user (mode `0600`, directory `0700`). It contains plaintext
credentials. Keep it out of the project, chats and shell history.

Use the company project's ID on that host. Delete every provider entry you
aren't connecting. Replace the remaining placeholders with credentials for
the same business. Use the least access each provider supports.

```json
{
  "projectId": "company-project-id",
  "quickbooks": {
    "realmId": "company-id",
    "clientId": "production-client-id",
    "clientSecret": "production-client-secret",
    "refreshToken": "accounting-oauth-refresh-token"
  },
  "stripe": "restricted-key",
  "mercury": "read-only-token",
  "vercelProject": { "teamId": "team-id", "projectId": "prj_example", "token": "billing-token" },
  "supabase": { "slug": "organization-slug", "token": "management-token" },
  "aws": { "profile": "billing-profile" },
  "googleCloud": {
    "billingTable": "billing-project.dataset.gcp_billing_export_v1_XXXXXX-XXXXXX-XXXXXX",
    "location": "US"
  }
}
```

For a shared Vercel team, use `vercelProject` with the exact project ID.
Only charges tagged to that project count. Shared fees and unallocated
credits are excluded. To include a whole dedicated team, replace that entry
with `"vercel": { "teamId": "team-id", "token": "billing-token" }`.
Choose one scope. Supabase invoices cover the entire organization. Omit
`supabase` when the company should only see one project's expenses.

The server checks the current and previous calendar months at startup and
every six hours using UTC month boundaries. Reopen **CEO** after a refresh.
Compare both months with the provider reports before relying on the figures.
An unavailable source is flagged. A missing month or unchanged timestamp can
also mean invalid configuration or duplicate monthly records.

## Read the figures

- [QuickBooks Online](https://developer.intuit.com/app/developer/qbo/docs/workflows/run-reports) supplies the accrual profit and loss report. Revenue includes other income. Costs equal revenue minus net income. These figures take precedence over manual entries. If the report fails, the view shows any manual totals with a **Manual** label or dashes. You can still edit outcomes and review counts.
- [Stripe](https://docs.stripe.com/api/balance_transactions/list) needs read access to balance transactions. Net sales include refunds and dispute adjustments. Fees appear separately.
- [Mercury](https://docs.mercury.com/reference/listtransactions) shows posted inflows and outflows, including transfers. Use a read-only token.
- [Vercel](https://vercel.com/docs/rest-api/billing/list-focus-billing-charges) shows billed charges for the selected project or team. [Supabase](https://supabase.com/docs/reference/api/v2-list-organization-invoices) shows non-void invoice totals by invoice date. Grant access to the team's billing data and the organization's invoices respectively.
- [AWS](https://docs.aws.amazon.com/cli/latest/reference/ce/get-cost-and-usage.html) uses monthly unblended costs. The server user needs the AWS CLI with a working profile and `ce:GetCostAndUsage`.
- [Google Cloud](https://cloud.google.com/billing/docs/how-to/bq-examples) uses the BigQuery billing export by invoice month, including credits. The server user needs an authenticated `gcloud` CLI, permission to query the table and permission to create query jobs in its project. Each query has a 10 GB billing cap. Cloud billing queries can incur charges.

The dashboard keeps payment, bank and vendor amounts separate from the
company profit calculation so the same expense or sale counts only once.
Current-month figures can change as providers post charges and credits.

## Disconnect or change accounts

Stop the server before editing the file. Use the latest copy because the
server saves rotated QuickBooks refresh tokens. Remove a provider entry
to stop its imports or remove the file to disable all sync. Restart the
server and revoke unused credentials at the provider. Existing monthly
records remain shared. To return a month to manual entry, remove its
`finance` field from the company performance record after disconnecting.
