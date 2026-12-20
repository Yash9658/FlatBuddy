import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";

const createReportSchema = z
  .object({
    reportedUserId: z.string().min(1).optional(),
    propertyId: z.string().min(1).optional(),
    reason: z.string().trim().min(3).max(120),
    details: z.string().trim().max(1000).optional(),
  })
  .refine((data) => Boolean(data.reportedUserId || data.propertyId), {
    message: "Select a user or listing to report.",
  });

export async function createReport(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const payload = createReportSchema.parse(req.body);

  if (payload.reportedUserId && payload.reportedUserId === req.auth.userId) {
    return res.status(400).json({ message: "You cannot report your own account." });
  }

  if (payload.reportedUserId) {
    const reportedUser = await prisma.user.findUnique({
      where: { id: payload.reportedUserId },
      select: { id: true },
    });

    if (!reportedUser) {
      return res.status(404).json({ message: "Reported user not found." });
    }
  }

  if (payload.propertyId) {
    const property = await prisma.property.findUnique({
      where: { id: payload.propertyId },
      select: { id: true, ownerId: true },
    });

    if (!property) {
      return res.status(404).json({ message: "Reported property not found." });
    }

    if (property.ownerId === req.auth.userId) {
      return res.status(400).json({ message: "You cannot report your own listing." });
    }
  }

  const existingOpenReport = await prisma.report.findFirst({
    where: {
      reporterId: req.auth.userId,
      reportedUserId: payload.reportedUserId ?? null,
      propertyId: payload.propertyId ?? null,
      resolved: false,
    },
    select: { id: true },
  });

  if (existingOpenReport) {
    return res.status(409).json({
      message: "You already have an open report for this target.",
    });
  }

  const report = await prisma.report.create({
    data: {
      reporterId: req.auth.userId,
      reportedUserId: payload.reportedUserId ?? null,
      propertyId: payload.propertyId ?? null,
      reason: payload.reason,
      details: payload.details ?? null,
    },
    select: {
      id: true,
      reportedUserId: true,
      propertyId: true,
      reason: true,
      details: true,
      resolved: true,
      createdAt: true,
    },
  });

  return res.status(201).json(report);
}

export async function listMyReports(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const reports = await prisma.report.findMany({
    where: { reporterId: req.auth.userId },
    select: {
      id: true,
      reportedUserId: true,
      propertyId: true,
      reason: true,
      details: true,
      resolved: true,
      createdAt: true,
      property: {
        select: {
          id: true,
          title: true,
          areaName: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return res.json(reports);
}
