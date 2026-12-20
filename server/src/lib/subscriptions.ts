import { SubscriptionPlan, SubscriptionStatus } from "@prisma/client";
import { prisma } from "./prisma.js";

const entitledStatuses: SubscriptionStatus[] = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.TRIALING,
];

export const FREE_TENANT_PENDING_REQUEST_LIMIT = 3;
export const FREE_LANDLORD_ACTIVE_LISTING_LIMIT = 2;

type SubscriptionEntitlementShape = {
  status: SubscriptionStatus;
  currentPeriodEnd?: Date | null;
};

type SubscriptionPlanShape = SubscriptionEntitlementShape & {
  plan: SubscriptionPlan;
};

export function isSubscriptionEntitled(
  subscription: SubscriptionEntitlementShape | null | undefined,
  now = new Date(),
) {
  if (!subscription || !entitledStatuses.includes(subscription.status)) {
    return false;
  }

  if (subscription.currentPeriodEnd && subscription.currentPeriodEnd <= now) {
    return false;
  }

  return true;
}

export function hasPlanAccess(
  subscription: SubscriptionPlanShape | null | undefined,
  plan: SubscriptionPlan,
  now = new Date(),
) {
  return Boolean(subscription && isSubscriptionEntitled(subscription, now) && subscription.plan === plan);
}

export async function getSubscriptionAccess(userId: string) {
  const subscription = await prisma.subscription.findUnique({
    where: { userId },
    select: {
      plan: true,
      status: true,
      currentPeriodEnd: true,
    },
  });

  const now = new Date();
  const isEntitled = isSubscriptionEntitled(subscription, now);

  return {
    subscription,
    isEntitled,
    hasTenantPro: hasPlanAccess(subscription, SubscriptionPlan.TENANT_PRO, now),
    hasLandlordPro: hasPlanAccess(subscription, SubscriptionPlan.LANDLORD_PRO, now),
  };
}
