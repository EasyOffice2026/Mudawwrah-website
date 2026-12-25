# Website feed for the Operation System

This is for the team that builds the restaurant's management system (the "Mudawarah Operation System"). It explains how that system reads the website's sales and orders, so website sales appear in its daily sales, per branch, and in its accounting.

The feed is **read-only**: it cannot change anything on the website. It carries **no customer details** (no names, phone numbers, addresses or notes): only branches, orders, amounts and items.

## 1. Address and key

| | |
|---|---|
| Base address | `https://mudawwrah-website.onrender.com/api` |
| Restaurant | header `x-tenant: mdawra` (Modawarah) |
| Key | header `x-feed-key: <the key>` |

The website developer gives you the key privately (never by e-mail or in a group chat). Each restaurant has its own key: Modawarah's key only reads Modawarah. Keep the key on your server only, never in a web page or a mobile app.

Every answer is JSON. Amounts are in KWD, as numbers with 3 decimals. Times are ISO 8601 in UTC (e.g. `2026-12-25T08:15:00.000Z`); Kuwait is UTC+3.

| Answer | Meaning |
|---|---|
| 200 | OK |
| 400 | The question is wrong (a bad date, cursor or time); the message says what |
| 401 | Missing or wrong key, or a key for another restaurant |
| 429 | More than 60 calls in a minute; wait a minute |

## 2. Branches: `GET /feed/branches`

Use this once to map the website's branches to yours (like the "branch mappings" of your POS connector).

```json
{ "branches": [
  { "id": "0d4c…", "nameEn": "Al Aqeelah", "nameAr": "العقيلة", "code": "AQE", "active": true }
] }
```

`code` is the start of every order number of that branch (an order `AQE20261225-0001` belongs to Al Aqeelah). Map by `id`: names can be changed by the owner, the id never changes.

## 3. A day's figures: `GET /feed/day?date=2026-12-25`

The day is in Kuwait time. Leave `date` out for today. The numbers are the same as the website's Daily report, Reports page and Daily closing for that day, for the whole restaurant (`restaurant`) and for each branch (`branches`).

```json
{
  "date": "2026-12-25",
  "restaurant": {
    "sales":     { "orders": 31, "revenue": 214.75, "averageOrder": 6.927, "paid": 214.75, "unpaid": 0, "methods": [ … ] },
    "cancelled": { "orders": 2, "placed": 33, "rate": 6.1 },
    "channels":  { "WEB": { "orders": 28, "revenue": 190.5 }, "WHATSAPP": { "orders": 3, "revenue": 24.25 } },
    "orderTypes": { … },
    "payments":  { "payments": 31, "total": 220.25, "byMethod": { … }, "refundNeeded": { "count": 1, "total": 5.5 }, "refunded": { "count": 0, "total": 0 }, "net": 214.75, "notPaidOnline": { "count": 0, "total": 0 } },
    "refundNeeded": { "paidAfterCancel": { "count": 1, "total": 5.5 }, "cancelledAfterPaying": { "count": 0, "total": 0 } }
  },
  "branches": [ { "branch": { "id": "…", "code": "AQE", … }, "sales": { … }, "payments": { … }, … } ]
}
```

What the main numbers mean:

- **`sales.revenue`**: the day's sales, by when the order was placed. Cancelled orders are not counted. This is the number for your daily sales "website" column, per branch.
- **`payments.total`**: money taken online that day, by when it was paid (what the Tap dashboard lists for the day).
- **`payments.refundNeeded`**: money taken for orders that were cancelled, still to give back. **`refunded`**: already given back.
- **`payments.net`** = `total − refundNeeded − refunded`: what the restaurant keeps.
- **`channels.WHATSAPP`**: orders placed through the WhatsApp bot; `WEB` is the website.

A day keeps changing until it is over (late deliveries, refunds), so read yesterday again in the morning for the final figures.

## 4. Orders as they change: `GET /feed/orders`

For an order-by-order sync. Orders come oldest change first, a page at a time.

1. First call: `GET /feed/orders?since=2026-12-25T00:00:00%2B03:00&limit=200` (any ISO time; `limit` is 1–200, default 100).
2. Keep calling with `?cursor=<next>` while `more` is `true`.
3. Save the last `next`. Every few minutes, call again with `?cursor=<saved next>`: you get only the orders that changed since. With nothing new, `orders` is empty and the same `next` comes back.

An order appears again each time it changes (confirmed, delivered, cancelled, refunded). Store it by `id` and overwrite the older copy.

```json
{
  "orders": [ {
    "id": "6f1e…",
    "orderNumber": "AQE20261225-0001",
    "createdAt": "2026-12-25T07:26:10.000Z",
    "updatedAt": "2026-12-25T08:02:44.000Z",
    "status": "DELIVERED",
    "channel": "WEB",
    "orderType": "DELIVERY",
    "branch": { "id": "0d4c…", "nameEn": "Al Aqeelah", "code": "AQE" },
    "area": "Al Aqeelah",
    "payment": { "method": "KNET", "status": "PAID", "paidAt": "2026-12-25T07:26:40.000Z", "reference": "chg_…", "refund": null },
    "amounts": { "subtotal": 6.5, "deliveryFee": 0.5, "serviceCharge": 0, "tax": 0, "discount": 0, "tip": 0, "total": 7, "promoCode": null },
    "times": { "confirmed": "…", "preparing": "…", "ready": "…", "outForDelivery": "…", "delivered": "…", "cancelled": null },
    "cancelReason": null,
    "items": [ { "menuItemId": "…", "nameEn": "Chicken Shawarma", "nameAr": "شاورما دجاج", "quantity": 2, "unitPrice": 1.5, "lineTotal": 3 } ]
  } ],
  "more": false,
  "next": "MjAyNi0xMi0yNVQwODowMjo0NC4wMDBafDZmMWUuLi4"
}
```

Values you will see:

| Field | Values |
|---|---|
| `status` | `PENDING` (waiting for the branch), `CONFIRMED`, `PREPARING`, `READY`, `OUT_FOR_DELIVERY`, `REACHED` (the driver is at the door), `DELIVERED`, `CANCELLED` |
| `channel` | `WEB` (website), `WHATSAPP` (WhatsApp bot) |
| `orderType` | `DELIVERY`, `PICKUP` |
| `payment.method` | `KNET`, `CARD`, `APPLE_PAY`, `CASH` (map these like your POS "payment-method mappings") |
| `payment.status` | `PAID`, `UNPAID` (paid on delivery), `FAILED`, `REFUNDED` |
| `payment.refund` | `null`, `NEEDED` (paid for a cancelled order, still to give back), `REFUNDED`, `KEPT` (the order was made after all) |

An online order whose customer has not paid yet is **not** in the feed: it is not an order until it is paid. It appears once paid.

To count sales the same way as the website: leave out `CANCELLED` orders, and count an order on the day of its `createdAt` in Kuwait time.

## 5. Example

```bash
curl -s https://mudawwrah-website.onrender.com/api/feed/day?date=2026-12-25 \
  -H "x-tenant: mdawra" -H "x-feed-key: $FEED_KEY"
```

## 6. Switching it on (website developer)

On the website's Render service, set `OPS_FEED_KEYS` to `mdawra:<a long random key>` (at least 24 characters; for example the output of `openssl rand -hex 32`), save, and let Render restart. Give the key to the Operation System team privately. To stop the feed, or if the key leaks, change or remove it and restart.
