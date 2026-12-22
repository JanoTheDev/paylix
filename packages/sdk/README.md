# @paylix/sdk

TypeScript SDK for accepting crypto payments and subscriptions with
[Paylix](https://github.com/JanoTheDev/paylix) — one-time charges and
recurring billing in stablecoins, across EVM chains (Ethereum, Base,
Arbitrum, Optimism, Polygon, BNB, Avalanche and their testnets). Which of
those a given deployment actually accepts is up to the deployment. Solana,
Bitcoin and Litecoin have a name in this package but are not available yet.

Zero runtime dependencies. Node 20+, and any runtime with global `fetch`.

## Install

```bash
npm install @paylix/sdk
```

## 🔑 Keys: `sk_` is server-only

Paylix issues two kinds of key, and the difference matters:

| Prefix | Where it may go | Access |
|---|---|---|
| `sk_` **secret** | **Server only.** Never in a browser bundle, mobile app, React client component, or anything shipped to a user. | Full access to your organization: create charges, issue refunds, read every customer. |
| `pk_` **publishable** | Not a secret. | None: no endpoint accepts it, and `new Paylix()` throws on it. |

**This SDK requires an `sk_` key** — every method it exposes calls an
authenticated merchant endpoint. So the `Paylix` client is server-side
only. Load the key from the environment and never inline it:

```ts
const paylix = new Paylix({
  apiKey: process.env.PAYLIX_SECRET_KEY!, // never a literal, never NEXT_PUBLIC_*
  backendUrl: 'https://pay.example.com',
})
```

If a secret key ever reaches a client, treat it as compromised: roll it in
the dashboard immediately.

The webhook functions need no API key, but they do need the webhook secret,
which belongs on your server just the same.

## Quick start

```ts
import { Paylix } from '@paylix/sdk'

const paylix = new Paylix({
  apiKey: process.env.PAYLIX_SECRET_KEY!,
  backendUrl: 'https://pay.example.com',
})

// One-time payment
const checkout = await paylix.createCheckout({
  productId: '7f0c1d5e-3a52-4d0c-9b55-0a5a4f0c9b11', // from the dashboard
  customerId: 'user_123',
  successUrl: 'https://myapp.com/success',
  cancelUrl: 'https://myapp.com/cancel',
})
// Redirect the buyer to checkout.checkoutUrl

// Subscription (with a free trial if the product defines one)
const sub = await paylix.createSubscription({
  productId: '0d9a7c52-6d0e-4a41-8f0b-1f6b0a2a7f10',
  customerId: 'user_123',
})

// On your success page: ask, don't trust the redirect
const { status, paymentId } = await paylix.getCheckout(checkout.checkoutId)
if (paymentId) {
  const payment = await paylix.verifyPayment({ paymentId })
  if (payment.verified) grantAccess(payment.customerId)
}
```

### Amounts are integer cents

`1000` means **$10.00**. This holds across the API, the database, and every
type in this package. Never pass a float.

Amounts typed `string` are the exception: product prices, checkout and coupon
totals, and payment requests. They are whole numbers in the token's smallest
unit. `"10000000"` is 10 USDC on a network where USDC has 6 decimals; on BNB it
has 18. `testFaucet` takes whole test USDC: `50` is 50 USDC.

## Configuration

```ts
new Paylix({
  apiKey: process.env.PAYLIX_SECRET_KEY!,
  backendUrl: 'https://pay.example.com',

  network: 'base',   // optional; display metadata only, see below
  timeoutMs: 30_000, // optional; abort a hung request. Default 30s
  maxRetries: 2,     // optional; see "Retries". Default 2. 0 disables
  fetch: myFetch,    // optional; inject a custom fetch (proxy, agent, tests)
})
```

`network` does **not** choose the chain a payment settles on — pass
`networkKey` per call for that, or omit it and let the buyer pick on the
checkout page. It only feeds the `paylix.network` accessor, which returns
explorer and RPC metadata. It is optional so that merchants on a chain this
SDK version doesn't list can still construct a client.

## Errors

Every failure — HTTP and network alike — throws a `PaylixError`. Branch on
`type`, `status`, or `code`; the message text is not a stability contract.

```ts
import { Paylix, PaylixError } from '@paylix/sdk'

try {
  await paylix.refundPayment({ paymentId, amount: 500, txHash })
} catch (err) {
  if (err instanceof PaylixError) {
    switch (err.type) {
      case 'authentication': /* bad or revoked key */ break
      case 'permission':     /* key lacks the capability */ break
      case 'not_found':      /* no such payment */ break
      case 'invalid_request':/* err.body has the details */ break
      case 'rate_limit':     await sleep((err.retryAfterSeconds ?? 1) * 1000); break
      case 'api':            /* Paylix-side 5xx */ break
      case 'connection':     /* DNS, reset, TLS */ break
      case 'timeout':        /* exceeded timeoutMs */ break
    }
    console.error(err.status, err.code, err.requestId, err.body)
  }
  throw err
}
```

`PaylixError` carries `type`, `status`, `code`, `body` (the parsed response),
`method`, `path`, `requestId`, and `retryAfterSeconds`.

## Timeouts, retries, and idempotency

- A request fails when its answer is not completely in after `timeoutMs`
  (default 30s). Each attempt gets the full time.
- Failures are tried again `maxRetries` times (default 2), waiting longer each
  time. That covers **429**, **5xx** and network errors. A `PATCH` (the `update…`
  methods for products, customers, payment links and webhooks) carries no key and
  is only tried again after a 429.
- When the server asks for a wait of more than 8 seconds (`Retry-After`), the SDK
  throws at once and leaves the wait to you: see `err.retryAfterSeconds`.
- Every `POST` carries an `Idempotency-Key`, the same one on every attempt, so
  the server does the work once.

Set `maxRetries: 0` to opt out of retries.

### Your own idempotency key

The SDK's key lives as long as the call. If your process can crash and start the
job again, pass a key that names the job. Every method that sends a `POST` takes
it as its last argument:

```ts
await paylix.createCheckout(params, { idempotencyKey: `order-${order.id}` })
```

Within 24 hours the same key with the same request returns the first successful
answer. After an error nothing is kept, so you can send it again with the same key.
The same key with another request is refused (`idempotency_key_reused`). An answer
that held a secret (`createWebhook`, `rotateWebhookSecret`) is not kept either, and
a repeat of it is refused.

## Lists

Lists are newest first (`listProducts` oldest first) and take `limit` (1-100), `startingAfter`, `createdAfter`
and `createdBefore`. To read everything, continue after the last row until a page
is not full:

```ts
let startingAfter: string | undefined
for (;;) {
  const page = await paylix.listPayments({ limit: 100, startingAfter })
  for (const payment of page) handle(payment)
  if (page.length < 100) break
  startingAfter = page.at(-1)?.id
}
```

Without a `limit` you still get one page, 100 rows for most lists, so do not take
the first answer for everything.

`listCustomers`, `listInvoices`, `listCustomerInvoices`, `listRefunds`,
`listPaymentRequests` and `listWebhookDeliveries` return an object with the rows
and `has_more`; the other lists return the rows themselves.

## Webhooks

```ts
import { webhooks, WebhookVerificationError } from '@paylix/sdk/webhooks'

export async function POST(request: Request) {
  let event
  try {
    event = webhooks.parse({
      payload: await request.text(), // the raw body, not a parsed one
      signature: request.headers.get('x-paylix-signature'),
      secret: process.env.PAYLIX_WEBHOOK_SECRET,
    })
  } catch (err) {
    if (err instanceof WebhookVerificationError) return new Response(err.message, { status: 400 })
    throw err
  }

  // Test events are signed like real ones, "Send test" on a live endpoint too.
  // Set the variable where you work in test mode, never where you deliver goods.
  if (!event.livemode && process.env.ACCEPT_TEST_EVENTS !== 'true') return new Response('ok')

  // Retries and replays keep the same id.
  if (await alreadyHandled(event.id)) return new Response('ok')

  switch (event.event) {
    case 'payment.confirmed':
      await fulfil(event.data.checkoutId, event.data.metadata)
      break
    case 'subscription.created':
    case 'subscription.trial_started':
      await giveAccess(event.data.customerId)
      break
    case 'subscription.cancelled':
      // "replaced": the customer changed plan or wallet and goes on paying.
      if (event.data.reason !== 'replaced') await endAccess(event.data.customerId)
      break
    // The first charge failed: after a trial, or after a change of plan or wallet.
    case 'subscription.trial_conversion_failed':
    case 'subscription.trial_cancelled':
      await endAccess(event.data.customerId)
      break
  }

  // After the work: if it failed, Paylix has to send the event again.
  await markHandled(event.id)
  return new Response('ok')
}
```

`parse` checks the signature and its age (`maxAgeSeconds`, default 300) and
returns the event with typed `data`. It throws `WebhookVerificationError` on
anything it cannot trust, a missing secret included.

To test your handler, make a signature yourself:

```ts
const payload = JSON.stringify(event)
const signature = webhooks.sign({ payload, secret })
```

`webhooks.verify` and `webhooks.verifyAsync` only return `true` or `false`; bad
input never makes them throw. Prefer `verifyAsync`: it uses the platform's
`crypto.subtle`, and rejects on a runtime that has none.
All of them run in Node, Cloudflare Workers, Next.js edge routes, Deno and Bun.

`createWebhook` returns `secret` exactly once — store it when you create
the endpoint.

## API reference

Every method below is typed and documented with JSDoc; your editor will
show the details inline.

### Checkout & subscriptions

| Method | Description |
|---|---|
| `createCheckout(params)` | Hosted checkout session for a one-time product. |
| `createSubscription(params)` | Hosted checkout session for a recurring product. |
| `getCheckout(id)` | Status of a checkout and its payment. |
| `cancelSubscription({ subscriptionId })` | Cancel immediately, gaslessly. |
| `scheduleSubscriptionCancellation(id)` | Cancel at the end of the paid period. |
| `resumeSubscriptionSchedule(id)` | Undo a pending period-end cancellation. |
| `updateSubscriptionWallet({ subscriptionId, newWallet })` | Link where the customer signs with another wallet. |
| `changeSubscriptionPlan({ subscriptionId, productId })` | Link where the customer signs for another product. |
| `pauseSubscription(id)` / `resumeSubscription(id)` | Stop and continue charging. |
| `giftSubscription(params)` | Grant a subscription with no payment method. |
| `getSubscription(id)` | One subscription. |
| `listSubscriptions(params?)` | Filter by customer, status, or metadata. |

### Payments

| Method | Description |
|---|---|
| `verifyPayment({ paymentId })` | Confirm settlement. Call this from your success handler. |
| `getPayment(id)` | Alias of `verifyPayment` over the same endpoint. |
| `listPayments(params?)` | Filter by customer, status, or metadata. |
| `refundPayment(params)` | Record a refund you already broadcast on-chain. |
| `listRefunds(params?)` | Recorded refunds. |
| `listRefundRequests(params?)` | Refunds customers asked for in the portal. |
| `listInvoices(params?)` | All invoices. |

### Customers

| Method | Description |
|---|---|
| `createCustomer(params)` | Create a customer record. |
| `getCustomer(id)` | Customer with payments, subscriptions, invoices. |
| `listCustomers(params?)` | All customers. |
| `updateCustomer(id, params)` | Update in place. |
| `deleteCustomer(id)` | Delete; payments and invoices stay. `{ erase: true }` also removes personal data. |
| `getCustomerPortal({ customerId })` | Raw portal data. |
| `createPortalSession({ customerId })` | Signed URL to the hosted portal. |
| `listCustomerInvoices({ customerId })` | Invoices with hosted + PDF URLs. |

### Products & payment links

| Method | Description |
|---|---|
| `createProduct(params)` | Create a product and its per-network prices. |
| `updateProduct(id, params)` | Update in place. |
| `getProduct(id)` / `listProducts(params?)` | Products with their prices. |
| `createPaymentLink(params)` | Reusable hosted payment link. |
| `listPaymentLinks(params?)` / `getPaymentLink(id)` | Read links. |
| `updatePaymentLink(id, params)` / `archivePaymentLink(id)` | Modify links. |

### Payment requests

| Method | Description |
|---|---|
| `createPaymentRequest(params)` | A bill for one customer. `url` is only in this answer. |
| `getPaymentRequest(id)` / `listPaymentRequests(params?)` | Read them. |
| `voidPaymentRequest(id)` | Withdraw an unpaid one. |

### Coupons & blocklist

| Method | Description |
|---|---|
| `createCoupon(params)` / `listCoupons()` / `archiveCoupon(id)` | Manage discount codes. |
| `applyCouponToCheckout(sessionId, code)` | Apply a code to an open session. |
| `removeCouponFromCheckout(sessionId)` | Restore full price. |
| `listBlocklist()` / `addBlocklistEntry(params)` / `removeBlocklistEntry(id)` | Block a wallet, email, or country. |

### Webhook management

| Method | Description |
|---|---|
| `listWebhooks()` / `createWebhook(params)` / `getWebhook(id)` | Manage endpoints. |
| `updateWebhook(id, params)` / `deleteWebhook(id)` | Modify endpoints. |
| `rotateWebhookSecret(id)` | New secret; the old one keeps working for 24 hours. |
| `sendTestWebhook(webhookId, event)` | Send a synthetic event. |
| `replayWebhookDelivery(deliveryId)` | Re-send a past delivery. |
| `listWebhookDeliveries(webhookId, params?)` | What was sent to an endpoint. |
| `webhooks.parse(params)` / `webhooks.verify(params)` | Check a webhook. No API key required. |
| `webhooks.sign(params)` | Make a signature for your tests. |

### Subscription admin

| Method | Description |
|---|---|
| `extendTrial(id, days)` | Push a trial's end date out. |
| `compCharge(id)` | Comp the current period; nothing moves on-chain. |
| `rescheduleSubscription(id, nextChargeDate)` | Move the billing anchor. |
| `cancelTrial(id)` | End a trial; nothing is charged. |
| `retryTrial(id)` | Try the first charge of a failed trial again. |

### Test helpers

| Method | Description |
|---|---|
| `testFaucet({ address, amount? })` | Mint mock USDC, in whole USDC (at most 1000). Needs an `sk_test_` key. |

## Compatibility

Use a Paylix server of the same age or newer: the methods that are new in 0.2.0
need routes an older server does not have. Your server describes its whole API at
`/api/openapi.json`. Changes per version, with what to do about them, are in
[CHANGELOG.md](./CHANGELOG.md).

## License

AGPL-3.0. See [LICENSE](./LICENSE). If you offer a modified version of
Paylix as a hosted service, you must publish your modifications.
