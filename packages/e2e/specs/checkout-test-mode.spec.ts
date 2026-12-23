/** The checkout page of a server that runs on a test network. */
import { expect, test } from "vitest";
import { openBrowser } from "../src/browser";
import { createBuyer } from "../src/buyer";
import { button, picture, visit } from "../src/checkout-page";
import { startLab } from "../src/lab";
import { createMerchant } from "../src/merchant";

// The first run on new sources also builds the app.
test("a test order says so", { timeout: 600_000 }, async () => {
  const lab = await startLab({ name: "test-mode", network: "base-sepolia" });
  const browser = await openBrowser(lab);
  const shop = await createMerchant(lab, { livemode: false });
  try {
    const checkout = await shop.checkout(await shop.product(), { token: "USDC" });
    const profile = await visit(browser, await createBuyer(lab));
    profile.wallet.connected = false;
    const page = await profile.checkout(checkout);
    await button(page, /connect wallet/i).waitFor();
    expect(await page.getByText("Test mode").count()).toBe(1);
    await picture(page, "test-mode");
  } finally {
    await browser.close();
    await shop.receiver.close();
    await lab.stop();
  }
});
