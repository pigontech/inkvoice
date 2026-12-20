# Themes

Inkvoice comes in three color themes. Both have a light and a dark version.

| Theme | Look |
|-------|------|
| **Classic** | Cool gray with a blue accent. The default. |
| **Highlighter** | Graphite on paper with one marker yellow. |
| **Classic (Higher Contrast)** | Classic blue with more contrast: a slate ground, clearer borders and darker secondary text. |

A theme changes the app only. The design of your invoices and quotes is set by [Templates](/features/templates).

## The theme for your install

An admin picks the theme for everyone under **Settings**, **General**, **Theme**, then saves.

That theme is what every user sees unless they picked their own. It is also what people see before they sign in:

- the sign-in page
- the customer portal
- shared invoice and quote pages

A new install uses Classic.

## Your own theme

Open the account menu (your name at the bottom of the sidebar) and choose under **Theme**:

- **Default** follows the theme of your install. The name in parentheses says which one that is right now.
- **Classic**, **Highlighter** or **Classic (Higher Contrast)** keeps that theme for you, whatever the install uses.

Your own choice is saved in the browser you made it in, so another browser or device starts on the install theme again. Choose **Default** to go back to it at any time.

## Light and dark

Light, dark and automatic (follow the operating system) is a separate switch at the bottom of the sidebar. It works the same with both themes.

## How a browser decides

1. Your own choice in that browser, if you made one.
2. Otherwise the theme of the install.
3. Otherwise Classic.

A browser remembers the install theme from its last visit, so pages open in the right colors straight away. When an admin changes the theme, other browsers pick it up the next time they load the app.

## API

- The install theme is the `default_palette` setting (`classic`, `highlighter` or `classic-high-contrast`), see the [Settings API](/api/settings#install-theme).
- `GET /api/v1/public/config` reports the theme in effect as `default_palette`, without authentication.
