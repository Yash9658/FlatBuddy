import { ConnectionStatus, UserRole } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { publicUserSummarySelect } from "../lib/public-selects.js";
import { getIo, getUserRoom } from "../lib/socket.js";
import { FREE_TENANT_PENDING_REQUEST_LIMIT, hasPlanAccess } from "../lib/subscriptions.js";
import { buildConnectionPairKey } from "../utils/pair-key.js";

const createConnectionSchema = z.object({
  receiverId: z.string().min(1),
  cityId: z.string().optional(),
  message: z.string().max(240).optional(),
});

const updateConnectionSchema = z.object({
  status: z.enum(["ACCEPTED", "DECLINED"]),
});

const connectionListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const connectionInclude = {
  city: true,
  sender: {
    select: publicUserSummarySelect,
  },
  receiver: {
    select: publicUserSummarySelect,
  },
} as const;

export async function listConnections(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const { limit } = connectionListSchema.parse(req.query);
  const connections = await prisma.connectionRequest.findMany({
    where: {
      OR: [{ senderId: req.auth.userId }, { receiverId: req.auth.userId }],
    },
    include: connectionInclude,
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  return res.json(connections);
}

export async function createConnection(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const auth = req.auth;

  if (auth.role !== UserRole.TENANT && auth.role !== UserRole.ADMIN) {
    return res.status(403).json({ message: "Only tenant accounts can send partner requests." });
  }

  const payload = createConnectionSchema.parse(req.body);

  if (payload.receiverId === auth.userId) {
    return res.status(400).json({ message: "You cannot connect with yourself." });
  }

  const receiver = await prisma.user.findUnique({
    where: { id: payload.receiverId },
    select: { id: true, role: true, isSuspended: true, isEmailVerified: true },
  });

  if (
    !receiver ||
    receiver.role !== UserRole.TENANT ||
    receiver.isSuspended ||
    !receiver.isEmailVerified
  ) {
    return res.status(404).json({ message: "Tenant partner not found." });
  }

  if (payload.cityId) {
    const city = await prisma.city.findUnique({
      where: { id: payload.cityId },
      select: { id: true },
    });

    if (!city) {
      return res.status(400).json({ message: "Selected city is not valid." });
    }
  }

  const pairKey = buildConnectionPairKey(auth.userId, payload.receiverId);

  const result = await prisma.$transaction(async (transaction) => {
    // Lock the sender row so concurrent requests cannot exceed the free pending-request quota.
    if (auth.role === UserRole.TENANT) {
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${auth.userId} FOR UPDATE`;

      const [subscription, pendingConnections] = await Promise.all([
        transaction.subscription.findUnique({
          where: { userId: auth.userId },
          select: { plan: true, status: true, currentPeriodEnd: true },
        }),
        transaction.connectionRequest.count({
          where: {
            senderId: auth.userId,
            status: ConnectionStatus.PENDING,
          },
        }),
      ]);

      if (
        !hasPlanAccess(subscription, "TENANT_PRO") &&
        pendingConnections >= FREE_TENANT_PENDING_REQUEST_LIMIT
      ) {
        return {
          status: 403 as const,
          message: `Free tenant accounts can keep up to ${FREE_TENANT_PENDING_REQUEST_LIMIT} pending partner requests. Upgrade to Tenant Pro for unlimited requests.`,
        };
      }
    }

    const existing = await transaction.connectionRequest.findUnique({
      where: { pairKey },
      select: { id: true },
    });

    if (existing) {
      return {
        status: 409 as const,
        message: "A connection thread already exists between these users.",
      };
    }

    const connection = await transaction.connectionRequest.create({
      data: {
        senderId: auth.userId,
        receiverId: payload.receiverId,
        pairKey,
        cityId: payload.cityId,
        message: payload.message,
        status: ConnectionStatus.PENDING,
      },
      include: connectionInclude,
    });

    return { status: 201 as const, connection };
  });

  if (result.status !== 201) {
    return res.status(result.status).json({ message: result.message });
  }

  const io = getIo();
  io.to(getUserRoom(result.connection.sender.id)).emit("connection:update", result.connection);
  io.to(getUserRoom(result.connection.receiver.id)).emit("connection:update", result.connection);

  return res.status(201).json(result.connection);
}

export async function updateConnection(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const auth = req.auth;
  const payload = updateConnectionSchema.parse(req.body);
  const connectionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const result = await prisma.$transaction(async (transaction) => {
    const connection = await transaction.connectionRequest.findUnique({
      where: { id: connectionId },
    });

    if (!connection) {
      return { status: 404 as const, message: "Connection request not found." };
    }

    if (connection.receiverId !== auth.userId && auth.role !== UserRole.ADMIN) {
      return { status: 403 as const, message: "Only the receiver can update this request." };
    }

    // Conditional update prevents two concurrent accepts from creating duplicate 1:1 chats.
    const claimed = await transaction.connectionRequest.updateMany({
      where: {
        id: connection.id,
        status: ConnectionStatus.PENDING,
      },
      data: {
        status: payload.status,
      },
    });

    if (claimed.count !== 1) {
      return { status: 409 as const, message: "This connection request has already been handled." };
    }

    const updated = await transaction.connectionRequest.findUnique({
      where: { id: connection.id },
      include: connectionInclude,
    });

    if (!updated) {
      return { status: 404 as const, message: "Connection request not found." };
    }

    let chatId: string | null = null;

    if (payload.status === "ACCEPTED") {
      const existingChat = await transaction.chat.findFirst({
        where: {
          isGroup: false,
          AND: [
            { participants: { some: { userId: connection.senderId } } },
            { participants: { some: { userId: connection.receiverId } } },
          ],
        },
        select: { id: true },
      });

      if (existingChat) {
        chatId = existingChat.id;
      } else {
        const chat = await transaction.chat.create({
          data: {
            title: null,
            isGroup: false,
            cityId: connection.cityId,
            participants: {
              create: [{ userId: connection.senderId }, { userId: connection.receiverId }],
            },
            messages: {
              create: {
                senderType: "SYSTEM",
                body: "Connection accepted. You can now coordinate your rental search here.",
              },
            },
          },
        });
        chatId = chat.id;
      }
    }

    return {
      status: 200 as const,
      updated,
      chatId,
    };
  });

  if (result.status !== 200) {
    return res.status(result.status).json({ message: result.message });
  }

  const io = getIo();
  const enrichedUpdate = {
    ...result.updated,
    chatId: result.chatId,
  };
  io.to(getUserRoom(result.updated.sender.id)).emit("connection:update", enrichedUpdate);
  io.to(getUserRoom(result.updated.receiver.id)).emit("connection:update", enrichedUpdate);
  io.to(getUserRoom(result.updated.sender.id)).emit("chat:list:update");
  io.to(getUserRoom(result.updated.receiver.id)).emit("chat:list:update");

  return res.json(enrichedUpdate);
}
