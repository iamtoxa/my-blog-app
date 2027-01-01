FROM oven/bun:1.5.0 AS bun
FROM node:24-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN bun install --frozen-lockfile
COPY tsconfig.json turbo.json ./
COPY packages/shared packages/shared

FROM build AS build-api
COPY apps/api apps/api
RUN bun run build --filter=@blog/api

FROM build AS build-web
COPY apps/web apps/web
RUN bun run build --filter=@blog/web && bun build --target=bun apps/web/server/index.ts --outfile /app/server/index.js

FROM bun AS api
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared packages/shared
RUN bun install --frozen-lockfile --production --filter @blog/api && mkdir /data && chown bun:bun /data
COPY --from=build-api /app/apps/api/dist apps/api/dist
ENV NODE_ENV=production
USER bun
EXPOSE 4000
CMD ["bun", "apps/api/dist/index.js"]

FROM bun AS web
WORKDIR /app
COPY --from=build-web /app/apps/web/dist dist
COPY --from=build-web /app/server/index.js server/index.js
ENV NODE_ENV=production
USER bun
EXPOSE 3000
CMD ["bun", "server/index.js"]
