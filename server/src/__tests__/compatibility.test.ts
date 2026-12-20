import { describe, expect, it } from "vitest";
import {
  calculateBudgetOverlap,
  calculateMoveInGapDays,
  compareMatchEvaluations,
  evaluateTenantMatch,
  type UserForMatching,
} from "../utils/compatibility.js";

function makeTenant(overrides: Partial<UserForMatching> = {}): UserForMatching {
  return {
    profile: {
      targetCityId: "city-blr",
      budgetMin: 12000,
      budgetMax: 16000,
      preferredArea: "HSR Layout",
      moveInDate: new Date("2027-01-10T00:00:00.000Z"),
      gender: "male",
      ...overrides.profile,
    },
    preference: {
      foodPreference: "VEGETARIAN",
      smokingPreference: "NO",
      drinkingPreference: "NO",
      cleanlinessLevel: 4,
      sleepSchedule: "Early riser",
      petsFriendly: false,
      genderPreference: "any",
      languagePreferences: ["English", "Hindi"],
      interests: ["Gym", "Cricket"],
      dealbreakers: [],
      ...overrides.preference,
    },
  };
}

describe("Constraint-first tenant matching engine", () => {
  it("computes continuous budget IoU ratio instead of a binary Rs.1 cliff", () => {
    const viewer = makeTenant({
      profile: {
        targetCityId: "city-blr",
        budgetMin: 10000,
        budgetMax: 15000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-01-10T00:00:00.000Z"),
        gender: "male",
      },
    });
    const edgeTouch = makeTenant({
      profile: {
        targetCityId: "city-blr",
        budgetMin: 15000,
        budgetMax: 20000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-01-10T00:00:00.000Z"),
        gender: "male",
      },
    });
    const strongOverlap = makeTenant({
      profile: {
        targetCityId: "city-blr",
        budgetMin: 11000,
        budgetMax: 15000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-01-10T00:00:00.000Z"),
        gender: "male",
      },
    });

    expect(calculateBudgetOverlap(viewer, edgeTouch).overlapRange).toEqual({
      min: 15000,
      max: 15000,
      ratio: 0,
    });
    expect(calculateBudgetOverlap(viewer, strongOverlap).overlapRange?.ratio).toBe(0.8);

    expect(evaluateTenantMatch(viewer, edgeTouch).fitTier).toBe("GOOD_FIT");
    expect(evaluateTenantMatch(viewer, strongOverlap).fitTier).toBe("EXACT_FIT");
  });

  it("prevents shared hobbies from hiding a major lifestyle conflict", () => {
    const viewer = makeTenant();
    const smokerWithManyHobbies = makeTenant({
      preference: {
        foodPreference: "VEGETARIAN",
        smokingPreference: "YES",
        drinkingPreference: "NO",
        cleanlinessLevel: 4,
        sleepSchedule: "Early riser",
        petsFriendly: false,
        genderPreference: "any",
        languagePreferences: ["English", "Hindi"],
        interests: ["Gym", "Cricket", "Music", "Coding", "Travel", "Chess"],
        dealbreakers: [],
      },
    });

    const result = evaluateTenantMatch(viewer, smokerWithManyHobbies);
    expect(result.isEligible).toBe(true);
    expect(result.fitTier).toBe("HAS_TRADEOFFS");
    expect(result.tradeoffs.some((item) => item.severity === "major" && item.label.includes("Smoking"))).toBe(
      true,
    );
  });

  it("enforces mutual user-configured hard dealbreakers", () => {
    const strictViewer = makeTenant({
      preference: {
        foodPreference: "VEGETARIAN",
        smokingPreference: "NO",
        drinkingPreference: "NO",
        cleanlinessLevel: 4,
        sleepSchedule: "Early riser",
        petsFriendly: false,
        genderPreference: "any",
        languagePreferences: ["English"],
        interests: [],
        dealbreakers: ["NO_SMOKING", "NO_DRINKING", "SAME_FOOD", "BUDGET_OVERLAP", "PETS_REQUIRED"],
      },
    });

    const conflictingCandidate = makeTenant({
      profile: {
        targetCityId: "city-blr",
        budgetMin: 22000,
        budgetMax: 28000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-01-10T00:00:00.000Z"),
        gender: "male",
      },
      preference: {
        foodPreference: "NON_VEGETARIAN",
        smokingPreference: "YES",
        drinkingPreference: "OCCASIONAL",
        cleanlinessLevel: 4,
        sleepSchedule: "Early riser",
        petsFriendly: false,
        genderPreference: "any",
        languagePreferences: ["English"],
        interests: [],
        dealbreakers: [],
      },
    });

    const result = evaluateTenantMatch(strictViewer, conflictingCandidate);
    expect(result.isEligible).toBe(false);
    expect(result.blockedReasons).toHaveLength(5);

    // Symmetry check: candidate viewing strict user is blocked too
    const reverse = evaluateTenantMatch(conflictingCandidate, strictViewer);
    expect(reverse.isEligible).toBe(false);
  });

  it("enforces mutual genderPreference and SAME_GENDER dealbreaker", () => {
    const femaleOnly = makeTenant({
      profile: {
        targetCityId: "city-blr",
        budgetMin: 12000,
        budgetMax: 16000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-01-10T00:00:00.000Z"),
        gender: "female",
      },
      preference: {
        foodPreference: "FLEXIBLE",
        smokingPreference: "NO",
        drinkingPreference: "NO",
        cleanlinessLevel: 4,
        sleepSchedule: "Balanced",
        petsFriendly: false,
        genderPreference: "Female",
        languagePreferences: ["English"],
        interests: [],
        dealbreakers: ["SAME_GENDER"],
      },
    });
    const maleOpen = makeTenant();

    expect(evaluateTenantMatch(femaleOnly, maleOpen).isEligible).toBe(false);
    expect(evaluateTenantMatch(maleOpen, femaleOnly).isEligible).toBe(false);
  });

  it("treats FLEXIBLE preferences as compatible and matches interests/languages case-insensitively", () => {
    const viewer = makeTenant();
    const flexCandidate = makeTenant({
      preference: {
        foodPreference: "FLEXIBLE",
        smokingPreference: "FLEXIBLE",
        drinkingPreference: "FLEXIBLE",
        cleanlinessLevel: 4,
        sleepSchedule: "Flexible",
        petsFriendly: true,
        genderPreference: "any",
        languagePreferences: ["english", "TAMIL"],
        interests: ["gym", "Reading"],
        dealbreakers: [],
      },
    });

    const result = evaluateTenantMatch(viewer, flexCandidate);
    expect(result.fitTier).toBe("EXACT_FIT");
    expect(result.tradeoffs).toHaveLength(0);
    expect(result.sharedInterests).toEqual(["Gym"]);
    expect(result.sharedLanguages).toEqual(["English"]);
  });

  it("flags major cleanliness, sleep schedule, and move-in date gaps", () => {
    const viewer = makeTenant();
    const mismatched = makeTenant({
      profile: {
        targetCityId: "city-blr",
        budgetMin: 12000,
        budgetMax: 16000,
        preferredArea: "HSR Layout",
        moveInDate: new Date("2027-05-01T00:00:00.000Z"),
        gender: "male",
      },
      preference: {
        foodPreference: "VEGETARIAN",
        smokingPreference: "NO",
        drinkingPreference: "NO",
        cleanlinessLevel: 1,
        sleepSchedule: "Night owl",
        petsFriendly: false,
        genderPreference: "any",
        languagePreferences: ["English"],
        interests: [],
        dealbreakers: [],
      },
    });

    expect(calculateMoveInGapDays(viewer, mismatched)).toBeGreaterThan(90);
    const result = evaluateTenantMatch(viewer, mismatched);
    expect(result.fitTier).toBe("HAS_TRADEOFFS");
    expect(result.tradeoffs.filter((item) => item.severity === "major")).toHaveLength(3);
  });

  it("prioritizes shared saved listings as a property-anchored tie-breaker", () => {
    const viewer = makeTenant();
    const candidate = makeTenant();

    const withSharedListing = evaluateTenantMatch(viewer, candidate, [
      { id: "prop-1", title: "Sunny 2BHK", areaName: "HSR Layout" },
    ]);
    const withoutSharedListing = evaluateTenantMatch(viewer, candidate, []);

    expect(withSharedListing.sharedSavedPropertyCount).toBe(1);
    expect(withSharedListing.aligned.some((item) => item.label.includes("Sunny 2BHK"))).toBe(true);
    expect(compareMatchEvaluations(withSharedListing, withoutSharedListing)).toBeLessThan(0);
  });
});
