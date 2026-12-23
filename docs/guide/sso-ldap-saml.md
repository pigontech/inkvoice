# Sign in with LDAP, Active Directory or SAML

Inkvoice speaks one sign-in protocol, [OpenID Connect (OIDC)](/guide/configuration#single-sign-on-oidc). LDAP, Active Directory and SAML don't speak it, so a small server goes in between. It checks the password in your directory, or sends people to your SAML provider, and tells Inkvoice who signed in. This page sets that up with two free, self-hosted servers, **Keycloak** and **Authentik**. You need one of them.

<svg viewBox="0 0 640 132" role="img" aria-label="Your directory or SAML provider passes the sign-in to Keycloak or Authentik, which passes it to Inkvoice over OIDC" style="width:100%;height:auto;margin:24px 0" font-size="14" text-anchor="middle" fill="var(--vp-c-text-1)"><g fill="var(--vp-c-bg-soft)" stroke="var(--vp-c-divider)"><rect x="1" y="26" width="168" height="80" rx="10"/><rect x="236" y="26" width="168" height="80" rx="10"/><rect x="471" y="26" width="168" height="80" rx="10"/></g><g stroke="var(--vp-c-text-2)" stroke-width="1.5" fill="none"><path d="M170 66h62m-7-5 7 5-7 5"/><path d="M405 66h62m-7-5 7 5-7 5"/></g><text x="85" y="62">Your directory or</text><text x="85" y="82">SAML provider</text><text x="320" y="62">Keycloak or</text><text x="320" y="82">Authentik</text><text x="555" y="72">Inkvoice</text><g font-size="12" fill="var(--vp-c-text-2)"><text x="201" y="52">LDAP</text><text x="201" y="90">SAML</text><text x="436" y="52">OIDC</text></g></svg>

::: tip You may not need this
Entra ID (Microsoft 365), Google Workspace and Okta speak OIDC themselves. If your people are there, connect Inkvoice [directly](/guide/configuration#single-sign-on-oidc).
:::

::: info What we tried
Keycloak 26.8.4 and Authentik 2026.11.1, each with an OpenLDAP directory and with a SAML provider, in December 2026. The trial ran over `ldap://` in a private network, and without an Active Directory. Where its settings differ, this page says so and links the maker's own instructions.
:::

## Before you start

- **Everything runs on https.** Inkvoice refuses a provider on plain http. In this page Inkvoice is at `https://invoices.example.com` and the sign-in server at `https://login.example.com`, both behind a [reverse proxy](/guide/deployment). Put in your own addresses.
- **An account in the directory that may read it**, its bind DN and password. It needs no right to change anything.
- **An email address for every person** in the directory. Inkvoice lets nobody in without one.
- **The password of your Inkvoice owner account.** Signing in with a password keeps working next to SSO, and it is your way in when the sign-in server is down.
- **The email address on existing accounts.** Someone who already has an Inkvoice account keeps it and its role if the account has the same email address as the directory. Look under **Users** first and add the missing ones.

## Keycloak

### 1. Run it

Keycloak needs a database. This is enough for a start, with your proxy sending `login.example.com` to port 8080:

```yaml
services:
  keycloak:
    image: quay.io/keycloak/keycloak:26.8.4
    command: start
    restart: unless-stopped
    depends_on: [keycloak-db]
    ports:
      - "127.0.0.1:8080:8080"
    environment:
      KC_DB: postgres
      KC_DB_URL: jdbc:postgresql://keycloak-db/keycloak
      KC_DB_USERNAME: keycloak
      KC_DB_PASSWORD: ${KC_DB_PASSWORD}
      KC_HOSTNAME: https://login.example.com
      KC_HTTP_ENABLED: "true"
      KC_PROXY_HEADERS: xforwarded
      KC_BOOTSTRAP_ADMIN_USERNAME: admin
      KC_BOOTSTRAP_ADMIN_PASSWORD: ${KC_ADMIN_PASSWORD}
  keycloak-db:
    image: postgres:18-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: keycloak
      POSTGRES_USER: keycloak
      POSTGRES_PASSWORD: ${KC_DB_PASSWORD}
    volumes:
      - keycloak-db:/var/lib/postgresql
volumes:
  keycloak-db:
```

Put the two passwords in a `.env` file next to it. Keycloak's own pages cover [containers](https://www.keycloak.org/server/containers) and [reverse proxies](https://www.keycloak.org/server/reverseproxy).

Sign in at `https://login.example.com`, open **Manage realms → Create realm** and name the realm, `company` in this page. Stay in that realm for the rest.

### 2. Connect the directory

Open **User federation** and add an LDAP provider.

| Field | OpenLDAP | Active Directory |
|-------|----------|------------------|
| Vendor | Other | Active Directory |
| Connection URL | `ldaps://ldap.example.com` | `ldaps://dc1.example.com` |
| Bind DN | `cn=reader,dc=example,dc=com` | the DN of your read account |
| Edit mode | READ_ONLY | READ_ONLY |
| Users DN | `ou=people,dc=example,dc=com` | the folder with your people |
| Username LDAP attribute | `uid` (filled in) | `cn` is filled in, which is the full name. Use `sAMAccountName` for the short Windows name |
| Search scope | One Level, or Subtree if people sit in folders below | Subtree in most cases |

**Test connection** and **Test authentication** tell you at once whether the address and the account work. If your directory has a certificate from your own authority, Keycloak has to know it first: [Connecting to LDAP over SSL](https://www.keycloak.org/docs/latest/server_admin/#connecting-to-ldap-over-ssl).

Two settings decide whether Inkvoice gets what it needs:

- **Trust Email**, under **Advanced settings**, is off. Turn it **on**. Keycloak then says that the address from the directory is verified. Without that, Inkvoice links nobody to an existing account. Keep the edit mode at READ_ONLY with it, so that people can't type in a colleague's address themselves.
- **User LDAP filter** decides who may sign in at all. To let in one group only, enter for example `(memberOf=cn=inkvoice,ou=groups,dc=example,dc=com)`. Everyone else gets "Invalid username or password." OpenLDAP fills `memberOf` only if its memberof overlay is on.

Save, then choose **Action → Sync all users** and look at the list under **Users**.

With **Vendor: Other** Keycloak reads the first name from `cn`, which is mostly the full name, and people show up as "Ada Berg Berg". Open the **Mappers** tab of the provider, then **first name**, and change **LDAP attribute** to `givenName`.

More in Keycloak's manual: [LDAP and Active Directory](https://www.keycloak.org/docs/latest/server_admin/#_ldap).

### 3. Add Inkvoice as a client

1. **Clients → Create client**. Client type **OpenID Connect**, client ID `inkvoice`.
2. On the next page turn **Client authentication** on. Of the flows only **Standard flow** is needed.
3. **Valid redirect URIs**: `https://invoices.example.com/api/v1/auth/oidc/callback`
4. Save, open the **Credentials** tab and copy the **Client Secret**.

The issuer for Inkvoice is `https://login.example.com/realms/company`. Go on with [Set up Inkvoice](#set-up-inkvoice).

## Authentik

### 1. Run it

Follow Authentik's [Docker Compose installation](https://docs.goauthentik.io/install-config/install/docker-compose/). Version 2026.11 doesn't start without its own address, so the `.env` file also needs:

```ini
AUTHENTIK_WEB__BASE_URL=https://login.example.com
```

### 2. Connect the directory

In the admin interface open **Directory → Federation and Social login → New Source → LDAP Source**. The form comes filled in for Active Directory. For that, follow Authentik's [Active Directory page](https://docs.goauthentik.io/users-sources/sources/directory-sync/active-directory/). For OpenLDAP set:

| Field | Value |
|-------|-------|
| User password writeback | off, Inkvoice doesn't need it |
| Server URI | `ldaps://ldap.example.com` |
| Enable StartTLS | off with `ldaps://`, on with `ldap://` if your server offers it |
| Bind CN, Bind Password | your read account |
| Base DN | `dc=example,dc=com` |
| User Property Mappings | only "OpenLDAP Mapping: uid", "OpenLDAP Mapping: cn" and "LDAP Mapping: mail" |
| Group Property Mappings | only "OpenLDAP Mapping: cn" |
| Additional User DN | `ou=people` |
| Additional Group DN | `ou=groups` |
| User object filter | `(objectClass=inetOrgPerson)` |
| Group object filter | `(objectClass=groupOfUniqueNames)`, or the class of your groups |
| Group membership field | `uniqueMember`, or the field your groups use |
| Object uniqueness field | `entryUUID` |

The first sync starts by itself. Your people and groups then show up under **Directory**.

### 3. Pass on the email as verified

Authentik tells applications that an email address is **not** verified, [since version 2025.10](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/verify-email-address/). For addresses that come from your directory you can say otherwise. Open **Customization → Property Mappings → New Property Mapping → Scope Mapping** and enter:

- Name: `Email from the directory`
- Scope name: `email`
- Expression:

```python
known = request.user.attributes
return {
    "email": request.user.email,
    "email_verified": bool(
        request.user.email
        and (known.get("distinguishedName") or known.get("email_verified"))
    ),
}
```

`distinguishedName` is there only for people who came from the directory. An account somebody made by hand in Authentik stays unverified. The second name, `email_verified`, is for the [SAML part](#with-authentik) below.

::: warning Keep email changes off
Authentik has a setting that lets people change their own email address, under **System → Settings**. It is off by default. Leave it off. Otherwise someone could enter a colleague's address and get into that person's Inkvoice account.
:::

### 4. Add Inkvoice as an application

**Applications → Applications → New Application** opens an assistant:

1. **Application**: name `Inkvoice`, slug `inkvoice`.
2. **Choose a Provider**: OAuth2/OpenID Provider.
3. **Configure Provider**:
   - Authorization flow: `default-provider-authorization-implicit-consent`. The other one asks people for their consent.
   - Client type **Confidential**. Copy the **Client ID** and the **Client Secret**.
   - Grant types: only **Authorization Code** is needed.
   - Redirect URIs: add `https://invoices.example.com/api/v1/auth/oidc/callback` as **Strict**.
   - Signing Key: leave the certificate that is filled in. Without one Inkvoice can't check the answer.
   - Scopes: take out the default email mapping, "OpenID 'email'", and add **Email from the directory**.
4. **Configure Bindings**: to let in one group only, bind that group. Everyone else gets "Permission denied".
5. Check the redirect address on the last page, then **Create Application**.

The issuer for Inkvoice is `https://login.example.com/application/o/inkvoice/`.

## Set up Inkvoice

Add these to Inkvoice's environment and restart it:

| Variable | With Keycloak | With Authentik |
|----------|---------------|----------------|
| `OIDC_ISSUER_URL` | `https://login.example.com/realms/company` | `https://login.example.com/application/o/inkvoice/` |
| `OIDC_CLIENT_ID` | `inkvoice` | the client ID from Authentik |
| `OIDC_CLIENT_SECRET` | the client secret | the client secret |
| `OIDC_PROVIDER_NAME` | `Company login` | `Company login` |
| `PUBLIC_BASE_URL` | `https://invoices.example.com` | `https://invoices.example.com` |

The sign-in page now has a button, **Sign in with Company login**. Try it in a private window, so that you stay signed in as owner in the other one.

Two more variables decide who gets a new account. `OIDC_ALLOWED_DOMAINS=example.com` allows only verified addresses of your domain. `OIDC_AUTO_PROVISION=false` makes no new accounts at all, so only people you added under **Users**, with their email address, can sign in.

### Who gets which role

| The person | What happens at the first sign-in |
|------------|-----------------------------------|
| has an Inkvoice account with the same email address | is linked to that account and keeps its role |
| has an account with [two-factor authentication](/features/two-factor#what-it-does-not-cover) on | is refused. Turn it off, sign in through SSO once, turn it on again |
| has no account | gets a new one with the role **Viewer**, which can look at things and change nothing |

An owner or admin raises the role under **Users**. Groups from your directory don't set roles in Inkvoice. They decide only who gets in, through the filter in Keycloak or the binding in Authentik.

## SAML instead of a directory

If your company signs in through a SAML provider, connect that provider to Keycloak or Authentik in place of the directory. The part between them and Inkvoice stays as above.

### With Keycloak

1. Open **Identity providers** and add **SAML v2.0**. Give it an alias, `office` in this example, and a display name for the button.
2. If your provider publishes its metadata at an address, enter it as **SAML entity descriptor**. If you have a file, turn **Use entity descriptor** off and load it under **Import config from file**. Add the provider.
3. Give your SAML provider these two values, or the metadata file at `https://login.example.com/realms/company/broker/office/endpoint/descriptor`:
   - Entity ID: `https://login.example.com/realms/company`
   - Reply address (ACS): `https://login.example.com/realms/company/broker/office/endpoint`
4. On the **Mappers** tab add an **Attribute Importer** for each of `email`, `firstName` and `lastName`. **Attribute Name** is the name your provider sends, often `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` for the email. **User Attribute Name** is `email`, `firstName` or `lastName`.
5. Turn **Trust Email** on, under **Advanced settings**, if your provider lets nobody choose their own address.

Import all three. If one is missing, Keycloak asks for it at the first sign-in. Someone who changes the email address in that form is no longer verified, and Inkvoice then treats them like a stranger.

### With Authentik

1. Under **System → Certificates**, import the signing certificate of your SAML provider.
2. Under **Customization → Property Mappings**, add a **SAML Source Property Mapping**. The names in it are the ones your provider sends:

   ```python
   claims = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/"
   email = properties.get(claims + "emailaddress")
   first = properties.get(claims + "givenname") or ""
   last = properties.get(claims + "surname") or ""
   return {
       "username": email,
       "email": email,
       "name": f"{first} {last}".strip(),
       "attributes": {"email_verified": bool(email)},
   }
   ```

   The last line makes the address count as verified in the [email mapping](#_3-pass-on-the-email-as-verified) above. Leave it out if people can choose their own address at the provider.
3. **Directory → Federation and Social login → New Source → SAML Source**: a name, the slug `office`, the **SSO URL** of your provider, your certificate as **Verification Certificate** and the mapping from step 2 under **User Property Mappings**. **Promoted** shows a large button instead of a small icon. On the last page leave the login page ticked.
4. Give your SAML provider these two values, or the metadata at the first address:
   - Entity ID: `https://login.example.com/source/saml/office/metadata/`
   - Reply address (ACS): `https://login.example.com/source/saml/office/acs/`

If you let in one group only, these people have to be in it too. More in Authentik's manual: [SAML source](https://docs.goauthentik.io/users-sources/sources/protocols/saml/).

## What it doesn't do

- **When somebody leaves**, block them in the directory and deactivate them under **Users** in Inkvoice. The directory stops the next sign-in, but it can't end a session that is open, which lasts up to [`SESSION_TTL`](/guide/configuration) (an hour by default). Deactivating in Inkvoice works at once.
- **Signing out** of Inkvoice doesn't sign you out of Keycloak or Authentik. The next click on the button may let you in without a password.
- **The mobile app** can't use SSO. It needs the password of the Inkvoice account, which an owner or admin can set under **Users**.
- **Names** are taken over at the first sign-in only. A later change in the directory doesn't reach Inkvoice.
- **Moving to another sign-in server** gives people new accounts. Inkvoice knows a person by the issuer and the ID that the server gives them, and an account that is linked once isn't linked again by its email. The same happens in Keycloak if you remove the imported users or delete the LDAP provider, because everyone gets a new ID.

## Problems and answers

| What you see | Why, and what to do |
|--------------|---------------------|
| Inkvoice doesn't start: "FATAL: OIDC_ISSUER_URL must use https" | The issuer starts with `http://`. Put the sign-in server behind https |
| `{"success":false,"error":"OIDC is not configured correctly"}` after the click on the button | Inkvoice can't read the issuer. Open the issuer address with `/.well-known/openid-configuration` at the end in a browser. "OIDC discovery failed: HTTP 404" in Inkvoice's log means a wrong realm or slug |
| The same message, with "unable to get local issuer certificate" in the log | The sign-in server has a certificate from your own authority. Mount the root certificate into the container and set `NODE_EXTRA_CA_CERTS=/path/to/root.crt` |
| "Invalid parameter: redirect_uri" in Keycloak | The redirect address in the client isn't the one Inkvoice sends. Check it, and set `PUBLIC_BASE_URL` |
| "Sign-in with SSO failed. Please try again or use your password." | Mostly a wrong client secret |
| "Your identity provider did not provide an email address." | The person has no email address in the directory |
| "Your email address could not be verified by the identity provider." | You use `OIDC_ALLOWED_DOMAINS` and the address isn't verified. Turn on **Trust Email** in Keycloak, or use the email mapping in Authentik |
| "Your email domain is not allowed to sign in." | The address is not in a domain of `OIDC_ALLOWED_DOMAINS` |
| "No account exists for you and self-registration is disabled." | `OIDC_AUTO_PROVISION` is `false` and no account has this email address. Add one under **Users** |
| Somebody has a second account, a Viewer | The address wasn't verified, the old account has no email address or another one, or the old account was already linked to another sign-in |
