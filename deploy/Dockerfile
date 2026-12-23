# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS dependencies
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# Only used for explicit migration commands, never the web application.
FROM dependencies AS migrate
ENV NODE_ENV=production
USER node
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

FROM dependencies AS production-dependencies
# The Prisma CLI is an optional peer of @prisma/client and can survive pruning.
RUN npm prune --omit=dev --omit=peer --ignore-scripts --no-audit --no-fund \
    && rm -rf node_modules/prisma node_modules/.bin/prisma node_modules/@prisma/config node_modules/@prisma/engines \
    && test -d node_modules/.prisma/client \
    && test ! -e node_modules/.bin/prisma

FROM base AS production
ENV NODE_ENV=production PORT=3000
COPY --from=production-dependencies /app/package.json ./package.json
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY src ./src
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
