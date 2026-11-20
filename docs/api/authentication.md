# Authentication

## Login

```
POST /api/v1/auth/login
```

Authenticate and receive a JWT token.

**Request Body:**

```json
{
  "username": "admin",
  "password": "your-password"
}
```

**Response:**

```json
{
  "success": true,
  "data": {
    "token": "eyJhbG...",
    "user": {
      "id": "abc123",
      "username": "admin",
      "email": "admin@example.com",
      "display_name": "Admin",
      "is_admin": true
    }
  }
}
```

The token is also set as an HTTP-only cookie.

## Logout

```
POST /api/v1/auth/logout
```

Clears the authentication cookie.

## Current User

```
GET /api/v1/auth/me
```

Returns the currently authenticated user's profile.

**Response:**

```json
{
  "success": true,
  "data": {
    "id": "abc123",
    "username": "viewer",
    "email": "viewer@example.com",
    "display_name": "Viewer",
    "is_admin": false,
    "role": "Viewer",
    "permissions": [],
    "access": {
      "invoices": ["read", "export"],
      "customers": ["read", "export"],
      "products": ["read", "export"],
      "expenses": ["read", "export"],
      "templates": ["read"],
      "settings": ["read"],
      "tax_definitions": ["read"],
      "users": []
    }
  }
}
```

`access` lists what the user may do on each resource (`read`, `create`,
`update`, `delete`, `publish`, `void`, `export`), worked out from their role
and any per-user `permissions`. Use it to hide actions a user cannot take; the
server checks every request regardless and answers `403 Forbidden` otherwise.
Quotes and recurring invoices count as `invoices`. The login response carries
the same user object.

## Rate Limiting

The login endpoint is rate-limited by default. After `RATE_LIMIT_MAX_ATTEMPTS` failed attempts within `RATE_LIMIT_WINDOW` seconds, further attempts are blocked.
