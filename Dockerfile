# The delivery worker, for Railway. Vercel builds the site from the same repository and ignores this.
FROM node:24-bookworm-slim
WORKDIR /srv/backstop
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY lib ./lib
COPY worker ./worker
# Railway runs scripts/migrate.mjs before each deploy, so tables are always ahead of the code.
COPY scripts/migrate.mjs ./scripts/
COPY migrations ./migrations
USER node
CMD ["node", "--import", "tsx", "worker/index.ts"]
