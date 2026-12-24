# Mobile App for iPhone and Android

The Inkvoice app connects to the server you run yourself, or to Inkvoice Cloud. It is free on the [App Store](https://apps.apple.com/app/id6821815185) and on [Google Play](https://play.google.com/store/apps/details?id=com.pigontech.inkvoice), in English, Turkish, German, French and Spanish. The server is open source, the app is not.

With it you create and share invoices and quotes, record payments, log expenses with a receipt photo, look up customers and their balance, and track time if the [Time Tracking plugin](/features/plugins) is on. To look around first, choose **Try the demo workspace** on the first screen. That needs neither a server nor an account.

## What the server needs

- **Inkvoice 0.3.1 or newer.** Some functions of the app only show up with a newer server.
- **An https address with a valid certificate**, such as `https://invoices.example.com`. The app refuses plain http, also inside your own network, and a self-signed certificate. [Reverse Proxy](/guide/deployment#reverse-proxy) has examples for Nginx and Caddy.
- **Inkvoice at the root of that address.** The app keeps the host and the port and drops a path behind them.
- **No other login in front of it.** The app can't get past the login page of Authelia, Authentik or Cloudflare Access. Let requests to `/api/v1/` through without that login (Inkvoice still asks for its own), or reach the server over a VPN instead.

The server doesn't have to be on the public internet. A phone in the same VPN reaches it as well, as long as the address uses https. With [Tailscale](https://tailscale.com/docs/reference/tailscale-cli/serve), one command on the server sets up such an address with its certificate, for your own devices only:

```bash
tailscale serve --bg 3000
```

## Connect and sign in

1. Choose **Connect my own server** and enter the address.
2. The app checks the connection and shows the version of the server.
3. Enter your username and password. With [two-factor authentication](/features/two-factor) on, the code comes next. That takes version 1.3.0 of the app or newer.

[Single sign-on](/guide/configuration#single-sign-on-oidc) works in the browser only. Somebody whose account was created by single sign-on has no password yet: they choose **Forgot password?** on the sign-in page of the web app, which is there once the server can send email, or an owner or Admin sets a password for them under **Users**.

## Without a connection

The app keeps an encrypted copy of your invoices, quotes, customers and expenses on the phone. You can look things up in it for seven days after the last sync. New expenses wait on the phone and go to the server once it can be reached. Everything else that changes something needs the connection.

## Push notifications

They come from Inkvoice Cloud only. Your own server can send an email to your company address instead when a client opens an invoice, answers a quote or writes a message (**Settings > Email > Notifications**), or [call a webhook](/api/integrations#webhooks-push-instead-of-poll).

## Sign out a lost phone

Open **My account** in the web app (your name at the bottom of the sidebar) and find the phone under **Signed-in devices**. Signing it out works at once. A phone that isn't used for 90 days is signed out by itself, unless you set [`DEVICE_SESSION_IDLE_DAYS`](/guide/configuration) to another number.

## When the app can't connect

| What the app says | What to check |
|-------------------|---------------|
| This address uses plain HTTP. The app only connects over HTTPS. | Put a [reverse proxy](/guide/deployment#reverse-proxy) with a certificate in front of Inkvoice |
| Couldn't reach this address. | Open the address in the phone's browser. If that fails too, the phone isn't in the right network or VPN. If the browser warns about the certificate, the app refuses it. If a login page other than Inkvoice's opens, that one is in the way |
| This address doesn't look like an Inkvoice server. | Something else answers there, or a proxy refuses `/api/v1/` |
| This server needs an update | Update Inkvoice to 0.3.1 or newer |

For the requests behind the sign-in, see [Mobile App in the API reference](/api/mobile).
