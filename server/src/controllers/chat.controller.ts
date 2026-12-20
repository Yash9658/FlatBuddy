import { MessageSenderType, UserRole } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { publicUserSummarySelect } from "../lib/public-selects.js";
import { getChatRoom, getIo, getUserRoom } from "../lib/socket.js";

const messageSchema = z.object({
  body: z.string().trim().min(1).max(1000),
});

const chatListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export async function listChats(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const userId = req.auth.userId;
  const { limit } = chatListSchema.parse(req.query);
  const chats = await prisma.chat.findMany({
    where: {
      participants: {
        some: {
          userId,
        },
      },
    },
    include: {
      participants: {
        include: {
          user: {
            select: publicUserSummarySelect,
          },
        },
      },
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
    orderBy: { updatedAt: "desc" },
    take: limit,
  });

  if (chats.length === 0) {
    return res.json([]);
  }

  // Single SQL aggregation eliminates the N+1 unread count query and ignores SYSTEM messages accurately.
  const unreadRows = await prisma.$queryRaw<Array<{ chatId: string; unreadCount: bigint }>>`
    SELECT m."chatId" AS "chatId", COUNT(*)::bigint AS "unreadCount"
    FROM "Message" m
    INNER JOIN "ChatParticipant" cp
      ON cp."chatId" = m."chatId" AND cp."userId" = ${userId}
    WHERE m."chatId" = ANY(${chats.map((chat) => chat.id)})
      AND m."senderType" <> ${MessageSenderType.SYSTEM}::"MessageSenderType"
      AND (m."senderId" IS NULL OR m."senderId" <> ${userId})
      AND (cp."lastReadAt" IS NULL OR m."createdAt" > cp."lastReadAt")
    GROUP BY m."chatId"
  `;

  const unreadByChatId = new Map(unreadRows.map((row) => [row.chatId, Number(row.unreadCount)]));

  return res.json(
    chats.map((chat) => ({
      ...chat,
      unreadCount: unreadByChatId.get(chat.id) ?? 0,
    })),
  );
}

export async function listMessages(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const chatId = Array.isArray(req.params.chatId) ? req.params.chatId[0] : req.params.chatId;

  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: {
      participants: {
        include: {
          user: {
            select: publicUserSummarySelect,
          },
        },
      },
      messages: {
        include: {
          sender: {
            select: publicUserSummarySelect,
          },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!chat) {
    return res.status(404).json({ message: "Chat not found." });
  }

  const isParticipant = chat.participants.some((participant) => participant.userId === req.auth?.userId);

  if (!isParticipant && req.auth.role !== UserRole.ADMIN) {
    return res.status(403).json({ message: "You are not part of this chat." });
  }

  await prisma.chatParticipant.updateMany({
    where: {
      chatId: chat.id,
      userId: req.auth.userId,
    },
    data: {
      lastReadAt: new Date(),
    },
  });

  return res.json(chat);
}

export async function createMessage(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const payload = messageSchema.parse(req.body);
  const chatId = Array.isArray(req.params.chatId) ? req.params.chatId[0] : req.params.chatId;

  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: {
      participants: true,
    },
  });

  if (!chat) {
    return res.status(404).json({ message: "Chat not found." });
  }

  const isParticipant = chat.participants.some((participant) => participant.userId === req.auth?.userId);

  if (!isParticipant && req.auth.role !== UserRole.ADMIN) {
    return res.status(403).json({ message: "You are not part of this chat." });
  }

  const message = await prisma.message.create({
    data: {
      chatId: chat.id,
      senderId: req.auth.userId,
      senderType: req.auth.role === UserRole.LANDLORD ? MessageSenderType.LANDLORD : MessageSenderType.USER,
      body: payload.body,
    },
    include: {
      sender: {
        select: publicUserSummarySelect,
      },
    },
  });

  await Promise.all([
    prisma.chat.update({
      where: { id: chat.id },
      data: { updatedAt: new Date() },
    }),
    prisma.chatParticipant.updateMany({
      where: {
        chatId: chat.id,
        userId: req.auth.userId,
      },
      data: { lastReadAt: new Date() },
    }),
  ]);

  const io = getIo();
  io.to(getChatRoom(chat.id)).emit("chat:message", {
    chatId: chat.id,
    message,
  });

  chat.participants.forEach((participant) => {
    io.to(getUserRoom(participant.userId)).emit("chat:list:update");
  });

  return res.status(201).json(message);
}
