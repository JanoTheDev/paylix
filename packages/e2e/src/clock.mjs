// Loaded before the web app and the indexer (node --import). It lets the lab
// move their clock together with the chain's and the database's, ends the
// process when the lab that started it is gone, and keeps it off the internet.
import dns from "node:dns";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { lookup } = dns;
dns.lookup = (host, options, callback = options) => {
  if (!host || host === "localhost" || /^[\d.]+$|:/.test(host)) return lookup(host, options, callback);
  const err = Object.assign(new Error(`the lab has no internet: ${host}`), { code: "ENOTFOUND", hostname: host });
  process.nextTick(callback, err);
};
syncBuiltinESMExports();

let offset = 0;
const RealDate = Date;
const now = () => RealDate.now() + offset;

globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, newTarget) =>
    Reflect.construct(target, args.length > 0 ? args : [now()], newTarget),
  apply: () => new RealDate(now()).toString(),
  get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
});
RealDate.prototype.constructor = globalThis.Date;

process.on("message", (m) => {
  if (typeof m?.labClockOffset === "number") offset = m.labClockOffset;
  // Windows has no SIGTERM to catch; this asks the process to stop politely.
  if (m?.labStop) process.emit("SIGTERM", "SIGTERM");
});
process.on("disconnect", () => {
  fs.writeSync(2, "[Lab] The process that started this lab is gone.\n");
  process.exit(1);
});
// The lab must not keep a finished tool alive.
process.channel?.unref();
