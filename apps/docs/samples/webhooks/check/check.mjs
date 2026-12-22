// node check/check.mjs, in samples/webhooks
import assert from "node:assert";
import fs from "node:fs";
import { verifyWebhook } from "../verify.ts";

const body = fs.readFileSync("vector.json", "utf8");
const header = fs.readFileSync("vector.txt", "utf8");
const [secret, now] = ["whsec_paylix_docs_example", 1767225600];
assert(verifyWebhook(body, header, secret, now));
assert(verifyWebhook(body, header.replace("v1=", `v1=${"0".repeat(64)},v1=`), secret, now), "second v1 part");
assert(!verifyWebhook(body, header, secret, now + 301), "too old");
assert(!verifyWebhook(body, header, secret, now - 301), "from the future");
assert(!verifyWebhook(`${body} `, header, secret, now), "changed body");
assert(!verifyWebhook(body, header, "", now), "empty secret");
for (const junk of ["", "t=", "v1=", "t=x,v1=y", "t=1767225600", "t=1767225600,v1", `t=${"9".repeat(5000)},v1=y`]) {
  assert(!verifyWebhook(body, junk, secret, now), junk);
}
console.log("node ok");
