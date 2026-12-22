# syntax=docker/dockerfile:1
# The indexer, and in packages/db the migrations and tools for the database.
FROM node:24-alpine
RUN corepack enable pnpm

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json ./packages/config/
COPY packages/db/package.json ./packages/db/
COPY packages/indexer/package.json ./packages/indexer/
COPY packages/mailer/package.json ./packages/mailer/
RUN pnpm install --frozen-lockfile

COPY packages/config ./packages/config
COPY packages/db ./packages/db
COPY packages/indexer ./packages/indexer
COPY packages/mailer ./packages/mailer

ENV NODE_ENV=production
USER node
WORKDIR /app/packages/indexer
# Node itself, not pnpm: it must get the stop signal to finish a charge.
CMD ["node", "--import", "tsx", "src/index.ts"]
