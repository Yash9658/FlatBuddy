# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY server ./server
ENV DATABASE_URL="postgresql://postgres:postgres@localhost:5432/flatbuddy?schema=public"
ENV DIRECT_URL="postgresql://postgres:postgres@localhost:5432/flatbuddy?schema=public"
RUN npm run prisma:generate --workspace server && npm run build --workspace server

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache openssl
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/node_modules/@prisma/client ./node_modules/@prisma/client
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/prisma ./server/prisma
COPY --from=build /app/server/src/data ./server/src/data
COPY --from=build /app/server/src/utils/pair-key.ts ./server/src/utils/pair-key.ts
COPY package.json ./package.json
COPY server/package.json ./server/package.json
RUN mkdir -p /app/server/uploads && chown -R node:node /app
USER node

EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1

CMD ["sh", "-c", "npx --workspace server prisma migrate deploy && npm run start --workspace server"]
