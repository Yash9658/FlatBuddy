import { UserRole, VisitRequestStatus } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { publicPropertyOwnerSelect, publicUserSummarySelect } from "../lib/public-selects.js";

const createVisitSchema = z.object({
  propertyId: z.string().min(1),
  requestedDate: z.coerce.date(),
  note: z.string().max(240).optional(),
});

const updateVisitSchema = z.object({
  status: z.enum([VisitRequestStatus.APPROVED, VisitRequestStatus.DECLINED]),
  landlordMessage: z.string().max(240).optional(),
});

const visitListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const visitInclude = {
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
  requester: {
    select: publicUserSummarySelect,
  },
} as const;

export async function listVisits(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const { limit } = visitListSchema.parse(req.query);
  const visits = await prisma.visitRequest.findMany({
    where:
      req.auth.role === UserRole.LANDLORD
        ? {
            property: {
              ownerId: req.auth.userId,
            },
          }
        : {
            requesterId: req.auth.userId,
          },
    include: visitInclude,
    orderBy: [{ status: "asc" }, { requestedDate: "asc" }],
    take: limit,
  });

  return res.json(visits);
}

export async function createVisitRequest(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const auth = req.auth;

  if (auth.role !== UserRole.TENANT && auth.role !== UserRole.ADMIN) {
    return res.status(403).json({ message: "Only tenants can request visits." });
  }

  const payload = createVisitSchema.parse(req.body);

  if (payload.requestedDate <= new Date()) {
    return res.status(400).json({ message: "Visit date must be in the future." });
  }

  const property = await prisma.property.findUnique({
    where: { id: payload.propertyId },
    select: {
      id: true,
      ownerId: true,
      status: true,
      owner: { select: { isSuspended: true } },
    },
  });

  if (!property || property.owner.isSuspended) {
    return res.status(404).json({ message: "Property not found." });
  }

  if (property.status !== "ACTIVE") {
    return res.status(409).json({ message: "Visits can only be requested for active properties." });
  }

  if (property.ownerId === auth.userId) {
    return res.status(400).json({ message: "You cannot request a visit for your own property." });
  }

  const result = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${auth.userId} FOR UPDATE`;

    const existing = await transaction.visitRequest.findFirst({
      where: {
        propertyId: payload.propertyId,
        requesterId: auth.userId,
        status: VisitRequestStatus.PENDING,
      },
      select: { id: true },
    });

    if (existing) {
      return {
        status: 409 as const,
        message: "You already have a pending visit request for this property.",
      };
    }

    const visit = await transaction.visitRequest.create({
      data: {
        propertyId: payload.propertyId,
        requesterId: auth.userId,
        requestedDate: payload.requestedDate,
        note: payload.note,
      },
      include: visitInclude,
    });

    return { status: 201 as const, visit };
  });

  if (result.status !== 201) {
    return res.status(result.status).json({ message: result.message });
  }

  return res.status(201).json(result.visit);
}

export async function updateVisitRequest(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const auth = req.auth;

  if (auth.role !== UserRole.LANDLORD && auth.role !== UserRole.ADMIN) {
    return res.status(403).json({ message: "Only landlords can update visit requests." });
  }

  const payload = updateVisitSchema.parse(req.body);
  const visitId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const result = await prisma.$transaction(async (transaction) => {
    const visit = await transaction.visitRequest.findUnique({
      where: { id: visitId },
      include: {
        property: {
          select: {
            ownerId: true,
          },
        },
      },
    });

    if (!visit) {
      return { status: 404 as const, message: "Visit request not found." };
    }

    if (visit.property.ownerId !== auth.userId && auth.role !== UserRole.ADMIN) {
      return { status: 403 as const, message: "Only the property owner can update this visit request." };
    }

    const claimed = await transaction.visitRequest.updateMany({
      where: {
        id: visitId,
        status: VisitRequestStatus.PENDING,
      },
      data: {
        status: payload.status,
        landlordMessage: payload.landlordMessage,
      },
    });

    if (claimed.count !== 1) {
      return { status: 409 as const, message: "This visit request has already been handled." };
    }

    const updated = await transaction.visitRequest.findUnique({
      where: { id: visitId },
      include: visitInclude,
    });

    return { status: 200 as const, visit: updated };
  });

  if (result.status !== 200) {
    return res.status(result.status).json({ message: result.message });
  }

  return res.json(result.visit);
}

export async function cancelVisitRequest(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const visitId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const visit = await prisma.visitRequest.findUnique({
    where: { id: visitId },
    select: {
      id: true,
      requesterId: true,
      status: true,
    },
  });

  if (!visit) {
    return res.status(404).json({ message: "Visit request not found." });
  }

  if (visit.requesterId !== req.auth.userId && req.auth.role !== UserRole.ADMIN) {
    return res.status(403).json({ message: "Only the requester can cancel this visit request." });
  }

  const deleted = await prisma.visitRequest.deleteMany({
    where: {
      id: visitId,
      status: VisitRequestStatus.PENDING,
    },
  });

  if (deleted.count !== 1) {
    return res.status(409).json({ message: "Only pending visit requests can be canceled." });
  }

  return res.status(204).send();
}
