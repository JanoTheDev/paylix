// Loaded before the web app and the indexer (node --import). It lets the lab
// move their clock together with the chain's and the database's, and ends the
// process when the lab that started it is gone.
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
process.on("disconnect", () => process.exit(1));
