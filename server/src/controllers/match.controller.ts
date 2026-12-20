import { ConnectionStatus, ListingStatus, OccupationType, UserRole } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { publicTenantSelect } from "../lib/public-selects.js";
import { getSubscriptionAccess } from "../lib/subscriptions.js";
import {
  compareMatchEvaluations,
  evaluateTenantMatch,
  FIT_TIER_RANK,
  type FitTier,
  type SharedPropertySummary,
} from "../utils/compatibility.js";

const MAX_CANDIDATE_POOL = 500;

const matchFilterSchema = z.object({
  minFitTier: z.enum(["EXACT_FIT", "GOOD_FIT", "HAS_TRADEOFFS"]).optional(),
  occupation: z.nativeEnum(OccupationType).optional(),
  interest: z.string().trim().min(1).max(40).optional(),
  onlySharedProperties: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
  sortBy: z.enum(["best_fit", "budget_overlap", "move_in", "recent"]).default("best_fit"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function listPotentialMatches(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const filters = matchFilterSchema.parse(req.query);
  const hasPremiumFilters = Boolean(filters.minFitTier || filters.occupation || filters.interest);

  const [currentUser, subscriptionAccess, declinedConnections, viewerSavedProperties] = await Promise.all([
    prisma.user.findUnique({
      where: { id: req.auth.userId },
      include: {
        profile: true,
        preference: true,
      },
    }),
    getSubscriptionAccess(req.auth.userId),
    prisma.connectionRequest.findMany({
      where: {
        status: ConnectionStatus.DECLINED,
        OR: [{ senderId: req.auth.userId }, { receiverId: req.auth.userId }],
      },
      select: {
        senderId: true,
        receiverId: true,
      },
    }),
    prisma.savedProperty.findMany({
      where: {
        userId: req.auth.userId,
        property: {
          status: ListingStatus.ACTIVE,
        },
      },
      select: {
        propertyId: true,
        property: {
          select: {
            id: true,
            title: true,
            areaName: true,
          },
        },
      },
    }),
  ]);

  if (!currentUser?.profile?.targetCityId) {
    return res.status(400).json({ message: "Choose a target city to discover tenant partners." });
  }

  const hasProInsights = subscriptionAccess.hasTenantPro || req.auth.role === UserRole.ADMIN;

  if (hasPremiumFilters && !hasProInsights) {
    return res.status(403).json({
      message: "Advanced match filters are available on Tenant Pro.",
    });
  }

  const declinedUserIds = declinedConnections.map((connection) =>
    connection.senderId === currentUser.id ? connection.receiverId : connection.senderId,
  );
  const excludedIds = [currentUser.id, ...new Set(declinedUserIds)];

  const candidates = await prisma.user.findMany({
    where: {
      id: { notIn: excludedIds },
      role: UserRole.TENANT,
      isEmailVerified: true,
      isSuspended: false,
      profile: {
        is: {
          targetCityId: currentUser.profile.targetCityId,
          occupation: filters.occupation,
        },
      },
    },
    select: {
      ...publicTenantSelect,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
    take: MAX_CANDIDATE_POOL,
  });

  // Property-anchored matching: single batched query for shared ACTIVE saved listings
  const viewerSavedMap = new Map<string, SharedPropertySummary>(
    viewerSavedProperties.map((row) => [row.propertyId, row.property]),
  );
  const sharedPropertiesByUser = new Map<string, SharedPropertySummary[]>();

  if (viewerSavedMap.size > 0 && candidates.length > 0) {
    const candidateSaves = await prisma.savedProperty.findMany({
      where: {
        userId: { in: candidates.map((candidate) => candidate.id) },
        propertyId: { in: [...viewerSavedMap.keys()] },
      },
      select: {
        userId: true,
        propertyId: true,
      },
    });

    for (const save of candidateSaves) {
      const property = viewerSavedMap.get(save.propertyId);
      if (!property) {
        continue;
      }
      const existing = sharedPropertiesByUser.get(save.userId) ?? [];
      existing.push(property);
      sharedPropertiesByUser.set(save.userId, existing);
    }
  }

  const interestFilter = filters.interest?.toLowerCase();
  const minTierRank = filters.minFitTier ? FIT_TIER_RANK[filters.minFitTier as FitTier] : null;

  const evaluatedMatches = candidates
    .map((candidate) => {
      const sharedSavedProperties = sharedPropertiesByUser.get(candidate.id) ?? [];
      const evaluation = evaluateTenantMatch(currentUser, candidate, sharedSavedProperties);

      return {
        candidate,
        evaluation,
      };
    })
    .filter(({ candidate, evaluation }) => {
      if (!evaluation.isEligible) {
        return false;
      }

      if (
        interestFilter &&
        !candidate.preference?.interests.some((item) => item.toLowerCase().includes(interestFilter))
      ) {
        return false;
      }

      if (minTierRank !== null && evaluation.sortKey.tierRank > minTierRank) {
        return false;
      }

      if (filters.onlySharedProperties && evaluation.sharedSavedPropertyCount === 0) {
        return false;
      }

      return true;
    })
    .sort((left, right) => {
      switch (filters.sortBy) {
        case "budget_overlap": {
          const ratioDiff =
            right.evaluation.sortKey.budgetOverlapRatio - left.evaluation.sortKey.budgetOverlapRatio;
          return ratioDiff !== 0 ? ratioDiff : compareMatchEvaluations(left.evaluation, right.evaluation);
        }
        case "move_in": {
          const gapDiff = left.evaluation.sortKey.moveInGapDays - right.evaluation.sortKey.moveInGapDays;
          return gapDiff !== 0 ? gapDiff : compareMatchEvaluations(left.evaluation, right.evaluation);
        }
        case "recent": {
          const recencyDiff = right.candidate.updatedAt.getTime() - left.candidate.updatedAt.getTime();
          return recencyDiff !== 0 ? recencyDiff : compareMatchEvaluations(left.evaluation, right.evaluation);
        }
        case "best_fit":
        default:
          return compareMatchEvaluations(left.evaluation, right.evaluation);
      }
    });

  const pagedMatches = evaluatedMatches.slice(filters.offset, filters.offset + filters.limit);

  return res.json(
    pagedMatches.map(({ candidate, evaluation }) => {
      const { updatedAt: _updatedAt, ...publicCandidate } = candidate;

      return {
        user: publicCandidate,
        fitTier: evaluation.fitTier,
        // Safety & friction warnings are always visible; detailed alignment breakdown stays Pro-gated.
        tradeoffs: evaluation.tradeoffs,
        aligned: hasProInsights ? evaluation.aligned : [],
        budgetOverlapRange: evaluation.budgetOverlapRange,
        moveInGapDays: evaluation.moveInGapDays,
        sameArea: evaluation.sameArea,
        sharedSavedPropertyCount: evaluation.sharedSavedPropertyCount,
        sharedSavedProperties: hasProInsights ? evaluation.sharedSavedProperties : [],
      };
    }),
  );
}
