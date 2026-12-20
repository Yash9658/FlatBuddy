import type {
  DrinkingPreference,
  FoodPreference,
  MatchDealbreaker,
  SmokingPreference,
} from "@prisma/client";

export type FitTier = "EXACT_FIT" | "GOOD_FIT" | "HAS_TRADEOFFS";

export type MatchSignalCategory =
  | "budget"
  | "location"
  | "lifestyle"
  | "schedule"
  | "interests"
  | "languages"
  | "shared_property";

export type MatchReason = {
  category: MatchSignalCategory;
  label: string;
  severity?: "minor" | "major";
};

export type BudgetOverlapRange = {
  min: number;
  max: number;
  ratio: number;
};

export type SharedPropertySummary = {
  id: string;
  title: string;
  areaName: string;
};

export type UserForMatching = {
  id?: string;
  profile: {
    targetCityId: string | null;
    budgetMin: number | null;
    budgetMax: number | null;
    preferredArea: string | null;
    moveInDate: Date | null;
    gender?: string | null;
  } | null;
  preference: {
    foodPreference: FoodPreference;
    smokingPreference: SmokingPreference;
    drinkingPreference: DrinkingPreference;
    cleanlinessLevel?: number | null;
    sleepSchedule?: string | null;
    petsFriendly?: boolean | null;
    genderPreference?: string | null;
    languagePreferences?: string[];
    interests: string[];
    dealbreakers?: MatchDealbreaker[];
  } | null;
};

export type MatchEvaluation = {
  isEligible: boolean;
  blockedReasons: string[];
  fitTier: FitTier;
  aligned: MatchReason[];
  tradeoffs: MatchReason[];
  budgetOverlapRange: BudgetOverlapRange | null;
  moveInGapDays: number | null;
  sharedInterests: string[];
  sharedLanguages: string[];
  sameArea: boolean;
  sharedSavedProperties: SharedPropertySummary[];
  sharedSavedPropertyCount: number;
  sortKey: {
    tierRank: number;
    tradeoffCount: number;
    sharedSavedPropertyCount: number;
    sameArea: number;
    budgetOverlapRatio: number;
    moveInGapDays: number;
    sharedSignalCount: number;
  };
};

export const FIT_TIER_RANK: Record<FitTier, number> = {
  EXACT_FIT: 0,
  GOOD_FIT: 1,
  HAS_TRADEOFFS: 2,
};

function normalizeText(value: string | null | undefined) {
  return value?.trim().toLowerCase() ?? "";
}

function normalizeGender(value: string | null | undefined) {
  const normalized = normalizeText(value);
  if (!normalized) {
    return "";
  }
  if (["female", "woman", "women", "f", "female only", "female-only", "women only"].includes(normalized)) {
    return "female";
  }
  if (["male", "man", "men", "m", "male only", "male-only", "men only"].includes(normalized)) {
    return "male";
  }
  if (["any", "flexible", "no preference", "all", "open"].includes(normalized)) {
    return "any";
  }
  return normalized;
}

function normalizeSleepBucket(value: string | null | undefined): "early" | "balanced" | "night" | "flexible" | null {
  const normalized = normalizeText(value);
  if (!normalized) {
    return null;
  }
  if (normalized.includes("flex") || normalized.includes("any")) {
    return "flexible";
  }
  if (normalized.includes("early") || normalized.includes("morning")) {
    return "early";
  }
  if (normalized.includes("night") || normalized.includes("late") || normalized.includes("owl")) {
    return "night";
  }
  if (normalized.includes("balanc") || normalized.includes("regular") || normalized.includes("normal")) {
    return "balanced";
  }
  return null;
}

function intersectStringsCaseInsensitive(left: string[] | undefined, right: string[] | undefined) {
  if (!left?.length || !right?.length) {
    return [];
  }

  const rightSet = new Set(right.map((item) => normalizeText(item)).filter(Boolean));
  const seen = new Set<string>();
  const shared: string[] = [];

  for (const item of left) {
    const trimmed = item.trim();
    const key = normalizeText(trimmed);
    if (key && rightSet.has(key) && !seen.has(key)) {
      seen.add(key);
      shared.push(trimmed);
    }
  }

  return shared;
}

function formatInr(amount: number) {
  return `Rs. ${amount.toLocaleString("en-IN")}`;
}

function formatEnumLabel(value: string) {
  return value
    .toLowerCase()
    .split("_")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

function hasValidBudget(profile: UserForMatching["profile"]): profile is NonNullable<UserForMatching["profile"]> & {
  budgetMin: number;
  budgetMax: number;
} {
  return Boolean(
    profile &&
      typeof profile.budgetMin === "number" &&
      typeof profile.budgetMax === "number" &&
      profile.budgetMin > 0 &&
      profile.budgetMax > 0 &&
      profile.budgetMax >= profile.budgetMin,
  );
}

export function getSharedInterests(current: UserForMatching, candidate: UserForMatching) {
  return intersectStringsCaseInsensitive(current.preference?.interests, candidate.preference?.interests);
}

export function getSharedLanguages(current: UserForMatching, candidate: UserForMatching) {
  return intersectStringsCaseInsensitive(
    current.preference?.languagePreferences,
    candidate.preference?.languagePreferences,
  );
}

export function calculateBudgetOverlap(
  current: UserForMatching,
  candidate: UserForMatching,
): { overlapRange: BudgetOverlapRange | null; gap: number | null } {
  if (!hasValidBudget(current.profile) || !hasValidBudget(candidate.profile)) {
    return { overlapRange: null, gap: null };
  }

  const overlapMin = Math.max(current.profile.budgetMin, candidate.profile.budgetMin);
  const overlapMax = Math.min(current.profile.budgetMax, candidate.profile.budgetMax);

  if (overlapMax < overlapMin) {
    return {
      overlapRange: null,
      gap: overlapMin - overlapMax,
    };
  }

  const unionMin = Math.min(current.profile.budgetMin, candidate.profile.budgetMin);
  const unionMax = Math.max(current.profile.budgetMax, candidate.profile.budgetMax);
  const overlapSpan = overlapMax - overlapMin;
  const unionSpan = unionMax - unionMin;
  const ratio = unionSpan === 0 ? 1 : Number((overlapSpan / unionSpan).toFixed(4));

  return {
    overlapRange: { min: overlapMin, max: overlapMax, ratio },
    gap: 0,
  };
}

export function calculateMoveInGapDays(current: UserForMatching, candidate: UserForMatching): number | null {
  if (!current.profile?.moveInDate || !candidate.profile?.moveInDate) {
    return null;
  }

  const gapMs = Math.abs(current.profile.moveInDate.getTime() - candidate.profile.moveInDate.getTime());
  return Math.round(gapMs / (1000 * 60 * 60 * 24));
}

function checkDirectionalGenderPreference(requester: UserForMatching, target: UserForMatching): string | null {
  const pref = normalizeGender(requester.preference?.genderPreference);
  if (!pref || pref === "any") {
    return null;
  }

  const targetGender = normalizeGender(target.profile?.gender);
  if (!targetGender || targetGender !== pref) {
    return `Requires ${pref} flatmate`;
  }

  return null;
}

function checkDirectionalDealbreakers(
  owner: UserForMatching,
  other: UserForMatching,
  hasBudgetOverlap: boolean | null,
  directionLabel: "Your" | "Their",
): string[] {
  const dealbreakers = owner.preference?.dealbreakers ?? [];
  const reasons: string[] = [];

  for (const rule of dealbreakers) {
    switch (rule) {
      case "BUDGET_OVERLAP": {
        if (hasBudgetOverlap === false) {
          reasons.push(`${directionLabel} dealbreaker: overlapping budget required`);
        }
        break;
      }
      case "NO_SMOKING": {
        const otherSmoking = other.preference?.smokingPreference;
        if (otherSmoking === "YES" || otherSmoking === "OCCASIONAL") {
          reasons.push(`${directionLabel} dealbreaker: non-smoking flatmate required`);
        }
        break;
      }
      case "NO_DRINKING": {
        const otherDrinking = other.preference?.drinkingPreference;
        if (otherDrinking === "YES" || otherDrinking === "OCCASIONAL") {
          reasons.push(`${directionLabel} dealbreaker: non-drinking flatmate required`);
        }
        break;
      }
      case "SAME_FOOD": {
        const ownerFood = owner.preference?.foodPreference;
        const otherFood = other.preference?.foodPreference;
        if (ownerFood && otherFood && ownerFood !== "FLEXIBLE" && otherFood !== "FLEXIBLE" && ownerFood !== otherFood) {
          reasons.push(`${directionLabel} dealbreaker: ${ownerFood.toLowerCase().replace("_", " ")} kitchen required`);
        }
        break;
      }
      case "PETS_REQUIRED": {
        if (other.preference?.petsFriendly === false) {
          reasons.push(`${directionLabel} dealbreaker: pet-friendly flatmate required`);
        }
        break;
      }
      case "SAME_GENDER": {
        const ownerGender = normalizeGender(owner.profile?.gender);
        const otherGender = normalizeGender(other.profile?.gender);
        if (ownerGender && ownerGender !== "any" && (!otherGender || otherGender !== ownerGender)) {
          reasons.push(`${directionLabel} dealbreaker: same-gender flatmate required`);
        }
        break;
      }
      default:
        break;
    }
  }

  return reasons;
}

function evaluateSmokingPair(
  current: SmokingPreference | undefined,
  candidate: SmokingPreference | undefined,
): { aligned?: MatchReason; tradeoff?: MatchReason } {
  if (!current || !candidate) {
    return {};
  }
  if (current === "FLEXIBLE" || candidate === "FLEXIBLE") {
    return {};
  }
  if (current === candidate) {
    return {
      aligned: {
        category: "lifestyle",
        label: current === "NO" ? "Both non-smokers" : `Smoking aligned (${formatEnumLabel(current)})`,
      },
    };
  }
  const isMajor = (current === "NO" && candidate === "YES") || (current === "YES" && candidate === "NO");
  return {
    tradeoff: {
      category: "lifestyle",
      label: `Smoking differs (${formatEnumLabel(current)} vs ${formatEnumLabel(candidate)})`,
      severity: isMajor ? "major" : "minor",
    },
  };
}

function evaluateDrinkingPair(
  current: DrinkingPreference | undefined,
  candidate: DrinkingPreference | undefined,
): { aligned?: MatchReason; tradeoff?: MatchReason } {
  if (!current || !candidate) {
    return {};
  }
  if (current === "FLEXIBLE" || candidate === "FLEXIBLE") {
    return {};
  }
  if (current === candidate) {
    return {
      aligned: {
        category: "lifestyle",
        label: current === "NO" ? "Both non-drinkers" : `Drinking aligned (${formatEnumLabel(current)})`,
      },
    };
  }
  const isMajor = (current === "NO" && candidate === "YES") || (current === "YES" && candidate === "NO");
  return {
    tradeoff: {
      category: "lifestyle",
      label: `Drinking differs (${formatEnumLabel(current)} vs ${formatEnumLabel(candidate)})`,
      severity: isMajor ? "major" : "minor",
    },
  };
}

function evaluateFoodPair(
  current: FoodPreference | undefined,
  candidate: FoodPreference | undefined,
): { aligned?: MatchReason; tradeoff?: MatchReason } {
  if (!current || !candidate) {
    return {};
  }
  if (current === "FLEXIBLE" || candidate === "FLEXIBLE") {
    return {};
  }
  if (current === candidate) {
    return {
      aligned: {
        category: "lifestyle",
        label: `Both ${formatEnumLabel(current).toLowerCase()}`,
      },
    };
  }
  const isMajor =
    (current === "VEGETARIAN" && candidate === "NON_VEGETARIAN") ||
    (current === "NON_VEGETARIAN" && candidate === "VEGETARIAN");
  return {
    tradeoff: {
      category: "lifestyle",
      label: `Food differs (${formatEnumLabel(current)} vs ${formatEnumLabel(candidate)})`,
      severity: isMajor ? "major" : "minor",
    },
  };
}

function evaluateCleanlinessPair(
  current: number | null | undefined,
  candidate: number | null | undefined,
): { aligned?: MatchReason; tradeoff?: MatchReason } {
  if (typeof current !== "number" || typeof candidate !== "number") {
    return {};
  }

  const diff = Math.abs(current - candidate);
  if (diff <= 1) {
    return {
      aligned: {
        category: "lifestyle",
        label: diff === 0 ? `Same cleanliness (${current}/5)` : `Similar cleanliness (${current}/5 vs ${candidate}/5)`,
      },
    };
  }

  return {
    tradeoff: {
      category: "lifestyle",
      label: `Cleanliness differs (${current}/5 vs ${candidate}/5)`,
      severity: diff >= 3 ? "major" : "minor",
    },
  };
}

function evaluateSleepPair(
  current: string | null | undefined,
  candidate: string | null | undefined,
): { aligned?: MatchReason; tradeoff?: MatchReason } {
  const bucketA = normalizeSleepBucket(current);
  const bucketB = normalizeSleepBucket(candidate);

  if (!bucketA || !bucketB || bucketA === "flexible" || bucketB === "flexible") {
    return {};
  }

  if (bucketA === bucketB) {
    const label =
      bucketA === "early"
        ? "Both early risers"
        : bucketA === "night"
          ? "Both night owls"
          : "Matching sleep schedule";
    return { aligned: { category: "schedule", label } };
  }

  const isMajor = (bucketA === "early" && bucketB === "night") || (bucketA === "night" && bucketB === "early");
  return {
    tradeoff: {
      category: "schedule",
      label: `Sleep schedules differ (${current?.trim()} vs ${candidate?.trim()})`,
      severity: isMajor ? "major" : "minor",
    },
  };
}

export function evaluateTenantMatch(
  current: UserForMatching,
  candidate: UserForMatching,
  sharedSavedProperties: SharedPropertySummary[] = [],
): MatchEvaluation {
  const { overlapRange, gap: budgetGap } = calculateBudgetOverlap(current, candidate);
  const hasBudgetOverlap = budgetGap === null ? null : budgetGap === 0;
  const moveInGapDays = calculateMoveInGapDays(current, candidate);
  const sharedInterests = getSharedInterests(current, candidate);
  const sharedLanguages = getSharedLanguages(current, candidate);
  const sameArea = Boolean(
    current.profile?.preferredArea?.trim() &&
      candidate.profile?.preferredArea?.trim() &&
      normalizeText(current.profile.preferredArea) === normalizeText(candidate.profile.preferredArea),
  );

  // Stage 1: Hard mutual eligibility gates (never overridden by hobbies or points)
  const blockedReasons: string[] = [];
  const viewerGenderBlock = checkDirectionalGenderPreference(current, candidate);
  if (viewerGenderBlock) {
    blockedReasons.push(`Your preference: ${viewerGenderBlock}`);
  }
  const candidateGenderBlock = checkDirectionalGenderPreference(candidate, current);
  if (candidateGenderBlock) {
    blockedReasons.push(`Their preference: ${candidateGenderBlock}`);
  }
  blockedReasons.push(...checkDirectionalDealbreakers(current, candidate, hasBudgetOverlap, "Your"));
  blockedReasons.push(...checkDirectionalDealbreakers(candidate, current, hasBudgetOverlap, "Their"));

  // Stage 2: Collect concrete aligned signals & explicit trade-offs
  const aligned: MatchReason[] = [];
  const tradeoffs: MatchReason[] = [];

  if (sharedSavedProperties.length > 0) {
    aligned.push({
      category: "shared_property",
      label:
        sharedSavedProperties.length === 1
          ? `Both saved ${sharedSavedProperties[0].title}`
          : `Both saved ${sharedSavedProperties.length} listings`,
    });
  }

  if (overlapRange) {
    if (overlapRange.ratio >= 0.4) {
      aligned.push({
        category: "budget",
        label: `Budget overlaps ${formatInr(overlapRange.min)} - ${formatInr(overlapRange.max)}`,
      });
    } else {
      tradeoffs.push({
        category: "budget",
        label: `Narrow budget overlap (${formatInr(overlapRange.min)} - ${formatInr(overlapRange.max)})`,
        severity: "minor",
      });
    }
  } else if (budgetGap !== null && budgetGap > 0) {
    tradeoffs.push({
      category: "budget",
      label: `Budgets apart by ${formatInr(budgetGap)}`,
      severity: "major",
    });
  }

  if (sameArea && candidate.profile?.preferredArea) {
    aligned.push({
      category: "location",
      label: `Both prefer ${candidate.profile.preferredArea.trim()}`,
    });
  }

  if (moveInGapDays !== null) {
    if (moveInGapDays <= 14) {
      aligned.push({
        category: "schedule",
        label: moveInGapDays === 0 ? "Same move-in date" : `Move-in within ${moveInGapDays} days`,
      });
    } else if (moveInGapDays > 45) {
      tradeoffs.push({
        category: "schedule",
        label: `Move-in dates ${moveInGapDays} days apart`,
        severity: moveInGapDays > 90 ? "major" : "minor",
      });
    }
  }

  for (const result of [
    evaluateSmokingPair(current.preference?.smokingPreference, candidate.preference?.smokingPreference),
    evaluateDrinkingPair(current.preference?.drinkingPreference, candidate.preference?.drinkingPreference),
    evaluateFoodPair(current.preference?.foodPreference, candidate.preference?.foodPreference),
    evaluateCleanlinessPair(current.preference?.cleanlinessLevel, candidate.preference?.cleanlinessLevel),
    evaluateSleepPair(current.preference?.sleepSchedule, candidate.preference?.sleepSchedule),
  ]) {
    if (result.aligned) {
      aligned.push(result.aligned);
    }
    if (result.tradeoff) {
      tradeoffs.push(result.tradeoff);
    }
  }

  if (current.preference?.petsFriendly && candidate.preference?.petsFriendly) {
    aligned.push({
      category: "lifestyle",
      label: "Both pet-friendly",
    });
  }

  if (sharedLanguages.length > 0) {
    aligned.push({
      category: "languages",
      label: `Shared languages: ${sharedLanguages.slice(0, 3).join(", ")}`,
    });
  }

  if (sharedInterests.length > 0) {
    aligned.push({
      category: "interests",
      label: `Shared interests: ${sharedInterests.slice(0, 3).join(", ")}`,
    });
  }

  // Stage 3: Categorical Fit Tier — zero compensatory math (hobbies never cancel a conflict)
  const majorTradeoffs = tradeoffs.filter((item) => item.severity === "major").length;
  const minorTradeoffs = tradeoffs.length - majorTradeoffs;
  const hasCoreAlignment = Boolean(overlapRange || sameArea || sharedSavedProperties.length > 0);

  let fitTier: FitTier;
  if (majorTradeoffs > 0 || minorTradeoffs >= 2 || hasBudgetOverlap === false) {
    fitTier = "HAS_TRADEOFFS";
  } else if (tradeoffs.length === 0 && hasCoreAlignment && aligned.length >= 2) {
    fitTier = "EXACT_FIT";
  } else {
    fitTier = "GOOD_FIT";
  }

  return {
    isEligible: blockedReasons.length === 0,
    blockedReasons,
    fitTier,
    aligned,
    tradeoffs,
    budgetOverlapRange: overlapRange,
    moveInGapDays,
    sharedInterests,
    sharedLanguages,
    sameArea,
    sharedSavedProperties,
    sharedSavedPropertyCount: sharedSavedProperties.length,
    sortKey: {
      tierRank: FIT_TIER_RANK[fitTier],
      tradeoffCount: tradeoffs.length,
      sharedSavedPropertyCount: sharedSavedProperties.length,
      sameArea: sameArea ? 1 : 0,
      budgetOverlapRatio: overlapRange?.ratio ?? 0,
      moveInGapDays: moveInGapDays ?? 9999,
      sharedSignalCount: sharedInterests.length + sharedLanguages.length,
    },
  };
}

export function compareMatchEvaluations(left: MatchEvaluation, right: MatchEvaluation) {
  const a = left.sortKey;
  const b = right.sortKey;

  if (a.tierRank !== b.tierRank) {
    return a.tierRank - b.tierRank;
  }
  if (a.tradeoffCount !== b.tradeoffCount) {
    return a.tradeoffCount - b.tradeoffCount;
  }
  if (a.sharedSavedPropertyCount !== b.sharedSavedPropertyCount) {
    return b.sharedSavedPropertyCount - a.sharedSavedPropertyCount;
  }
  if (a.sameArea !== b.sameArea) {
    return b.sameArea - a.sameArea;
  }
  if (a.budgetOverlapRatio !== b.budgetOverlapRatio) {
    return b.budgetOverlapRatio - a.budgetOverlapRatio;
  }
  if (a.moveInGapDays !== b.moveInGapDays) {
    return a.moveInGapDays - b.moveInGapDays;
  }
  return b.sharedSignalCount - a.sharedSignalCount;
}
