import { defineConfig } from "vitepress";

export default defineConfig({
  title: "Inkvoice",
  description: "Lightweight, self-hosted invoicing dashboard",
  head: [["link", { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }]],
  cleanUrls: true,
  ignoreDeadLinks: [/localhost/],

  themeConfig: {
    siteTitle: "Inkvoice",
    logo: {
      light: "/inkvoice-mark.svg",
      dark: "/inkvoice-mark-white.svg",
      alt: "Inkvoice",
    },
    nav: [
      { text: "Guide", link: "/guide/" },
      { text: "Features", link: "/features/" },
      { text: "API", link: "/api/" },
      {
        text: "GitHub",
        link: "https://github.com/pigontech/inkvoice",
      },
    ],

    sidebar: [
      {
        text: "Guide",
        items: [
          { text: "Introduction", link: "/guide/" },
          { text: "Getting Started", link: "/guide/getting-started" },
          { text: "Configuration", link: "/guide/configuration" },
          { text: "Deployment", link: "/guide/deployment" },
          { text: "Update to 0.9.0", link: "/guide/update-to-0-9-0" },
          { text: "Mobile App", link: "/guide/mobile-app" },
          { text: "LDAP and SAML Sign-in", link: "/guide/sso-ldap-saml" },
          { text: "Moving from Cloud", link: "/guide/move-from-cloud" },
          { text: "Migrate from Crater", link: "/guide/migrate-from-crater" },
          { text: "Migrate from InvoiceShelf", link: "/guide/migrate-from-invoiceshelf" },
          { text: "Migrate from Invoice Ninja", link: "/guide/migrate-from-invoice-ninja" },
          { text: "Migrate from Harvest", link: "/guide/migrate-from-harvest" },
          { text: "Migrate from FreshBooks", link: "/guide/migrate-from-freshbooks" },
          { text: "Migrate from InvoicePlane", link: "/guide/migrate-from-invoiceplane" },
          { text: "Migrate from Akaunting", link: "/guide/migrate-from-akaunting" },
        ],
      },
      {
        text: "Features",
        items: [
          { text: "Overview", link: "/features/" },
          { text: "Invoices", link: "/features/invoices" },
          { text: "Quotes", link: "/features/quotes" },
          { text: "Customers", link: "/features/customers" },
          { text: "Products", link: "/features/products" },
          { text: "Recurring Invoices", link: "/features/recurring" },
          { text: "Expenses", link: "/features/expenses" },
          { text: "Custom Fields", link: "/features/custom-fields" },
          { text: "Tags", link: "/features/tags" },
          { text: "Templates", link: "/features/templates" },
          { text: "Reports", link: "/features/reports" },
          { text: "Accounting Export", link: "/features/accounting-export" },
          { text: "Online Payments", link: "/features/payments" },
          { text: "E-Invoicing (E-Rechnung)", link: "/features/e-invoicing" },
          { text: "PEPPOL Transport", link: "/features/peppol-transport" },
          { text: "France E-Invoicing", link: "/features/france-e-invoicing" },
          { text: "Plugins", link: "/features/plugins" },
          { text: "Themes", link: "/features/themes" },
          { text: "Two-Factor Authentication", link: "/features/two-factor" },
        ],
      },
      {
        text: "API Reference",
        items: [
          { text: "Overview", link: "/api/" },
          { text: "Authentication", link: "/api/authentication" },
          { text: "Invoices", link: "/api/invoices" },
          { text: "Recurring Invoices", link: "/api/recurring-invoices" },
          { text: "Quotes", link: "/api/quotes" },
          { text: "Customers", link: "/api/customers" },
          { text: "Products", link: "/api/products" },
          { text: "Expenses", link: "/api/expenses" },
          { text: "Custom Fields", link: "/api/custom-fields" },
          { text: "Templates", link: "/api/templates" },
          { text: "Settings", link: "/api/settings" },
          { text: "Reports", link: "/api/reports" },
          { text: "Integrations", link: "/api/integrations" },
          { text: "Webhooks", link: "/api/webhooks" },
          { text: "MCP server", link: "/api/mcp" },
          { text: "Mobile app", link: "/api/mobile" },
        ],
      },
      {
        text: "Development",
        items: [{ text: "Contributing", link: "/development/" }],
      },
    ],

    socialLinks: [
      { icon: "github", link: "https://github.com/pigontech/inkvoice" },
    ],

    footer: {
      message: "Released under the MIT License.",
      copyright: "Copyright &copy; 2026 Inkvoice",
    },

    search: {
      provider: "local",
    },

    editLink: {
      pattern:
        "https://github.com/pigontech/inkvoice/edit/main/docs/:path",
      text: "Edit this page on GitHub",
    },
  },
});
