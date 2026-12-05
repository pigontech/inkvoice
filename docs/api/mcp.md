# MCP server (AI assistants)

Inkvoice includes an [MCP](https://modelcontextprotocol.io) server, so an AI
assistant can look up customers, create and send invoices and record payments
for you. It works the same on a self-hosted install and on Inkvoice Cloud.

- **Endpoint:** `https://your-inkvoice.example.com/api/v1/mcp`
- **Transport:** Streamable HTTP, stateless (JSON responses, no server stream)
- **Auth:** an [API token](/api/integrations#_1-generate-an-api-token) as
  `Authorization: Bearer ink_…`. A browser session does not work here.

## Connect a client

Claude Code:

```bash
claude mcp add --transport http inkvoice https://your-inkvoice.example.com/api/v1/mcp \
  --header "Authorization: Bearer ink_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

Cursor (`.cursor/mcp.json`) and other clients that take a URL and headers:

```json
{
  "mcpServers": {
    "inkvoice": {
      "url": "https://your-inkvoice.example.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer ink_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }
    }
  }
}
```

Connectors added in the claude.ai or ChatGPT web apps sign in with OAuth, which
this server does not offer yet.

## Tools

| Tool | What it does | REST call |
|---|---|---|
| `list_invoices` | Invoices, filtered by status, customer, dates or a search | `GET /invoices` |
| `get_invoice` | One invoice, with items, payments and `first_viewed_at` | `GET /invoices/:id` |
| `create_invoice` | A draft invoice; the issue date defaults to today | `POST /invoices` |
| `send_invoice` | Email it to the customer; again on an unpaid one to chase it | `POST /invoices/:id/send` |
| `mark_invoice_sent` | Finalise a draft without emailing it | `POST /invoices/:id/mark-sent` |
| `record_payment` | Record money received; the payment date defaults to today | `POST /invoices/:id/payments` |
| `list_customers` | Customers, with a search on name and email | `GET /customers` |
| `get_customer` | One customer | `GET /customers/:id` |
| `create_customer` | Add a customer | `POST /customers` |
| `list_products` | Products and services with prices | `GET /products` |

Each tool is a call to the REST endpoint in the last column, made with your
token. The token's [scopes](/api/integrations#_3-scopes) and its owner's role
apply exactly as they do to that call: a token with only `invoices:read` can
list invoices but not create them, and a Viewer's token is read-only. A refused
or invalid call comes back as a tool error with the REST status and message, for
example `Error 403: API token is missing the 'customers:write' scope`.

To give an assistant read-only access, create a token with only the `read`
scopes it needs.
