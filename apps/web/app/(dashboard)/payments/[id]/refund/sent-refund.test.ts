import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readAnswer,
  readCents,
  readSentRefund,
  type SentRefund,
  saveSentRefund,
  startRefund,
  whileAlone,
} from "./sent-refund";

/** One browser: what a tab stores the others read. */
function browser() {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
  return kept;
}
const refund = (more: Partial<SentRefund> = {}): SentRefund => ({
  cents: 500,
  reason: "",
  txHash: null,
  at: "2026-01-01T00:00:00Z",
  requestId: null,
  ...more,
});

afterEach(() => vi.unstubAllGlobals());

describe("readCents", () => {
  it.each([
    ["12.5", 1250],
    ["0,01", 1],
    [" 20 ", 2000],
    ["20.01", null],
    ["0", null],
    ["-1", null],
    ["1e1", null],
    ["1.234", null],
    ["", null],
  ])("reads %j as %j", (input, cents) => expect(readCents(input, 2000)).toBe(cents));
});

describe("a refund that was sent and not recorded", () => {
  it("is found again until it is recorded", () => {
    const kept = browser();
    const sent = refund({ txHash: "0x1", requestId: "r" });
    expect(saveSentRefund("a", sent)).toBe(true);
    expect(readSentRefund("a")).toEqual(sent);
    expect(readSentRefund("b")).toBeNull();
    saveSentRefund("a", null);
    expect(readSentRefund("a")).toBeNull();
    kept.set("paylix:refund:a", "{broken");
    expect(readSentRefund("a")).toBeNull();
  });

  it("says so when the browser keeps nothing", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(saveSentRefund("a", refund())).toBe(false);
  });
});

describe("starting a refund", () => {
  const next = refund({ at: "2026-01-02T00:00:00Z" });

  it("never writes over what another tab sent or started since", () => {
    browser();
    const theirs = refund({ txHash: "0x1" });
    saveSentRefund("a", theirs);
    expect(startRefund("a", null, next)).toBe("changed");
    expect(startRefund("a", theirs, next)).toBe("changed");
    expect(readSentRefund("a")).toEqual(theirs);
    const unclear = refund({ at: "2026-01-01T09:00:00Z" });
    saveSentRefund("a", unclear);
    expect(startRefund("a", null, next)).toBe("changed");
    expect(startRefund("a", unclear, next)).toBe("started");
    expect(readSentRefund("a")).toEqual(next);
  });

  it("lets one tab at a time ask the wallet", async () => {
    const held = new Set<string>();
    vi.stubGlobal("navigator", {
      locks: {
        async request(name: string, _: unknown, work: (lock: object | null) => Promise<boolean>) {
          if (held.has(name)) return work(null);
          held.add(name);
          return work({}).finally(() => held.delete(name));
        },
      },
    });
    let done = () => {};
    const first = whileAlone("a", () => new Promise((resolve) => (done = resolve)));
    const second = vi.fn(async () => {});
    expect(await whileAlone("a", second)).toBe(false);
    expect(second).not.toHaveBeenCalled();
    done();
    expect(await first).toBe(true);
    expect(await whileAlone("a", second)).toBe(true);
  });

  it("works in a browser without locks", async () => {
    vi.stubGlobal("navigator", {});
    expect(await whileAlone("a", async () => {})).toBe(true);
  });
});

describe("what the server says about a transfer", () => {
  it.each([
    [{ ok: true, forRequest: true, recorded: false }, "recorded"],
    [{ ok: false, code: "duplicate", forRequest: false, recorded: true }, "already"],
    [{ ok: false, code: "over_refund", forRequest: false, recorded: true }, "already"],
    // The request was approved and the answer got lost.
    [{ ok: false, code: "not_found", forRequest: true, recorded: true }, "already"],
    // The request is still open: this money was booked for something else.
    [{ ok: false, code: "duplicate", forRequest: true, recorded: true }, "other_job"],
    // Used for another payment.
    [{ ok: false, code: "duplicate", forRequest: false, recorded: false }, "refused"],
    [{ ok: false, code: "tx_not_found", forRequest: false, recorded: false }, "wait"],
    [{ ok: false, code: "tx_reverted", forRequest: false, recorded: false }, "reverted"],
  ])("%j is %s", (answer, meaning) => expect(readAnswer(answer)).toBe(meaning));
});
