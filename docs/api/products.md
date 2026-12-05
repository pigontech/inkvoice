# Products API

## List Products

```
GET /api/v1/products
```

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `category` | string | Filter by category name |
| `active` | boolean | `true` for active products, `false` for inactive ones |
| `search` | string | Search by name or SKU |
| `page` | number | Page number |
| `limit` | number | Items per page |

## Count Products by Category

```
GET /api/v1/products/counts
```

Takes the list's `search` and returns how many products match it in each
category (by category name, custom categories included), plus the size of the
whole list. A `category` in the query is ignored.

```json
{
  "success": true,
  "data": {
    "by_category": { "service": 6, "goods": 3, "Hardware": 2 },
    "total": 11
  }
}
```

## Create Product

```
POST /api/v1/products
```

**Request Body:**

```json
{
  "name": "Web Development",
  "description": "Full-stack web development services",
  "sku": "WEB-DEV-001",
  "unit_price": 150,
  "unit": "hour",
  "category": "service",
  "tax_id": "tax-uuid"
}
```

## Get Product

```
GET /api/v1/products/:id
```

## Update Product

```
PUT /api/v1/products/:id
```

## Delete Product

```
DELETE /api/v1/products/:id
```

Products in use on invoices are deactivated instead of deleted.

## Reactivate Product

```
POST /api/v1/products/:id/reactivate
```

## Product Usage

```
GET /api/v1/products/:id/usage
```

Returns a summary of which invoices use this product.

## Export CSV

```
GET /api/v1/products/export/csv
```

## Categories

```
GET    /api/v1/products/categories
POST   /api/v1/products/categories
PUT    /api/v1/products/categories/:id
DELETE /api/v1/products/categories/:id
```

## Units

```
GET    /api/v1/products/units
POST   /api/v1/products/units
PUT    /api/v1/products/units/:id
DELETE /api/v1/products/units/:id
```

## Batch Operations

```
POST /api/v1/products/batch
```
