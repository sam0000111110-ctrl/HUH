FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY sql ./sql
COPY migrations ./migrations
COPY scripts ./scripts
RUN chown -R node:node /app
USER node
EXPOSE 8080
# /ready, not /live. /live answers 200 before the ledger or the call store is touched, so a
# container with a dead database reported healthy here and every money route answered 500.
# /ready asks both stores and answers 503 until they answer.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-8080}/ready || exit 1
CMD ["node", "src/server.js"]
