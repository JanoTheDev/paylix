import { paylix } from "../client";

// #region listBlocklist
const entries = await paylix.listBlocklist();
// #endregion

// #region addBlocklistEntry
const entry = await paylix.addBlocklistEntry({
  type: "email",
  value: "spam.example", // a whole domain, or one address
  reason: "Chargeback fraud elsewhere",
});
// #endregion

// #region removeBlocklistEntry
await paylix.removeBlocklistEntry(entry.id);
// #endregion

export { entries };
