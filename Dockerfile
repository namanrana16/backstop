# Railway runs only the delivery worker. Vercel builds the Next.js app separately.
FROM node:24-bookworm-slim
WORKDIR /srv/backstop
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY lib ./lib
COPY worker ./worker
USER node
CMD ["node", "--import", "tsx", "worker/index.ts"]
