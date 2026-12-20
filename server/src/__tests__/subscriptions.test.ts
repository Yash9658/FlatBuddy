import { describe, expect, it } from "vitest";
import { hasPlanAccess, isSubscriptionEntitled } from "../lib/subscriptions.js";
import { buildConnectionPairKey } from "../utils/pair-key.js";

describe("Subscription entitlement helpers", () => {
  const now = new Date("2026-12-20T12:00:00.000Z");
  const future = new Date("2027-01-20T12:00:00.000Z");
  const past = new Date("2026-05-01T00:00:00.000Z");

  it("allows ACTIVE and TRIALING subscriptions whose period has not expired", () => {
    expect(isSubscriptionEntitled({ status: "ACTIVE", currentPeriodEnd: future }, now)).toBe(true);
    expect(isSubscriptionEntitled({ status: "TRIALING", currentPeriodEnd: future }, now)).toBe(true);
    expect(isSubscriptionEntitled({ status: "ACTIVE", currentPeriodEnd: null }, now)).toBe(true);
  });

  it("rejects expired or non-entitled statuses", () => {
    expect(isSubscriptionEntitled({ status: "ACTIVE", currentPeriodEnd: past }, now)).toBe(false);
    expect(isSubscriptionEntitled({ status: "CANCELED", currentPeriodEnd: future }, now)).toBe(false);
    expect(isSubscriptionEntitled({ status: "PAST_DUE", currentPeriodEnd: future }, now)).toBe(false);
    expect(isSubscriptionEntitled(null, now)).toBe(false);
  });

  it("isolates TENANT_PRO and LANDLORD_PRO plan entitlements", () => {
    const tenantSub = { plan: "TENANT_PRO" as const, status: "ACTIVE" as const, currentPeriodEnd: future };
    expect(hasPlanAccess(tenantSub, "TENANT_PRO", now)).toBe(true);
    expect(hasPlanAccess(tenantSub, "LANDLORD_PRO", now)).toBe(false);
  });
});

describe("buildConnectionPairKey", () => {
  it("produces an identical canonical key regardless of argument order", () => {
    expect(buildConnectionPairKey("user-b", "user-a")).toBe(buildConnectionPairKey("user-a", "user-b"));
    expect(buildConnectionPairKey("user-a", "user-b")).toBe("user-a:user-b");
  });
});
