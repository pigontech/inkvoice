# Deployment

Inkvoice ships as a single Docker container that serves both the API and the frontend. It works with any platform that supports Docker.

## Dokploy

Inkvoice is an [official Dokploy template](https://dokploy.com/templates/inkvoice). That is the one-click path.

1. Install [Dokploy](https://dokploy.com) on your server if you haven't already.
2. In your Dokploy panel, open a project and click **Create Service → Template**.
3. Search for **Inkvoice** and click **Create**.
4. Deploy. Dokploy generates `ADMIN_PASS` and `JWT_SECRET`, mounts `/app/data`, and routes a domain to port `3000`.
5. Sign in as `admin` with the generated password (under the service's environment variables).

The catalog template ships `COOKIE_SECURE=false` so login works on Dokploy's auto-generated HTTP domain. After you attach an HTTPS custom domain, set `COOKIE_SECURE=true` and `ENABLE_HSTS=true`.

The catalog template pins a specific release tag, which can trail the newest release. Check the image tag in the Compose service and bump it if it is behind.

To deploy a fork or a custom tag instead of the catalog template, add a Compose/Docker service from this repo, expose port `3000`, mount `/app/data`, and set:

- `ADMIN_USER` — your admin username
- `ADMIN_PASS` — a strong password
- `JWT_SECRET` — a random string (32+ characters)

::: tip
Generate a random JWT secret:
```bash
openssl rand -base64 48
```
:::

## Coolify

1. Create a new resource from a **Public Repository** and paste this repo's URL
2. Pick the **Dockerfile** build pack (the repo root `Dockerfile`) and set the port to `3000`
3. Add a persistent storage volume on `/app/data` (without it, every deploy wipes the database)
4. Set at least `JWT_SECRET` (32+ chars), `ADMIN_PASS` and `COOKIE_SECURE=true`
5. Attach a domain so Coolify issues a Let's Encrypt certificate, then set `ENABLE_HSTS=true`
6. Point the health check at `/health` and deploy

## Unraid

Inkvoice is in Unraid's Community Applications store.

1. Open the **Apps** tab, search for **Inkvoice** and click **Install**.
2. Set `JWT_SECRET` (a random string of 32 or more characters, for example from `openssl rand -hex 32` in the Unraid terminal) and `ADMIN_PASS`.
3. Apply, open the Web UI and sign in as `admin`.

Data lives in `/mnt/user/appdata/inkvoice`. The template keeps `COOKIE_SECURE=false` so sign-in works over plain http on your LAN. Behind an https reverse proxy, set it to `true` and set `PUBLIC_BASE_URL` to the public address. The template source is [pigontech/unraid-templates](https://github.com/pigontech/unraid-templates).

## Umbrel

Inkvoice has a community app store for umbrelOS.

1. Open the **App Store** on your Umbrel, open the menu in the top right corner and choose **Community App Stores**.
2. Add `https://github.com/pigontech/umbrel-app-store`.
3. Open the **Inkvoice App Store** and install **Inkvoice**.
4. Sign in as `admin` with the password Umbrel shows for the app.

Data lives in the app's data folder and is part of Umbrel backups. Umbrel serves apps over plain http on your network. The [mobile app](/guide/mobile-app) needs https even at home. For it, and to let clients open invoice links, put Inkvoice behind your own https reverse proxy or tunnel.

## Plain Docker

```bash
docker run -d \
  --name inkvoice \
  -p 3000:3000 \
  -v invoice-data:/app/data \
  -e ADMIN_USER=admin \
  -e ADMIN_PASS=your-strong-password \
  -e JWT_SECRET=your-random-secret-at-least-32-chars \
  ghcr.io/pigontech/inkvoice:latest
```

### Which image tag

| Tag | What you get |
|---|---|
| `latest` | The newest release. It moves with every new version |
| `0.9` | The newest release of 0.9, so fixes but no new features |
| `0.9.0` | Exactly this release |
| `edge` | The current state of `main`, before it is released. Only for trying things out |

Up to version 0.7.1, `latest` was the state of `main`, as `edge` is now.

An update can change the database, and an older version can't read it after that. So make a [backup](#backups) before you update, whatever tag you use, and read the [release notes](https://github.com/pigontech/inkvoice/releases).

## Reverse Proxy

Inkvoice runs on a single port (default 3000). Place it behind your preferred reverse proxy for SSL termination.

### Nginx

```nginx
server {
    listen 443 ssl;
    server_name invoices.example.com;

    ssl_certificate /etc/ssl/certs/your-cert.pem;
    ssl_certificate_key /etc/ssl/private/your-key.pem;

    # Nginx refuses uploads over 1 MB otherwise: files, receipts, backups to import
    # (up to 100 MB) and a database to restore (up to 500 MB).
    client_max_body_size 510m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Login rate limits use the address the proxy appends to `X-Forwarded-For`. That
header is believed only from a proxy on a loopback or private address
(`TRUST_PROXY=private`, the default). A proxy on another public host needs
`TRUST_PROXY=true`; behind Cloudflare, with the origin closed to everyone else,
use `TRUST_PROXY=cloudflare`. On Railway, use `TRUST_PROXY=x-real-ip`: Railway
adds a server of its own to `X-Forwarded-For`, so without it a few wrong
passwords of one visitor lock everybody out for 15 minutes. Elsewhere, use it
only when the proxy sets `X-Real-IP` itself, as the one above does, or visitors
can choose their own address. Set `PUBLIC_BASE_URL=https://invoices.example.com`
too, so e-mailed and payment links point at the public address.

With the bundled `docker-compose.yml`, port 3000 is published on every host
address, so anyone can reach Inkvoice over plain http around the proxy. When the
proxy runs on the same host, set `HOST_BIND_ADDRESS=127.0.0.1` in `.env` and run
`docker compose up -d`: the port is then open to the host only. A proxy in a
container on a shared Docker network (Traefik in Dokploy or Coolify, for
example) reaches the container directly and does not use this port at all.
Docker publishes ports past host firewalls such as ufw, so a firewall rule alone
does not close it.

### Caddy

```
invoices.example.com {
    reverse_proxy localhost:3000
}
```

## Backups

All of your data lives in one SQLite database at `DATABASE_PATH` (default in the container: `/app/data/invoice.db`). While the app runs, the newest changes are in a second file next to it, `invoice.db-wal`, so a copy of `invoice.db` alone can miss them. Use the backup command instead. It writes a complete copy to a new file while the app runs, and never overwrites one.

::: tip
The command is in every version after 0.7.1. On an older one, download the database under **Settings → Data**, or [copy the files by hand](#copying-the-files-by-hand).
:::

With Docker, save this as `backup-inkvoice.sh` on the host:

```bash
#!/bin/sh
set -eu
file="inkvoice-$(date +%F-%H%M).db"
trap 'docker exec inkvoice rm -f "/tmp/$file"' EXIT
docker exec --user bun inkvoice bun run packages/backend/src/scripts/backup.ts "/tmp/$file"
docker cp "inkvoice:/tmp/$file" "${1:-.}/"
```

`inkvoice` is the name of the container. Docker Compose, Dokploy and Coolify pick another one, which `docker ps` shows. `sh backup-inkvoice.sh /srv/backups` puts the copy in that folder, and a line in the crontab of a user who may run `docker` does it every night:

```
15 3 * * * sh /srv/backup-inkvoice.sh /srv/backups
```

Without Docker, run this in the Inkvoice folder. It reads the same `.env` as the app; if you set `DATABASE_PATH` somewhere else, such as in a systemd unit, set it here too. Give the full path of the new file:

```bash
bun run backup "/srv/backups/inkvoice-$(date +%F).db"
```

For cron, `scripts/backup.sh /srv/backups` does the same under a dated name and removes its copies that are older than 30 days (`BACKUP_RETENTION_DAYS`).

The copy is the whole database, with everything the download in **Settings → Data** holds. Keep it as safe as the server: besides your customers' data it has the password hashes, the links that open invoices and the customer portal, and the addresses of your webhooks. What you set through environment variables, such as `JWT_SECRET` and the SMTP password, is not in it, so keep a copy of those too.

### Copying the files by hand

Stop the app first, then copy the whole data folder, so that `invoice.db`, `invoice.db-wal` and `invoice.db-shm` stay together:

```bash
# Plain `docker run` creates the volume `invoice-data`; Docker Compose prefixes
# it with the project name, for example `inkvoice_invoice-data`.
# Check with: docker volume ls
docker stop inkvoice
docker run --rm -v invoice-data:/data:ro -v "$(pwd)":/backup \
  alpine cp -r /data "/backup/inkvoice-data-$(date +%F)"
docker start inkvoice
```

### Restore

An owner can also download the database under **Settings → Data** and put it back there with **Restore from backup**, on the same install or on another one. A backup can be up to 500 MB. The current database stays in the data folder under the name `invoice.db.replaced-<date>`, so the disk needs room for both.

A proxy in front has to let the whole file through. Nginx needs the `client_max_body_size` above; Caddy and Traefik have no limit unless you set one. Cloudflare takes at most 100 MB on its Free and Pro plans. For a larger database, stop the app, move `invoice.db`, `invoice.db-wal` and `invoice.db-shm` out of the data folder, copy the backup there as `invoice.db` and start the app again. If you copied the files by hand, put back all the ones that were there.

## Updating

Make a [backup](#backups) first. If you pinned a [tag](#which-image-tag), change it in your `docker-compose.yml`. Then:

```bash
docker compose pull
docker compose up -d
```

Without Docker, stop the app, run `git pull`, `bun install` and `bun run build` in the Inkvoice folder, and start it again with `bun run start`. You need Bun 1.4.4 or newer: `bun --version` shows yours, and `bun upgrade` brings the newest.

What changes with 0.9.0 is in [Update to 0.9.0](/guide/update-to-0-9-0).

Database migrations run automatically on startup. Before they change the database, the app puts a copy of it into the data folder, `invoice.db.backup-<date>-schema-<number>`, and keeps the last five. The copy needs as much free space as the database. If an update goes wrong and you have no backup of your own, stop the app, move `invoice.db`, `invoice.db-wal` and `invoice.db-shm` out of the data folder, copy that file there as `invoice.db`, and start the version you had before.
