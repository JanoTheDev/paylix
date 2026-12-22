# syntax=docker/dockerfile:1
FROM node:24-alpine AS base
RUN corepack enable pnpm

FROM base AS builder
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/
COPY packages/config/package.json ./packages/config/
COPY packages/db/package.json ./packages/db/
COPY packages/mailer/package.json ./packages/mailer/
RUN pnpm install --frozen-lockfile
# Named folders instead of `COPY . .`: nothing else can reach a layer.
COPY apps/web ./apps/web
COPY packages/config ./packages/config
COPY packages/db ./packages/db
COPY packages/mailer ./packages/mailer

# Next compiles these into the app, so they are fixed when the image is built.
# As arguments they are part of Docker's cache key: a new value builds anew.
# All of them are public. Never pass a secret here, it would stay in the image.
ARG NEXT_PUBLIC_NETWORK
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
ARG NEXT_PUBLIC_MOCK_USDC_ADDRESS
ENV NEXT_TELEMETRY_DISABLED=1
# The build loads modules that refuse to start without a database address and a
# secret. It uses neither; the real ones come in when the container starts.
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:1/build \
    BETTER_AUTH_SECRET=only-for-the-build-only-for-the-build \
    BETTER_AUTH_URL="$NEXT_PUBLIC_APP_URL" \
    pnpm --filter @paylix/web exec next build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
# Uploaded logos. A new volume takes over the owner of this folder.
RUN mkdir -p apps/web/public/uploads && chown node:node apps/web/public/uploads
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
