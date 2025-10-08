import { describe, it, expect, beforeEach } from "vitest";
import { uintCV } from "@stacks/transactions";

const ERR_INSUFFICIENT_FUNDS = 402;
const ERR_ESCROW_NOT_FOUND = 403;
const ERR_INVALID_AMOUNT = 404;
const ERR_INVALID_CAMPAIGN = 405;
const ERR_ESCROW_EXPIRED = 406;
const ERR_INVALID_TIMEOUT = 409;
const ERR_REFUND_UNAUTHORIZED = 410;
const ERR_INVALID_DONOR = 411;
const ERR_INVALID_APPROVER = 414;
const ERR_ESCROW_ACTIVE = 415;
const ERR_INVALID_STATUS = 416;
const ERR_MAX_ESCROWS_EXCEEDED = 417;
const ERR_INVALID_CURRENCY = 418;
const ERR_AUTHORITY_NOT_SET = 419;
const ERR_INVALID_GRACE_PERIOD = 420;
const ERR_NOT_AUTHORIZED = 100;

interface Escrow {
  campaignId: number;
  donor: string;
  lockedAmount: number;
  releasedAmount: number;
  timestamp: number;
  timeoutBlock: number;
  status: string;
  currency: string;
  gracePeriod: number;
}

interface Audit {
  auditor: string;
  auditTime: number;
  approved: boolean;
}

interface SuccessResult<T> {
  ok: true;
  value: T;
}

interface ErrorResult {
  ok: false;
  value: number;
}

type Result<T> = SuccessResult<T> | ErrorResult;

class EscrowManagerMock {
  state: {
    nextEscrowId: number;
    maxEscrows: number;
    authorityContract: string | null;
    transferFee: number;
    escrowTimeout: number;
    escrows: Map<number, Escrow>;
    campaignEscrows: Map<number, number[]>;
    escrowAudits: Map<number, Audit>;
  } = {
    nextEscrowId: 0,
    maxEscrows: 10000,
    authorityContract: null,
    transferFee: 100,
    escrowTimeout: 1440,
    escrows: new Map(),
    campaignEscrows: new Map(),
    escrowAudits: new Map(),
  };
  blockHeight: number = 0;
  caller: string = "ST1DONOR";
  transfers: Array<{ amount: number; from: string; to: string; currency: string }> = [];
  campaignFactory: Map<number, { owner: string }> = new Map([[0, { owner: "ST1OWNER" }]]);
  donorRegistry: Set<string> = new Set(["ST1DONOR"]);
  auditors: Set<string> = new Set(["ST1AUDITOR"]);
  transparencyLedger: Array<{ event: string; details: string }> = [];

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      nextEscrowId: 0,
      maxEscrows: 10000,
      authorityContract: null,
      transferFee: 100,
      escrowTimeout: 1440,
      escrows: new Map(),
      campaignEscrows: new Map(),
      escrowAudits: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1DONOR";
    this.transfers = [];
    this.campaignFactory = new Map([[0, { owner: "ST1OWNER" }]]);
    this.donorRegistry = new Set(["ST1DONOR"]);
    this.auditors = new Set(["ST1AUDITOR"]);
    this.transparencyLedger = [];
  }

  getCampaign(campaignId: number): { owner: string } | null {
    return this.campaignFactory.get(campaignId) || null;
  }

  isDonorVerified(donor: string): boolean {
    return this.donorRegistry.has(donor);
  }

  isAuthorized(auditor: string): boolean {
    return this.auditors.has(auditor);
  }

  logEvent(event: string, details: string): Result<boolean> {
    this.transparencyLedger.push({ event, details });
    return { ok: true, value: true };
  }

  setAuthorityContract(contractPrincipal: string): Result<boolean> {
    if (this.state.authorityContract !== null) {
      return { ok: false, value: ERR_AUTHORITY_NOT_SET };
    }
    this.state.authorityContract = contractPrincipal;
    return { ok: true, value: true };
  }

  setTransferFee(newFee: number): Result<boolean> {
    if (!this.state.authorityContract) {
      return { ok: false, value: ERR_AUTHORITY_NOT_SET };
    }
    if (this.caller !== this.state.authorityContract) {
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    }
    this.state.transferFee = newFee;
    return { ok: true, value: true };
  }

  setEscrowTimeout(newTimeout: number): Result<boolean> {
    if (!this.state.authorityContract) {
      return { ok: false, value: ERR_AUTHORITY_NOT_SET };
    }
    if (this.caller !== this.state.authorityContract) {
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    }
    if (newTimeout <= 0) {
      return { ok: false, value: ERR_INVALID_TIMEOUT };
    }
    this.state.escrowTimeout = newTimeout;
    return { ok: true, value: true };
  }

  lockFunds(
    campaignId: number,
    amount: number,
    currency: string,
    gracePeriod: number
  ): Result<number> {
    if (amount <= 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    if (!this.getCampaign(campaignId)) return { ok: false, value: ERR_INVALID_CAMPAIGN };
    if (!this.isDonorVerified(this.caller)) return { ok: false, value: ERR_INVALID_DONOR };
    if (!["STX", "sBTC"].includes(currency)) return { ok: false, value: ERR_INVALID_CURRENCY };
    if (gracePeriod > 100) return { ok: false, value: ERR_INVALID_GRACE_PERIOD };
    if (this.state.nextEscrowId >= this.state.maxEscrows) return { ok: false, value: ERR_MAX_ESCROWS_EXCEEDED };

    this.transfers.push({ amount, from: this.caller, to: "contract", currency });

    const id = this.state.nextEscrowId;
    const timeout = this.blockHeight + this.state.escrowTimeout;
    const escrow: Escrow = {
      campaignId,
      donor: this.caller,
      lockedAmount: amount,
      releasedAmount: 0,
      timestamp: this.blockHeight,
      timeoutBlock: timeout,
      status: "locked",
      currency,
      gracePeriod,
    };
    this.state.escrows.set(id, escrow);
    const currentEscrows = this.state.campaignEscrows.get(campaignId) || [];
    this.state.campaignEscrows.set(campaignId, [...currentEscrows, id]);
    this.state.nextEscrowId++;
    this.logEvent("lock-funds", `escrow-id: ${id}, amount: ${amount}`);
    return { ok: true, value: id };
  }

  releaseFunds(escrowId: number, amount: number): Result<number> {
    const escrow = this.state.escrows.get(escrowId);
    if (!escrow) return { ok: false, value: ERR_ESCROW_NOT_FOUND };
    if (amount <= 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    const campaign = this.getCampaign(escrow.campaignId);
    if (!campaign) return { ok: false, value: ERR_INVALID_CAMPAIGN };
    const isApprover = this.caller === campaign.owner || this.isAuthorized(this.caller);
    if (!isApprover) return { ok: false, value: ERR_INVALID_APPROVER };
    if (escrow.status !== "locked") return { ok: false, value: ERR_INVALID_STATUS };
    const remaining = escrow.lockedAmount - escrow.releasedAmount;
    if (amount > remaining) return { ok: false, value: ERR_INSUFFICIENT_FUNDS };
    if (this.blockHeight >= escrow.timeoutBlock + escrow.gracePeriod) return { ok: false, value: ERR_ESCROW_EXPIRED };

    this.transfers.push({ amount, from: "contract", to: campaign.owner, currency: escrow.currency });
    this.transfers.push({ amount: this.state.transferFee, from: "contract", to: this.state.authorityContract || "", currency: "STX" });

    escrow.releasedAmount += amount;
    if (escrow.releasedAmount === escrow.lockedAmount) {
      escrow.status = "released";
    }
    this.state.escrows.set(escrowId, escrow);
    this.logEvent("release-funds", `escrow-id: ${escrowId}, amount: ${amount}`);
    return { ok: true, value: amount };
  }

  refundFunds(escrowId: number): Result<number> {
    const escrow = this.state.escrows.get(escrowId);
    if (!escrow) return { ok: false, value: ERR_ESCROW_NOT_FOUND };
    const isAllowed = this.caller === escrow.donor || this.isAuthorized(this.caller);
    if (!isAllowed) return { ok: false, value: ERR_REFUND_UNAUTHORIZED };
    if (escrow.status !== "locked") return { ok: false, value: ERR_INVALID_STATUS };
    if (this.blockHeight < escrow.timeoutBlock + escrow.gracePeriod) return { ok: false, value: ERR_ESCROW_ACTIVE };

    const remaining = escrow.lockedAmount - escrow.releasedAmount;
    this.transfers.push({ amount: remaining, from: "contract", to: escrow.donor, currency: escrow.currency });
    escrow.status = "refunded";
    escrow.releasedAmount = escrow.lockedAmount;
    this.state.escrows.set(escrowId, escrow);
    this.logEvent("refund-funds", `escrow-id: ${escrowId}`);
    return { ok: true, value: remaining };
  }

  auditEscrow(escrowId: number, approved: boolean): Result<boolean> {
    const escrow = this.state.escrows.get(escrowId);
    if (!escrow) return { ok: false, value: ERR_ESCROW_NOT_FOUND };
    if (!this.isAuthorized(this.caller)) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (escrow.status !== "locked") return { ok: false, value: ERR_INVALID_STATUS };

    this.state.escrowAudits.set(escrowId, {
      auditor: this.caller,
      auditTime: this.blockHeight,
      approved,
    });
    if (!approved) {
      escrow.status = "audited-failed";
      this.state.escrows.set(escrowId, escrow);
    }
    this.logEvent("audit-escrow", `escrow-id: ${escrowId}, approved: ${approved ? "true" : "false"}`);
    return { ok: true, value: approved };
  }

  getTotalLocked(campaignId: number): number {
    const ids = this.state.campaignEscrows.get(campaignId) || [];
    return ids.reduce((sum, id) => {
      const escrow = this.state.escrows.get(id);
      return sum + (escrow ? escrow.lockedAmount : 0);
    }, 0);
  }

  getTotalReleased(campaignId: number): number {
    const ids = this.state.campaignEscrows.get(campaignId) || [];
    return ids.reduce((sum, id) => {
      const escrow = this.state.escrows.get(id);
      return sum + (escrow ? escrow.releasedAmount : 0);
    }, 0);
  }
}

describe("EscrowManager", () => {
  let contract: EscrowManagerMock;

  beforeEach(() => {
    contract = new EscrowManagerMock();
    contract.reset();
  });

  it("sets authority contract successfully", () => {
    const result = contract.setAuthorityContract("ST2AUTH");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.authorityContract).toBe("ST2AUTH");
  });

  it("rejects setting authority if already set", () => {
    contract.setAuthorityContract("ST2AUTH");
    const result = contract.setAuthorityContract("ST3NEW");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_AUTHORITY_NOT_SET);
  });

  it("sets transfer fee successfully", () => {
    contract.setAuthorityContract("ST2AUTH");
    contract.caller = "ST2AUTH";
    const result = contract.setTransferFee(200);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.transferFee).toBe(200);
  });

  it("rejects setting transfer fee without authority", () => {
    const result = contract.setTransferFee(200);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_AUTHORITY_NOT_SET);
  });

  it("sets escrow timeout successfully", () => {
    contract.setAuthorityContract("ST2AUTH");
    contract.caller = "ST2AUTH";
    const result = contract.setEscrowTimeout(2880);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.escrowTimeout).toBe(2880);
  });

  it("rejects invalid escrow timeout", () => {
    contract.setAuthorityContract("ST2AUTH");
    contract.caller = "ST2AUTH";
    const result = contract.setEscrowTimeout(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_TIMEOUT);
  });

  it("locks funds successfully", () => {
    const result = contract.lockFunds(0, 1000, "STX", 10);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(0);
    const escrow = contract.state.escrows.get(0);
    expect(escrow?.lockedAmount).toBe(1000);
    expect(escrow?.status).toBe("locked");
    expect(contract.transfers).toEqual([{ amount: 1000, from: "ST1DONOR", to: "contract", currency: "STX" }]);
    expect(contract.transparencyLedger[0].event).toBe("lock-funds");
  });

  it("rejects lock with invalid amount", () => {
    const result = contract.lockFunds(0, 0, "STX", 10);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_AMOUNT);
  });

  it("rejects lock with invalid campaign", () => {
    const result = contract.lockFunds(99, 1000, "STX", 10);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_CAMPAIGN);
  });

  it("rejects lock with unverified donor", () => {
    contract.donorRegistry.clear();
    const result = contract.lockFunds(0, 1000, "STX", 10);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_DONOR);
  });

  it("rejects lock with invalid currency", () => {
    const result = contract.lockFunds(0, 1000, "INVALID", 10);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_CURRENCY);
  });

  it("rejects lock with invalid grace period", () => {
    const result = contract.lockFunds(0, 1000, "STX", 101);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_GRACE_PERIOD);
  });

  it("releases funds successfully", () => {
    contract.setAuthorityContract("ST2AUTH");
    contract.lockFunds(0, 1000, "STX", 10);
    contract.caller = "ST1OWNER";
    const result = contract.releaseFunds(0, 500);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(500);
    const escrow = contract.state.escrows.get(0);
    expect(escrow?.releasedAmount).toBe(500);
    expect(contract.transfers.length).toBe(3);
    expect(contract.transparencyLedger[1].event).toBe("release-funds");
  });

  it("rejects release with invalid approver", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    contract.caller = "ST2FAKE";
    const result = contract.releaseFunds(0, 500);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_APPROVER);
  });

  it("rejects release if expired", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    contract.blockHeight = 1450;
    contract.caller = "ST1OWNER";
    const result = contract.releaseFunds(0, 500);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ESCROW_EXPIRED);
  });

  it("refunds funds successfully", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    contract.blockHeight = 1451;
    const result = contract.refundFunds(0);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1000);
    const escrow = contract.state.escrows.get(0);
    expect(escrow?.status).toBe("refunded");
    expect(contract.transfers[1]).toEqual({ amount: 1000, from: "contract", to: "ST1DONOR", currency: "STX" });
    expect(contract.transparencyLedger[1].event).toBe("refund-funds");
  });

  it("rejects refund if active", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    const result = contract.refundFunds(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ESCROW_ACTIVE);
  });

  it("rejects refund by unauthorized", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    contract.blockHeight = 1451;
    contract.caller = "ST2FAKE";
    const result = contract.refundFunds(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_REFUND_UNAUTHORIZED);
  });

  it("audits escrow successfully", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    contract.caller = "ST1AUDITOR";
    const result = contract.auditEscrow(0, true);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const audit = contract.state.escrowAudits.get(0);
    expect(audit?.approved).toBe(true);
    expect(contract.transparencyLedger[1].event).toBe("audit-escrow");
  });

  it("rejects audit by non-auditor", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    const result = contract.auditEscrow(0, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("calculates total locked correctly", () => {
    contract.lockFunds(0, 1000, "STX", 10);
    contract.lockFunds(0, 2000, "STX", 10);
    const total = contract.getTotalLocked(0);
    expect(total).toBe(3000);
  });

  it("calculates total released correctly", () => {
    contract.setAuthorityContract("ST2AUTH");
    contract.lockFunds(0, 1000, "STX", 10);
    contract.lockFunds(0, 2000, "STX", 10);
    contract.caller = "ST1OWNER";
    contract.releaseFunds(0, 500);
    contract.releaseFunds(1, 1000);
    const total = contract.getTotalReleased(0);
    expect(total).toBe(1500);
  });

  it("handles Clarity types in parameters", () => {
    const amount = uintCV(1000);
    expect(amount.value).toEqual(BigInt(1000));
  });
});