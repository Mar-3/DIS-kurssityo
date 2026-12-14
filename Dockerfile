FROM node:22-bookworm-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY server ./server
RUN npm run build:server

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/server/index.js ./server/index.js
COPY --from=build /app/server/dist ./server/dist

EXPOSE 3001
CMD ["node", "server/index.js"]
