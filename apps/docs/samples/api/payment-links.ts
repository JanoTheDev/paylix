import { paylix } from "../client";

const linkId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a12";

// #region createPaymentLink
const { link, url } = await paylix.createPaymentLink({
  productId: "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03",
  name: "Workshop",
  maxRedemptions: 20,
});
// #endregion

// #region getPaymentLink
const current = await paylix.getPaymentLink(linkId);
// #endregion

// #region listPaymentLinks
const links = await paylix.listPaymentLinks();
// #endregion

// #region updatePaymentLink
await paylix.updatePaymentLink(linkId, { maxRedemptions: 50 });
// #endregion

// #region archivePaymentLink
await paylix.archivePaymentLink(linkId);
// #endregion

export { current, link, links, url };
