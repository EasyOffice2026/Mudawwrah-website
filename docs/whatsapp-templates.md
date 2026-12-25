# WhatsApp order updates: templates to approve in Meta

This is for the person at the restaurant who manages the WhatsApp Business account in Meta (WhatsApp Manager). It takes about 15 minutes, then Meta reviews the templates (usually within a day).

## Why this is needed

The website sends the customer a WhatsApp message at every step of the order: confirmed, being prepared, on the way, delivered. WhatsApp only delivers a normal message if the customer wrote to the restaurant in the last 24 hours. A customer who ordered on the website never wrote, so today those messages do not arrive.

Messages that Meta has approved in advance ("templates") always arrive. With the two templates below, every customer gets the updates, and the "on the way" message has a button that opens the map with the driver.

## Before you start

- The WhatsApp Business account is verified (done).
- The phone number that sends the messages is added to the account.
- A payment card is on the WhatsApp account: Meta charges a small fee per template message.

## Step 1: Create template "order_update"

WhatsApp Manager → **Message templates** → **Create template**.

| Field | Value |
|---|---|
| Category | **Utility** |
| Name | `order_update` |
| Languages | **Arabic** and **English** (add both to the same template) |

**Body, Arabic:**

```
طلبك {{1}} {{2}}. شكراً لطلبك من مطعمنا.
```

**Body, English:**

```
Your order {{1}} is {{2}}. Thank you for ordering from us.
```

Sample values (Meta asks for them): `{{1}}` = `AQE20261225-0001`, `{{2}}` = `تم تأكيده` (Arabic) / `confirmed` (English).

No header, no footer, no buttons. Submit.

## Step 2: Create template "order_on_the_way"

| Field | Value |
|---|---|
| Category | **Utility** |
| Name | `order_on_the_way` |
| Languages | **Arabic** and **English** |

**Body, Arabic:**

```
طلبك {{1}} طلع للتوصيل 🛵 تابع المندوب على الخريطة من الزر تحت.
```

**Body, English:**

```
Your order {{1}} is on its way 🛵 Follow the driver on the map with the button below.
```

Sample value: `{{1}}` = `AQE20261225-0001`.

**Button:** type **Visit website**, **Dynamic** URL.

| | Arabic | English |
|---|---|---|
| Button text | `تتبع طلبك` | `Track your order` |
| URL | `https://www.madawarah.com/track/{{1}}` | `https://www.madawarah.com/track/{{1}}` |
| Sample | `https://www.madawarah.com/track/7a1c0000-0000-4000-8000-000000000001` | same |

Submit.

## Step 3: Send these to the developer

When both show **Active** (approved):

1. The two template names: `order_update` and `order_on_the_way` (or the names you used, if Meta asked for different ones).
2. The **Phone number ID** of the sending number (WhatsApp Manager → Phone numbers, or the API Setup page of the Meta app).
3. The **access token** of the Meta app (a permanent "system user" token). Send it privately to the developer only, never in a group chat or by e-mail, because it can send messages as the restaurant.

The developer puts them on the website's server. Nothing else changes for you.

## What the customer receives

| Step | Arabic | English |
|---|---|---|
| Confirmed | طلبك AQE…-0001 تم تأكيده. شكراً لطلبك من مطعمنا. | Your order AQE…-0001 is confirmed. Thank you for ordering from us. |
| Being prepared | … قيد التحضير … | … is being prepared … |
| Ready | … جاهز … | … is ready … |
| On the way | طلبك … طلع للتوصيل 🛵 … + button **تتبع طلبك** | Your order … is on its way 🛵 … + button **Track your order** |
| At the door | … وصل عند بابك، المندوب عندك الحين … | … is at your door: our driver has arrived … |
| Delivered | … تم توصيله، بالهناء والشفاء … | … is delivered. Enjoy your meal … |
| Cancelled | … تم إلغاؤه، تواصل معنا إذا كان ذلك بالخطأ … | … is cancelled. Contact us if this was a mistake … |

A customer who chose English with the WhatsApp bot gets English; everyone else gets Arabic.

## For the developer

Render settings of the website's API:

| Setting | Value |
|---|---|
| `WHATSAPP_TOKEN` | the access token (if not set already) |
| `WHATSAPP_PHONE_NUMBER_ID` | the Phone number ID (if not set already) |
| `WHATSAPP_TEMPLATE_ORDER_UPDATE` | `order_update` |
| `WHATSAPP_TEMPLATE_ON_THE_WAY` | `order_on_the_way` |
| `WHATSAPP_TEMPLATE_DEFAULT_LANG` | `ar` (default) or `en`: the language for a customer who never wrote to the bot |

Without the template settings the server sends free text as before. If Meta refuses a template (wrong name, not approved yet), that message falls back to free text and the error is in the server log. The tracking button's `{{1}}` is the order id; the page is the same as the website's "Track your order".
