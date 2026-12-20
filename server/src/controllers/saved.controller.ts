import { ListingStatus, UserRole } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { publicPropertyOwnerSelect, publicTenantSelect } from "../lib/public-selects.js";

const savedUserSchema = z.object({
  targetUserId: z.string().min(1),
});

const savedPropertySchema = z.object({
  propertyId: z.string().min(1),
});

const savedPropertyInclude = {
  property: {
    include: {
      city: true,
      images: {
        orderBy: { sortOrder: "asc" as const },
      },
      owner: {
        select: publicPropertyOwnerSelect,
      },
    },
  },
} as const;

export async function listSavedUsers(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const savedUsers = await prisma.savedUser.findMany({
    where: {
      ownerUserId: req.auth.userId,
      target: {
        isSuspended: false,
      },
    },
    include: {
      target: {
        select: publicTenantSelect,
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return res.json(savedUsers);
}

export async function saveUser(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const payload = savedUserSchema.parse(req.body);

  if (payload.targetUserId === req.auth.userId) {
    return res.status(400).json({ message: "You cannot save yourself." });
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: payload.targetUserId },
    select: { id: true, role: true, isSuspended: true, isEmailVerified: true },
  });

  if (!targetUser || targetUser.role !== UserRole.TENANT || targetUser.isSuspended || !targetUser.isEmailVerified) {
    return res.status(404).json({ message: "User not found." });
  }

  const savedUser = await prisma.savedUser.upsert({
    where: {
      ownerUserId_targetUserId: {
        ownerUserId: req.auth.userId,
        targetUserId: payload.targetUserId,
      },
    },
    update: {},
    create: {
      ownerUserId: req.auth.userId,
      targetUserId: payload.targetUserId,
    },
    include: {
      target: {
        select: publicTenantSelect,
      },
    },
  });

  return res.status(201).json(savedUser);
}

export async function removeSavedUser(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const targetUserId = Array.isArray(req.params.targetUserId) ? req.params.targetUserId[0] : req.params.targetUserId;

  await prisma.savedUser.deleteMany({
    where: {
      ownerUserId: req.auth.userId,
      targetUserId,
    },
  });

  return res.status(204).send();
}

export async function listSavedProperties(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const savedProperties = await prisma.savedProperty.findMany({
    where: {
      userId: req.auth.userId,
      property: {
        status: ListingStatus.ACTIVE,
        owner: {
          isSuspended: false,
        },
      },
    },
    include: savedPropertyInclude,
    orderBy: { createdAt: "desc" },
  });

  return res.json(savedProperties);
}

export async function saveProperty(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const payload = savedPropertySchema.parse(req.body);

  const property = await prisma.property.findUnique({
    where: { id: payload.propertyId },
    select: {
      id: true,
      status: true,
      owner: {
        select: { isSuspended: true },
      },
    },
  });

  if (!property || property.status !== ListingStatus.ACTIVE || property.owner.isSuspended) {
    return res.status(404).json({ message: "Active property not found." });
  }

  const savedProperty = await prisma.savedProperty.upsert({
    where: {
      userId_propertyId: {
        userId: req.auth.userId,
        propertyId: payload.propertyId,
      },
    },
    update: {},
    create: {
      userId: req.auth.userId,
      propertyId: payload.propertyId,
    },
    include: savedPropertyInclude,
  });

  return res.status(201).json(savedProperty);
}

export async function removeSavedProperty(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const propertyId = Array.isArray(req.params.propertyId) ? req.params.propertyId[0] : req.params.propertyId;

  await prisma.savedProperty.deleteMany({
    where: {
      userId: req.auth.userId,
      propertyId,
    },
  });

  return res.status(204).send();
}
