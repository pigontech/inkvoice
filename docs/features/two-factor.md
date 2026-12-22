# Two-Factor Authentication

With two-factor authentication on, signing in with your password also takes a six-digit code from an authenticator app on your phone. Somebody who learns your password can't get in without it.

Every user turns it on for their own account. Any app that shows time-based codes works, such as Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden or Aegis.

## Turn it on

1. Open the account menu (your name at the bottom of the sidebar) and choose **My account**.
2. Under **Two-factor authentication**, choose **Turn on** and enter your password.
3. Scan the QR code with the authenticator app, or type the key into it. On the phone itself, **Open the authenticator app** does the same.
4. Enter the code the app shows.
5. Save the ten recovery codes. They are shown only once.

Your other browsers and phones are signed out. The Inkvoice mobile app needs a version that asks for the code: an older one shows a message instead of signing in. [API tokens](/api/integrations) keep working.

A setup you don't finish ends after 30 minutes or ten wrong codes. Start again then: the app needs the new key.

## Sign in

Enter your username and password as before, then the code. It is sent by itself after the sixth digit. A code works once, so for a second sign-in within half a minute wait for the next one.

The code step ends after five minutes or five wrong codes, and starts again with the password. After ten wrong codes in a row, codes from the app are refused for 15 minutes, and for twice as long each time after that, up to a day. A recovery code still works during that time.

## Recovery codes

Each recovery code signs you in once without the app. Choose **Use a recovery code** in the code step. Keep them somewhere other than your phone, for example in a password manager or on paper.

**My account** shows how many are left, and Inkvoice tells you when there are three or fewer. **New recovery codes** gives you ten new ones; the old ones stop working.

## A new phone

Turn two-factor authentication off under **My account** with your password and a code from the old phone or a recovery code, then turn it on again with the new one.

## Phone and recovery codes lost

An owner can turn it off for somebody else: **Users**, edit the user, **Turn off two-factor**. Users with the Admin role can do that too, except for owners. The person then signs in with the password alone and can turn it on again. In the list of users, a shield marks everybody who has it on.

If you are the only owner, somebody with access to the server runs the [command for that](/guide/configuration#two-factor-authentication).

Resetting a forgotten password by email leaves two-factor authentication on, and doesn't shorten the wait after wrong codes. A recovery code works during that time.

## What it does not cover

- **SSO and Google sign-in.** The second step belongs to that provider, so turn it on there. An account that has two-factor authentication on is not linked to SSO by its email address alone. To link it, turn two-factor off, sign in with SSO once, and turn it on again.
- **API tokens.** They are made for programs that can't enter a code. Give each one only the scopes it needs, and revoke those you no longer use.
