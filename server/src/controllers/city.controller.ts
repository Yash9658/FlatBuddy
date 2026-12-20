import type { Request, Response } from "express";
import { citySeeds } from "../data/cities.js";
import { verifyAccessToken } from "../lib/jwt.js";
import { prisma } from "../lib/prisma.js";
import { publicPropertyOwnerSelect, publicTenantSelect } from "../lib/public-selects.js";
import { CACHE_KEYS, getJsonCache, setJsonCache } from "../lib/redis.js";
import { hasPlanAccess } from "../lib/subscriptions.js";

function activeSeekerWhere(cityId: string, excludeUserId?: string) {
  return {
    id: excludeUserId ? { not: excludeUserId } : undefined,
    role: "TENANT" as const,
    isEmailVerified: true,
    isSuspended: false,
    profile: {
      is: {
        targetCityId: cityId,
      },
    },
  };
}

function getOptionalAuthUserId(req: Request) {
  const authHeader = req.headers.authorization;

  if (!authHeader?.startsWith("Bearer ")) {
    return undefined;
  }

  try {
    return verifyAccessToken(authHeader.slice("Bearer ".length)).sub;
  } catch {
    return undefined;
  }
}

export async function listCities(_req: Request, res: Response) {
  const cached = await getJsonCache<unknown[]>(CACHE_KEYS.citiesList);
  if (cached) {
    res.setHeader("X-Cache", "HIT");
    return res.json(cached);
  }

  const dbCities = await prisma.city.findMany({
    include: {
      areas: true,
      _count: {
        select: {
          profiles: true,
          properties: true,
        },
      },
    },
    orderBy: [{ isFeatured: "desc" }, { name: "asc" }],
  });

  if (dbCities.length > 0) {
    // Single grouped aggregation instead of an N+1 query per city.
    const activeCounts = await prisma.profile.groupBy({
      by: ["targetCityId"],
      where: {
        targetCityId: { in: dbCities.map((city) => city.id) },
        user: {
          role: "TENANT",
          isEmailVerified: true,
          isSuspended: false,
        },
      },
      _count: {
        _all: true,
      },
    });

    const countByCityId = new Map(
      activeCounts
        .filter((row): row is { targetCityId: string; _count: { _all: number } } => row.targetCityId !== null)
        .map((row) => [row.targetCityId, row._count._all]),
    );

    const citiesWithActiveSeekers = dbCities.map((city) => ({
      ...city,
      activeSeekersCount: countByCityId.get(city.id) ?? 0,
    }));

    await setJsonCache(CACHE_KEYS.citiesList, citiesWithActiveSeekers, 120);
    res.setHeader("X-Cache", "MISS");
    return res.json(citiesWithActiveSeekers);
  }

  return res.json(citySeeds);
}

export async function getCityOverview(req: Request, res: Response) {
  const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
  const currentUserId = getOptionalAuthUserId(req);

  if (!currentUserId) {
    const cached = await getJsonCache<unknown>(CACHE_KEYS.cityOverview(slug));
    if (cached) {
      res.setHeader("X-Cache", "HIT");
      return res.json(cached);
    }
  }

  const city = await prisma.city.findUnique({
    where: { slug },
    include: {
      areas: true,
      _count: {
        select: {
          profiles: true,
          properties: true,
          groups: true,
        },
      },
    },
  });

  if (!city) {
    const fallbackCity = citySeeds.find((item) => item.slug === slug);

    if (!fallbackCity) {
      return res.status(404).json({ message: "City not found." });
    }

    return res.json({
      ...fallbackCity,
      _count: {
        profiles: 0,
        properties: 0,
        groups: 0,
      },
      activeSeekersCount: 0,
      seekers: [],
      properties: [],
    });
  }

  const [seekers, activeSeekersCount, properties] = await Promise.all([
    prisma.user.findMany({
      where: activeSeekerWhere(city.id, currentUserId),
      select: publicTenantSelect,
      take: 6,
      orderBy: {
        createdAt: "desc",
      },
    }),
    prisma.user.count({
      where: activeSeekerWhere(city.id, currentUserId),
    }),
    prisma.property.findMany({
      take: 6,
      where: {
        cityId: city.id,
        status: "ACTIVE",
        owner: {
          isSuspended: false,
        },
      },
      include: {
        city: true,
        images: {
          orderBy: { sortOrder: "asc" },
        },
        owner: {
          select: publicPropertyOwnerSelect,
        },
      },
      orderBy: [{ createdAt: "desc" }],
    }),
  ]);

  const payload = {
    ...city,
    activeSeekersCount,
    seekers,
    properties: properties
      .map((property) => ({
        ...property,
        isFeatured: hasPlanAccess(property.owner?.subscription, "LANDLORD_PRO"),
      }))
      .sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured)),
  };

  if (!currentUserId) {
    await setJsonCache(CACHE_KEYS.cityOverview(slug), payload, 60);
    res.setHeader("X-Cache", "MISS");
  }

  return res.json(payload);
}
