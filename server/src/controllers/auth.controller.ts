import { AuthProvider, OccupationType, UserRole } from "@prisma/client";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import passport from "passport";
import { z } from "zod";
import { env } from "../config/env.js";
import { getRefreshCookieOptions, refreshCookieName } from "../lib/cookies.js";
import { buildVerificationUrl, createEmailVerificationToken } from "../lib/email-verification.js";
import { sendVerificationEmail } from "../lib/email.js";
import { createGoogleOAuthState, parseGoogleOAuthState } from "../lib/google-state.js";
import { hashToken, signAccessToken, signRefreshToken, verifyRefreshToken } from "../lib/jwt.js";
import { isGoogleOAuthConfigured } from "../lib/google-oauth.js";
import { computeProfileCompletion } from "../lib/profile-completion.js";
import { prisma } from "../lib/prisma.js";
import { withPrismaReconnectRetry } from "../lib/prisma-retry.js";

const registerSchema = z.object({
  fullName: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum([UserRole.TENANT, UserRole.LANDLORD]).default(UserRole.TENANT),
  occupation: z.nativeEnum(OccupationType).optional(),
  targetCityId: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

const verifyEmailSchema = z.object({
  token: z.string().min(20),
});

const resendVerificationSchema = z.object({
  email: z.string().email(),
});

function getRefreshExpiryDate() {
  return new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
}

async function persistRefreshToken(userId: string, token: string) {
  return prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt: getRefreshExpiryDate(),
    },
  });
}

const authUserSelect = {
  id: true,
  email: true,
  role: true,
  authProvider: true,
  isEmailVerified: true,
  isProfileComplete: true,
  isSuspended: true,
  suspendedAt: true,
  suspensionReason: true,
  landlordVerificationStatus: true,
  landlordVerificationRequestedAt: true,
  landlordVerifiedAt: true,
  landlordVerificationNotes: true,
  landlordVerificationDocumentUrl: true,
  profile: {
    include: {
      targetCity: true,
    },
  },
  preference: true,
  subscription: true,
} as const;

function buildAuthResponse(user: { id: string; role: UserRole; email: string }) {
  const accessToken = signAccessToken({
    sub: user.id,
    role: user.role,
  });
  const refreshToken = signRefreshToken({
    sub: user.id,
    role: user.role,
  });

  return { accessToken, refreshToken };
}

function buildSuspendedMessage(reason?: string | null) {
  return reason
    ? `This account is suspended. Reason: ${reason}`
    : "This account is suspended. Please contact support or an admin.";
}

async function syncProfileCompletionIfNeeded(userId: string) {
  return withPrismaReconnectRetry(async () => {
    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
      select: authUserSelect,
    });

    if (!currentUser) {
      return null;
    }

    const computedCompletion = computeProfileCompletion(
      currentUser.role,
      currentUser.profile,
      currentUser.preference,
    );

    if (currentUser.isProfileComplete !== computedCompletion) {
      return prisma.user.update({
        where: { id: userId },
        data: { isProfileComplete: computedCompletion },
        select: authUserSelect,
      });
    }

    return currentUser;
  });
}

async function queueVerificationForUser(user: { id: string; email: string }) {
  const verificationToken = await createEmailVerificationToken(user.id);
  const verificationUrl = buildVerificationUrl(verificationToken);

  void sendVerificationEmail({
      email: user.email,
      verificationUrl,
    }).catch((error) => {
      console.error("Unable to send verification email.", error);
      console.log(`Email verification link for ${user.email}: ${verificationUrl}`);
    });
}

export async function register(req: Request, res: Response) {
  const payload = registerSchema.parse(req.body);
  const existingUser = await prisma.user.findUnique({
    where: { email: payload.email.toLowerCase() },
  });

  if (existingUser) {
    if (existingUser.authProvider === AuthProvider.LOCAL && !existingUser.isEmailVerified) {
      await queueVerificationForUser(existingUser);

      return res.status(200).json({
        message: "This account is already created but not verified. We sent a new verification email.",
        email: existingUser.email,
      });
    }

    return res.status(409).json({ message: "An account already exists for this email." });
  }

  const passwordHash = await bcrypt.hash(payload.password, 12);

  const user = await prisma.user.create({
    data: {
      email: payload.email.toLowerCase(),
      passwordHash,
      role: payload.role,
      authProvider: AuthProvider.LOCAL,
      profile: {
        create: {
          fullName: payload.fullName,
          occupation: payload.occupation ?? OccupationType.WORKING_PROFESSIONAL,
          targetCityId: payload.targetCityId,
        },
      },
      preference: {
        create: {
          interests: [],
          languagePreferences: [],
        },
      },
    },
    select: {
      id: true,
      role: true,
      email: true,
    },
  });

  await queueVerificationForUser(user);

  return res.status(201).json({
    message: "Account created. Check your email to verify your account before logging in.",
    email: user.email,
  });
}

export async function login(req: Request, res: Response) {
  const payload = loginSchema.parse(req.body);
  const user = await prisma.user.findUnique({
    where: { email: payload.email.toLowerCase() },
  });

  const isValid = user?.passwordHash
    ? await bcrypt.compare(payload.password, user.passwordHash)
    : false;

  if (!user || !isValid) {
    return res.status(401).json({ message: "Invalid email or password." });
  }

  if (user.isSuspended) {
    return res.status(403).json({ message: buildSuspendedMessage(user.suspensionReason) });
  }

  if (user.authProvider === AuthProvider.LOCAL && !user.isEmailVerified) {
    return res.status(403).json({ message: "Verify your email before logging in." });
  }

  const { accessToken, refreshToken } = buildAuthResponse(user);
  await withPrismaReconnectRetry(() => persistRefreshToken(user.id, refreshToken));
  res.cookie(refreshCookieName, refreshToken, getRefreshCookieOptions());

  return res.json({
    message: "Logged in successfully.",
    accessToken,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
    },
  });
}

export async function verifyEmail(req: Request, res: Response) {
  const payload = verifyEmailSchema.parse(req.body);
  const tokenHash = hashToken(payload.token);

  const storedToken = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      usedAt: true,
      expiresAt: true,
    },
  });

  if (!storedToken || storedToken.usedAt || storedToken.expiresAt < new Date()) {
    return res.status(400).json({ message: "Verification link is invalid or expired." });
  }

  const verified = await prisma.$transaction(async (transaction) => {
    const claimed = await transaction.emailVerificationToken.updateMany({
      where: {
        id: storedToken.id,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { usedAt: new Date() },
    });

    if (claimed.count !== 1) {
      return false;
    }

    await transaction.user.update({
      where: { id: storedToken.userId },
      data: { isEmailVerified: true },
    });

    return true;
  });

  if (!verified) {
    return res.status(400).json({ message: "Verification link is invalid or expired." });
  }

  return res.json({ message: "Email verified successfully. You can now log in." });
}

export async function resendVerificationEmail(req: Request, res: Response) {
  const payload = resendVerificationSchema.parse(req.body);
  const user = await prisma.user.findUnique({
    where: { email: payload.email.toLowerCase() },
    select: {
      id: true,
      email: true,
      authProvider: true,
      isEmailVerified: true,
    },
  });

  if (!user || user.authProvider !== AuthProvider.LOCAL || user.isEmailVerified) {
    return res.json({ message: "If verification is needed, a new email has been sent." });
  }

  await queueVerificationForUser(user);

  return res.json({ message: "If verification is needed, a new email has been sent." });
}

export async function refreshSession(req: Request, res: Response) {
  const token = req.cookies[refreshCookieName];

  if (!token) {
    return res.status(401).json({ message: "Refresh token missing." });
  }

  try {
    const payload = verifyRefreshToken(token);
    const tokenHash = hashToken(token);
    const stored = await prisma.refreshToken.findFirst({
      where: {
        userId: payload.sub,
        tokenHash,
      },
      include: {
        user: true,
      },
    });

    if (!stored) {
      return res.status(401).json({ message: "Refresh token is no longer valid." });
    }

    // Reuse detection: a previously rotated/revoked token was replayed, so revoke all active sessions.
    if (stored.revokedAt) {
      await prisma.refreshToken.updateMany({
        where: {
          userId: payload.sub,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
      res.clearCookie(refreshCookieName, getRefreshCookieOptions());
      return res.status(401).json({ message: "Refresh token reuse detected. Please log in again." });
    }

    if (stored.expiresAt < new Date()) {
      await prisma.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      res.clearCookie(refreshCookieName, getRefreshCookieOptions());
      return res.status(401).json({ message: "Refresh token is no longer valid." });
    }

    if (stored.user.isSuspended) {
      await prisma.refreshToken.updateMany({
        where: { userId: stored.user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      res.clearCookie(refreshCookieName, getRefreshCookieOptions());
      return res.status(403).json({ message: buildSuspendedMessage(stored.user.suspensionReason) });
    }

    const { accessToken, refreshToken } = buildAuthResponse(stored.user);

    const rotated = await prisma.$transaction(async (transaction) => {
      const revoked = await transaction.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      if (revoked.count !== 1) {
        return false;
      }

      await transaction.refreshToken.create({
        data: {
          userId: stored.user.id,
          tokenHash: hashToken(refreshToken),
          expiresAt: getRefreshExpiryDate(),
        },
      });

      return true;
    });

    if (!rotated) {
      await prisma.refreshToken.updateMany({
        where: { userId: stored.user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      res.clearCookie(refreshCookieName, getRefreshCookieOptions());
      return res.status(401).json({ message: "Refresh token is no longer valid." });
    }

    const currentUser = await syncProfileCompletionIfNeeded(stored.user.id);

    if (!currentUser) {
      res.clearCookie(refreshCookieName, getRefreshCookieOptions());
      return res.status(401).json({ message: "User account was not found." });
    }

    res.cookie(refreshCookieName, refreshToken, getRefreshCookieOptions());

    return res.json({
      accessToken,
      user: currentUser,
    });
  } catch {
    return res.status(401).json({ message: "Invalid refresh token." });
  }
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies[refreshCookieName];

  if (token) {
    await prisma.refreshToken.updateMany({
      where: {
        tokenHash: hashToken(token),
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });
  }

  res.clearCookie(refreshCookieName, getRefreshCookieOptions());
  return res.status(204).send();
}

export async function getMe(req: Request, res: Response) {
  if (!req.auth) {
    return res.status(401).json({ message: "Authentication required." });
  }

  const user = await syncProfileCompletionIfNeeded(req.auth.userId);

  if (!user) {
    return res.status(404).json({ message: "User account was not found." });
  }

  if (user.isSuspended) {
    return res.status(403).json({ message: buildSuspendedMessage(user.suspensionReason) });
  }

  return res.json(user);
}

const googleOAuthConfigured = isGoogleOAuthConfigured();

const googleUnavailable: RequestHandler = (_req, res) => {
  res.status(503).json({
    message: "Google OAuth is not configured yet.",
  });
};

export const googleAuth: RequestHandler = googleOAuthConfigured
  ? (req, res, next) => {
      const requestedRole = req.query.role;
      const role = requestedRole === UserRole.LANDLORD ? UserRole.LANDLORD : UserRole.TENANT;
      const state = createGoogleOAuthState(role);

      passport.authenticate("google", {
        scope: ["profile", "email"],
        session: false,
        state,
      })(req, res, next);
    }
  : googleUnavailable;

export const googleCallback: RequestHandler[] = googleOAuthConfigured
  ? [
      (req, res, next) => {
        if (!parseGoogleOAuthState(req.query.state)) {
          return res.redirect(`${env.CLIENT_URL}/login?error=google_state_invalid`);
        }

        return next();
      },
      (req: Request, res: Response, next: NextFunction) => {
        passport.authenticate(
          "google",
          { session: false },
          (error: Error | null, user: Express.User | false, info: unknown) => {
            if (error) {
              console.error("Google OAuth authentication failed.", error);
              return res.redirect(`${env.CLIENT_URL}/login?error=google_auth_failed`);
            }

            if (!user) {
              console.warn("Google OAuth did not return a user.", info);
              return res.redirect(`${env.CLIENT_URL}/login?error=google_auth_failed`);
            }

            req.user = user;
            return next();
          },
        )(req, res, next);
      },
      async (req: Request, res: Response) => {
        try {
          const passportUser = req.user as { id: string; role: UserRole; email: string };
          const { accessToken, refreshToken } = buildAuthResponse(passportUser);
          await withPrismaReconnectRetry(() => persistRefreshToken(passportUser.id, refreshToken));
          res.cookie(refreshCookieName, refreshToken, getRefreshCookieOptions());
          const callbackUrl = new URL("/auth/callback", env.CLIENT_URL);
          callbackUrl.hash = new URLSearchParams({ access_token: accessToken }).toString();
          return res.redirect(callbackUrl.toString());
        } catch (error) {
          console.error("Google OAuth session creation failed.", error);
          return res.redirect(`${env.CLIENT_URL}/login?error=google_auth_failed`);
        }
      },
    ]
  : [googleUnavailable];

export async function getAuthConfig(_req: Request, res: Response) {
  return res.json({
    googleOAuthEnabled: googleOAuthConfigured,
  });
}
