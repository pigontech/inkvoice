# Quotes API

## List Quotes

```
GET /api/v1/quotes
```

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `status` | string | Filter by status (`draft`, `sent`, `accepted`, `rejected`, `expired`, `converted`) |
| `customer_id` | string | Filter by customer |
| `from` | string | Issued on or after this date (ISO 8601) |
| `to` | string | Issued on or before this date (ISO 8601) |
| `search` | string | Search in quote number and customer name |
| `page` | number | Page number |
| `limit` | number | Items per page |

Draft and sent quotes whose `valid_until` date has passed are marked `expired`
before the list is read.

## Count Quotes by Status

```
GET /api/v1/quotes/counts
```

Takes the list's `customer_id`, `from`, `to` and `search` filters and returns
how many quotes match them in each status, plus the size of the whole list. A
`status` in the query is ignored. The trash is not counted.

```json
{
  "success": true,
  "data": {
    "by_status": {
      "draft": 2,
      "sent": 3,
      "accepted": 1,
      "rejected": 0,
      "expired": 1,
      "converted": 4
    },
    "total": 11
  }
}
```

## Create Quote

```
POST /api/v1/quotes
```

**Request Body:**

```json
{
  "customer_id": "customer-uuid",
  "issue_date": "2026-01-15",
  "valid_until": "2026-02-15",
  "currency": "USD",
  "notes": "This quote is valid for 30 days",
  "items": [
    {
      "description": "Website Redesign",
      "quantity": 1,
      "unit_price": 5000,
      "unit": "lump_sum"
    }
  ]
}
```

## Get Quote

```
GET /api/v1/quotes/:id
```

## Update Quote

```
PUT /api/v1/quotes/:id
```

## Delete Quote

```
DELETE /api/v1/quotes/:id
```

## Publish

```
POST /api/v1/quotes/:id/publish
```

## Send by Email

```
POST /api/v1/quotes/:id/send
```

## Accept

```
POST /api/v1/quotes/:id/accept
```

## Reject

```
POST /api/v1/quotes/:id/reject
```

## Duplicate

```
POST /api/v1/quotes/:id/duplicate
```

## Convert to Invoice

```
POST /api/v1/quotes/:id/convert
```

Creates a new draft invoice from the accepted quote.

## Next Quote Number

```
GET /api/v1/quotes/next-number
```
