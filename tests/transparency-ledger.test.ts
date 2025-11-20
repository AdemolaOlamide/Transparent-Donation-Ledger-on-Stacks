import { describe, it, expect, beforeEach } from "vitest";
import { Cl, ClarityValue, uintCV, buffCV, stringAsciiCV, someCV, noneCV } from "@stacks/transactions";

interface Event {
  "campaign-id": bigint;
  "event-type": string;
  actor: string;
  payload: Uint8Array;
  "block-height": bigint;
  "tx-id": Uint8Array;
}

class TransparencyLedgerMock {
  state = {
    nextEventId: 0n,
    events: new Map<bigint, Event>(),
    eventsByCampaign: new Map<string, bigint>(),
    campaignEventCount: new Map<bigint, bigint>(),
  };
  blockHeight = 100n;
  txSender = "ST1TESTCALLER";

  logEvent(campaignId: bigint, eventType: string, payload: Uint8Array): { ok: true; value: bigint } | { ok: false; value: number } {
    if (campaignId < 0n) return { ok: false, value: 103 };
    if (eventType.length === 0 || eventType.length > 32) return { ok: false, value: 101 };
    if (payload.length > 256) return { ok: false, value: 102 };

    const count = this.state.campaignEventCount.get(campaignId) ?? 0n;
    if (count >= 10000n) return { ok: false, value: 105 };

    const eventId = BigInt(this.state.nextEventId++);
    this.state.events.set(eventId, {
      "campaign-id": campaignId,
      "event-type": eventType,
      actor: this.txSender,
      payload,
      "block-height": this.blockHeight,
      "tx-id": new TextEncoder().encode(this.txSender),
    });
    this.state.eventsByCampaign.set(`${campaignId}-${count}`, eventId);
    this.state.campaignEventCount.set(campaignId, count + 1n);
    return { ok: true, value: eventId };
  }

  getEvent(eventId: bigint): Event | null {
    return this.state.events.get(eventId) ?? null;
  }

  getCampaignEventCount(campaignId: bigint): bigint {
    return this.state.campaignEventCount.get(campaignId) ?? 0n;
  }

  getTotalEvents(): bigint {
    return BigInt(this.state.nextEventId);
  }
}

describe("transparency-ledger.clar", () => {
  let mock: TransparencyLedgerMock;
  let accounts: Map<string, string>;

  beforeEach(() => {
    mock = new TransparencyLedgerMock();
    accounts = new Map([
      ["deployer", "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM"],
      ["wallet_1", "ST1TESTCALLER"],
    ]);
  });

  it("logs a donation event successfully", () => {
    const result = mock.logEvent(1n, "donation", new TextEncoder().encode("donor=ST1...|amount=5000000"));
    expect(result.ok).toBe(true);
    expect(result.value).toBe(0n);

    const event = mock.getEvent(0n);
    expect(event?.["campaign-id"]).toBe(1n);
    expect(event?.["event-type"]).toBe("donation");
    expect(event?.actor).toBe("ST1TESTCALLER");
    expect(event?.["block-height"]).toBe(100n);
  });

  it("logs multiple events for same campaign", () => {
    mock.logEvent(5n, "milestone-created", new TextEncoder().encode("id=1|target=10000000"));
    mock.logEvent(5n, "milestone-verified", new TextEncoder().encode("id=1|proof=0xabc"));
    mock.logEvent(5n, "funds-released", new TextEncoder().encode("amount=8000000"));

    expect(mock.getCampaignEventCount(5n)).toBe(3n);
    expect(mock.getTotalEvents()).toBe(3n);
  });

  it("rejects empty event type", () => {
    const result = mock.logEvent(10n, "", new Uint8Array());
    expect(result.ok).toBe(false);
    expect(result.value).toBe(101);
  });

  it("rejects payload larger than 256 bytes", () => {
    const largePayload = new Uint8Array(257);
    largePayload.fill(65);
    const result = mock.logEvent(1n, "donation", largePayload);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(102);
  });

  it("enforces per-campaign event limit", () => {
    for (let i = 0; i < 10000; i++) {
      mock.logEvent(99n, "test", new TextEncoder().encode(`i=${i}`));
    }
    const result = mock.logEvent(99n, "overflow", new Uint8Array());
    expect(result.ok).toBe(false);
    expect(result.value).toBe(105);
  });

  it("increments global event counter correctly", () => {
    mock.logEvent(1n, "donation", new Uint8Array([1, 2, 3]));
    mock.logEvent(2n, "withdrawal", new Uint8Array([4, 5, 6]));
    mock.logEvent(1n, "audit", new Uint8Array([7, 8, 9]));
    expect(mock.getTotalEvents()).toBe(3n);
  });

  it("stores and retrieves event data accurately", () => {
    const payload = new TextEncoder().encode(JSON.stringify({
      donor: "ST1234567890",
      amount: 25000000,
      currency: "USD"
    }));
    mock.logEvent(42n, "donation", payload);

    const event = mock.getEvent(0n);
    expect(event?.payload).toEqual(payload);
    expect(new TextDecoder().decode(event?.payload)).toContain("25000000");
  });
});