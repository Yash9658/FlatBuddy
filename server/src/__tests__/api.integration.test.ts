import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken, signAccessToken, signRefreshToken } from "../lib/jwt.js";

const mockPrisma = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
  user: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  },
  city: {
    findUnique: vi.fn(),
  },
  property: {
    findUnique: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  group: {
    count: vi.fn(),
  },
  report: {
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  visitRequest: {
    findUnique: vi.fn(),
    deleteMany: vi.fn(),
  },
  subscription: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    upsert: vi.fn(),
  },
  stripeWebhookEvent: {
    create: vi.fn(),
    deleteMany: vi.fn(),
  },
  refreshToken: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  connectionRequest: {
    findMany: vi.fn(),
  },
  savedProperty: {
    findMany: vi.fn(),
  },
}));

const mockConstructEvent = vi.hoisted(() => vi.fn());

vi.mock("../lib/prisma.js", () => ({
  prisma: mockPrisma,
}));

vi.mock("../lib/stripe.js", () => ({
  getStripeClient: () => ({
    webhooks: {
      constructEvent: mockConstructEvent,
    },
    subscriptions: {
      retrieve: vi.fn(),
    },
  }),
}));

const { app } = await import("../app.js");

function authHeader(userId: string, role: "TENANT" | "LANDLORD" | "ADMIN") {
  const token = signAccessToken({ sub: userId, role });
  return `Bearer ${token}`;
}

function mockAuthenticatedUser(
  userId: string,
  role: "TENANT" | "LANDLORD" | "ADMIN",
  extra: Record<string, unknown> = {},
) {
  mockPrisma.user.findUnique.mockResolvedValue({
    id: userId,
    role,
    isSuspended: false,
    suspensionReason: null,
    ...extra,
  });
}

describe("FlatBuddy API integration tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) =>
      fn(mockPrisma),
    );
  });

  describe("Health & security headers", () => {
    it("returns 200 ok with hardened security headers when DB is reachable", async () => {
      const response = await request(app).get("/api/health");

      expect(response.status).toBe(200);
      expect(response.body.status).toBe("ok");
      expect(response.body.database).toBe("ok");
      expect(response.body.redis).toBe("disabled");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["x-frame-options"]).toBe("DENY");
      expect(response.headers["x-powered-by"]).toBeUndefined();
    });

    it("returns 503 degraded when DB health check fails", async () => {
      mockPrisma.$queryRaw.mockRejectedValueOnce(new Error("db down"));

      const response = await request(app).get("/api/health");

      expect(response.status).toBe(503);
      expect(response.body.status).toBe("degraded");
      expect(response.body.database).toBe("error");
    });
  });

  describe("Auth, RBAC & role-switch guards", () => {
    it("rejects unauthenticated requests to protected endpoints with 401", async () => {
      const response = await request(app).get("/api/matches");
      expect(response.status).toBe(401);
    });

    it("blocks TENANT from accessing ADMIN endpoints with 403", async () => {
      mockAuthenticatedUser("tenant-1", "TENANT");

      const response = await request(app)
        .get("/api/admin/overview")
        .set("Authorization", authHeader("tenant-1", "TENANT"));

      expect(response.status).toBe(403);
    });

    it("blocks ADMIN from self-downgrading via PUT /api/profile/role", async () => {
      mockAuthenticatedUser("admin-1", "ADMIN");

      const response = await request(app)
        .put("/api/profile/role")
        .set("Authorization", authHeader("admin-1", "ADMIN"))
        .send({ role: "TENANT" });

      expect(response.status).toBe(403);
    });

    it("blocks role switch while landlord owns live listings", async () => {
      mockAuthenticatedUser("landlord-1", "LANDLORD");
      mockPrisma.subscription.findUnique.mockResolvedValue(null);
      mockPrisma.property.count.mockResolvedValue(1);
      mockPrisma.group.count.mockResolvedValue(0);

      const response = await request(app)
        .put("/api/profile/role")
        .set("Authorization", authHeader("landlord-1", "LANDLORD"))
        .send({ role: "TENANT" });

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/live property listings/i);
    });

    it("blocks already-APPROVED landlord from resetting verification to PENDING", async () => {
      mockPrisma.user.findUnique
        .mockResolvedValueOnce({ id: "landlord-1", role: "LANDLORD", isSuspended: false, suspensionReason: null })
        .mockResolvedValueOnce({ landlordVerificationStatus: "APPROVED" });

      const response = await request(app)
        .post("/api/profile/verification")
        .set("Authorization", authHeader("landlord-1", "LANDLORD"))
        .send({ documentUrl: "https://example.com/proof.pdf" });

      expect(response.status).toBe(409);
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it("detects refresh token reuse and revokes all active sessions", async () => {
      const reusedToken = signRefreshToken({ sub: "user-1", role: "TENANT" });
      mockPrisma.refreshToken.findFirst.mockResolvedValue({
        id: "rt-1",
        userId: "user-1",
        tokenHash: hashToken(reusedToken),
        revokedAt: new Date("2026-12-19T00:00:00.000Z"),
        expiresAt: new Date("2027-01-19T00:00:00.000Z"),
        user: { id: "user-1", role: "TENANT", isSuspended: false, suspensionReason: null },
      });
      mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 2 });

      const response = await request(app)
        .post("/api/auth/refresh")
        .set("Cookie", [`flatbuddy_refresh=${reusedToken}`]);

      expect(response.status).toBe(401);
      expect(response.body.message).toMatch(/reuse detected/i);
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
    });
  });

  describe("Properties, visits & reports lifecycle", () => {
    it("rejects GET /api/properties when minRent > maxRent", async () => {
      const response = await request(app).get("/api/properties?minRent=25000&maxRent=10000");
      expect(response.status).toBe(400);
    });

    it("enforces owner RBAC on PATCH and DELETE /api/properties/:id", async () => {
      mockAuthenticatedUser("landlord-2", "LANDLORD");
      mockPrisma.property.findUnique.mockResolvedValue({
        id: "prop-1",
        ownerId: "landlord-1",
        availableBeds: 1,
        totalBeds: 2,
        status: "ACTIVE",
      });

      const patchRes = await request(app)
        .patch("/api/properties/prop-1")
        .set("Authorization", authHeader("landlord-2", "LANDLORD"))
        .send({ status: "PAUSED" });
      expect(patchRes.status).toBe(403);

      mockAuthenticatedUser("landlord-2", "LANDLORD");
      mockPrisma.property.findUnique.mockResolvedValue({ id: "prop-1", ownerId: "landlord-1" });
      const deleteRes = await request(app)
        .delete("/api/properties/prop-1")
        .set("Authorization", authHeader("landlord-2", "LANDLORD"));
      expect(deleteRes.status).toBe(403);
    });

    it("allows owner to delete their own property", async () => {
      mockAuthenticatedUser("landlord-1", "LANDLORD");
      mockPrisma.property.findUnique.mockResolvedValue({ id: "prop-1", ownerId: "landlord-1" });
      mockPrisma.property.delete.mockResolvedValue({ id: "prop-1" });

      const response = await request(app)
        .delete("/api/properties/prop-1")
        .set("Authorization", authHeader("landlord-1", "LANDLORD"));

      expect(response.status).toBe(204);
      expect(mockPrisma.property.delete).toHaveBeenCalledWith({ where: { id: "prop-1" } });
    });

    it("allows requester to cancel a PENDING visit and rejects non-pending visits", async () => {
      mockAuthenticatedUser("tenant-1", "TENANT");
      mockPrisma.visitRequest.findUnique.mockResolvedValue({
        id: "visit-1",
        requesterId: "tenant-1",
        status: "PENDING",
      });
      mockPrisma.visitRequest.deleteMany.mockResolvedValue({ count: 1 });

      const okRes = await request(app)
        .delete("/api/visits/visit-1")
        .set("Authorization", authHeader("tenant-1", "TENANT"));
      expect(okRes.status).toBe(204);

      mockAuthenticatedUser("tenant-1", "TENANT");
      mockPrisma.visitRequest.findUnique.mockResolvedValue({
        id: "visit-1",
        requesterId: "tenant-1",
        status: "APPROVED",
      });
      mockPrisma.visitRequest.deleteMany.mockResolvedValue({ count: 0 });

      const conflictRes = await request(app)
        .delete("/api/visits/visit-1")
        .set("Authorization", authHeader("tenant-1", "TENANT"));
      expect(conflictRes.status).toBe(409);
    });

    it("validates, deduplicates, and creates reports via POST /api/reports", async () => {
      mockAuthenticatedUser("tenant-1", "TENANT");
      const missingTarget = await request(app)
        .post("/api/reports")
        .set("Authorization", authHeader("tenant-1", "TENANT"))
        .send({ reason: "Spam" });
      expect(missingTarget.status).toBe(400);

      mockAuthenticatedUser("tenant-1", "TENANT");
      const selfReport = await request(app)
        .post("/api/reports")
        .set("Authorization", authHeader("tenant-1", "TENANT"))
        .send({ reportedUserId: "tenant-1", reason: "Testing self" });
      expect(selfReport.status).toBe(400);

      mockPrisma.user.findUnique
        .mockResolvedValueOnce({ id: "tenant-1", role: "TENANT", isSuspended: false, suspensionReason: null })
        .mockResolvedValueOnce({ id: "tenant-2" });
      mockPrisma.report.findFirst.mockResolvedValue({ id: "open-1" });
      const duplicate = await request(app)
        .post("/api/reports")
        .set("Authorization", authHeader("tenant-1", "TENANT"))
        .send({ reportedUserId: "tenant-2", reason: "Repeated spam" });
      expect(duplicate.status).toBe(409);

      mockPrisma.user.findUnique
        .mockResolvedValueOnce({ id: "tenant-1", role: "TENANT", isSuspended: false, suspensionReason: null })
        .mockResolvedValueOnce({ id: "tenant-2" });
      mockPrisma.report.findFirst.mockResolvedValue(null);
      mockPrisma.report.create.mockResolvedValue({
        id: "rep-1",
        reportedUserId: "tenant-2",
        propertyId: null,
        reason: "Repeated spam",
        details: null,
        resolved: false,
        createdAt: new Date("2026-12-20T12:00:00.000Z"),
      });
      const created = await request(app)
        .post("/api/reports")
        .set("Authorization", authHeader("tenant-1", "TENANT"))
        .send({ reportedUserId: "tenant-2", reason: "Repeated spam" });
      expect(created.status).toBe(201);
      expect(created.body.id).toBe("rep-1");
    });
  });

  describe("Stripe webhook signature, deduplication & ordering", () => {
    it("rejects webhooks missing stripe-signature with 400", async () => {
      const response = await request(app)
        .post("/api/billing/webhook")
        .set("Content-Type", "application/json")
        .send(Buffer.from("{}"));

      expect(response.status).toBe(400);
    });

    it("ignores duplicate Stripe event IDs idempotently", async () => {
      mockConstructEvent.mockReturnValue({
        id: "evt_duplicate_1",
        type: "customer.subscription.updated",
        created: 1700000100,
        data: { object: { id: "sub_123" } },
      });
      mockPrisma.stripeWebhookEvent.create.mockRejectedValueOnce({ code: "P2002" });

      const response = await request(app)
        .post("/api/billing/webhook")
        .set("stripe-signature", "sig_valid")
        .set("Content-Type", "application/json")
        .send(Buffer.from("{}"));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ received: true, duplicate: true });
      expect(mockPrisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it("ignores out-of-order stale subscription events", async () => {
      mockConstructEvent.mockReturnValue({
        id: "evt_stale_2",
        type: "customer.subscription.updated",
        created: 1700000050,
        data: {
          object: {
            id: "sub_123",
            customer: "cus_123",
            status: "active",
            metadata: { userId: "user-1", plan: "TENANT_PRO" },
            items: { data: [{ price: { id: "price_1" }, current_period_end: 1800000000 }] },
            cancel_at_period_end: false,
            canceled_at: null,
          },
        },
      });
      mockPrisma.stripeWebhookEvent.create.mockResolvedValue({ id: "evt_stale_2" });
      mockPrisma.subscription.findFirst.mockResolvedValue({
        userId: "user-1",
        plan: "TENANT_PRO",
        lastStripeEventCreated: 1700000200,
      });

      const response = await request(app)
        .post("/api/billing/webhook")
        .set("stripe-signature", "sig_valid")
        .set("Content-Type", "application/json")
        .send(Buffer.from("{}"));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ received: true });
      expect(mockPrisma.subscription.upsert).not.toHaveBeenCalled();
    });
  });

  describe("GET /api/matches paywall & tiering", () => {
    const viewer = {
      id: "viewer-1",
      role: "TENANT",
      isSuspended: false,
      suspensionReason: null,
      profile: {
        targetCityId: "city-blr",
        budgetMin: 12000,
        budgetMax: 16000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-01-10T00:00:00.000Z"),
        gender: "male",
      },
      preference: {
        foodPreference: "VEGETARIAN",
        smokingPreference: "NO",
        drinkingPreference: "NO",
        cleanlinessLevel: 4,
        sleepSchedule: "Early riser",
        petsFriendly: false,
        genderPreference: "any",
        languagePreferences: ["English"],
        interests: ["Gym"],
        dealbreakers: [],
      },
    };

    const candidate = {
      id: "cand-1",
      role: "TENANT",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-15T00:00:00.000Z"),
      profile: {
        fullName: "Rohan",
        targetCityId: "city-blr",
        budgetMin: 12000,
        budgetMax: 15000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-01-12T00:00:00.000Z"),
        gender: "male",
      },
      preference: {
        foodPreference: "VEGETARIAN",
        smokingPreference: "YES",
        drinkingPreference: "NO",
        cleanlinessLevel: 4,
        sleepSchedule: "Early riser",
        petsFriendly: false,
        genderPreference: "any",
        languagePreferences: ["English"],
        interests: ["Gym"],
        dealbreakers: [],
      },
    };

    it("gates aligned breakdown & advanced filters behind TENANT_PRO while keeping trade-offs visible", async () => {
      mockPrisma.user.findUnique
        .mockResolvedValueOnce({ id: "viewer-1", role: "TENANT", isSuspended: false, suspensionReason: null })
        .mockResolvedValueOnce(viewer);
      mockPrisma.subscription.findUnique.mockResolvedValue(null);
      mockPrisma.connectionRequest.findMany.mockResolvedValue([]);
      mockPrisma.savedProperty.findMany.mockResolvedValue([]);
      mockPrisma.user.findMany.mockResolvedValue([candidate]);

      const freeRes = await request(app)
        .get("/api/matches")
        .set("Authorization", authHeader("viewer-1", "TENANT"));

      expect(freeRes.status).toBe(200);
      expect(freeRes.body).toHaveLength(1);
      expect(freeRes.body[0].fitTier).toBe("HAS_TRADEOFFS");
      expect(freeRes.body[0].aligned).toEqual([]);
      expect(freeRes.body[0].tradeoffs.length).toBeGreaterThan(0);

      mockPrisma.user.findUnique
        .mockResolvedValueOnce({ id: "viewer-1", role: "TENANT", isSuspended: false, suspensionReason: null })
        .mockResolvedValueOnce(viewer);
      mockPrisma.subscription.findUnique.mockResolvedValue(null);
      const blockedFilterRes = await request(app)
        .get("/api/matches?minFitTier=EXACT_FIT")
        .set("Authorization", authHeader("viewer-1", "TENANT"));
      expect(blockedFilterRes.status).toBe(403);
    });
  });
});
