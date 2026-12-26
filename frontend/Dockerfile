FROM node:22-bookworm-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.js ./
COPY src ./src
COPY assets ./assets
RUN npm run build

FROM nginx:1.29-alpine AS runtime

# Base URL of the backend, without a trailing slash. Requests to /api/* are forwarded to it.
ENV API_UPSTREAM=http://host.docker.internal:3001
# Fills NGINX_LOCAL_RESOLVERS with the container's DNS server.
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
# Substitute only these so nginx's own $variables are left alone.
ENV NGINX_ENVSUBST_FILTER=^(API_UPSTREAM|NGINX_LOCAL_RESOLVERS)$

COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
