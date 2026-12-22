import { paylix } from "../client";

// #region createCustomer
const customer = await paylix.createCustomer({
  email: "ada@example.com",
  firstName: "Ada",
  metadata: { plan: "team" },
});
console.log(customer.customerId);
// #endregion

// #region getCustomer
const { payments, subscriptions, invoices } = await paylix.getCustomer("user_123");
// #endregion

// #region listCustomers
const { customers, has_more } = await paylix.listCustomers({ limit: 50 });
// #endregion

// #region updateCustomer
await paylix.updateCustomer("user_123", { country: "NL", phone: null });
// #endregion

// #region deleteCustomer
const { liveSubscriptions } = await paylix.deleteCustomer("user_123");
// Subscriptions in this list go on: cancel them if they should stop.
// #endregion

// #region getCustomerPortal
const portal = await paylix.getCustomerPortal({ customerId: "user_123" });
// #endregion

// #region createPortalSession
const { url } = await paylix.createPortalSession({ customerId: "user_123" });
// Send the customer to url
// #endregion

// #region listCustomerInvoices
const list = await paylix.listCustomerInvoices({ customerId: "user_123" });
for (const invoice of list.invoices) console.log(invoice.number, invoice.invoicePdfUrl);
// #endregion

export { customers, has_more, invoices, liveSubscriptions, payments, portal, subscriptions, url };
