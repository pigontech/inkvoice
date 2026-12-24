# Getting Started

## Docker (Recommended)

The fastest way to run Inkvoice is with Docker Compose.

### 1. Generate a signing secret

```bash
openssl rand -base64 48
```

Inkvoice refuses to start without `JWT_SECRET`, and it must be at least 32
characters. Keep the output for the next step. It also refuses to create the
first admin account without an `ADMIN_PASS` of your own.

### 2. Create a `docker-compose.yml`

```yaml
services:
  app:
    image: ghcr.io/pigontech/inkvoice:latest
    ports:
      - "3000:3000"
    volumes:
      - invoice-data:/app/data
    environment:
      ADMIN_USER: admin
      ADMIN_PASS: pick-a-strong-password
      JWT_SECRET: paste-the-openssl-output-here
      # Serving over plain HTTP? Keep this false. It defaults to true, which
      # marks the session cookie Secure, and browsers then drop it on any
      # non-HTTPS address other than localhost, so logins silently fail.
      COOKIE_SECURE: "false"
    restart: unless-stopped
    # Bun sizes its heap to the memory it can see, so keep this cap.
    mem_limit: 512m

volumes:
  invoice-data:
```

### 3. Start it

```bash
docker compose up -d
```

### 4. Open the app

Navigate to [http://localhost:3000](http://localhost:3000) and log in with the credentials you set above.

The first sign-in opens a short [first setup](#first-setup).

::: tip
Putting this on the public internet? Terminate TLS in front of it, then switch to
`COOKIE_SECURE: "true"` and add `ENABLE_HSTS: "true"`.
:::

The `latest` tag is the newest release. To choose yourself when to update, pin a release tag such as
`ghcr.io/pigontech/inkvoice:0.8.0`. See [Which image tag](/guide/deployment#which-image-tag).

## First setup

After the first sign-in Inkvoice asks for what an invoice needs, in four steps. Everything is
optional and can be changed later in **Settings**.

1. **Your business:** name, country, address and tax number. The country starts with the one of your
   browser's time zone. The name of the tax number is the one your country uses, and in Germany there
   is a field for the Steuernummer too.
2. **Tax and currency:** the tax rates of your country. If you charge the tax, the standard rate is
   ticked, and only ticked rates are created. The first of them is the one new invoice lines start
   with. Some places have other rates than the rest of their country, such as Madeira or Réunion:
   the list follows your postal code. Where one rate can't be right for everybody, such as in the
   United States, Canada or India, you type the name and the rate of your tax.

   If you charge no tax, say so, and check the sentence that goes into the notes of your new
   invoices. The one that is proposed is for small businesses: if you are exempt for another reason,
   write that reason instead. In Germany a sentence that names § 19 UStG also turns on the
   Kleinunternehmer setting for e-invoices. Any other reason, and any in the rest of the EU, creates a
   tax of 0% with the sentence as its name, so an e-invoice says that you are exempt, and why. Take the
   sentence out of an invoice for a service to a business in another country: there the customer
   usually owes the VAT (reverse charge).
3. **Logo.**
4. **Your first customer.**

**Skip setup** closes it on any step and keeps the steps before it. If you skip the first one, the
region, the formats and the currency follow the country that was detected, there is no tax rate, and
your first invoice asks once which country your business is in.

## Manual Setup

If you prefer to run Inkvoice without Docker:

### Prerequisites

- [Bun](https://bun.sh) (latest stable)

### 1. Clone the repository

```bash
git clone https://github.com/pigontech/inkvoice.git
cd inkvoice
```

### 2. Install dependencies

```bash
bun install
```

### 3. Configure environment

```bash
cp .env.example .env
```

Edit `.env` with your settings. `bun run start` needs at least `JWT_SECRET` and
`ADMIN_PASS`. A variable set in the shell wins over the file. See
[Configuration](./configuration) for all options.

### 4. Start the development server

```bash
# Start both backend and frontend
bun run dev

# Or start them separately
bun run dev:backend   # API on port 3000
bun run dev:frontend  # Vite dev server on port 5173
```

### 5. Build for production

```bash
bun run build
bun run start
```

This builds the frontend to static files and starts the Hono server on port 3000.
