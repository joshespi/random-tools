# Stage 1: build the assets (`npm run build`: words.json from words.php, then
# the Tailwind CSS). tailwind.config.js scans src/**/*.php, so the whole src/
# tree is copied in before the build.
FROM node:24-alpine AS assets
WORKDIR /build
COPY package.json package-lock.json tailwind.config.js ./
RUN npm ci --no-audit --no-fund
COPY scripts/build-words.mjs scripts/
COPY src/ src/
RUN npm run build

# Stage 2: the web image. src/ is baked in (no bind mount in prod), so the
# image is the single source of truth for what is served.
FROM php:8.5-apache
RUN a2enmod proxy proxy_http headers remoteip
COPY apache/storyvoice-proxy.conf apache/cache-headers.conf /etc/apache2/conf-enabled/
COPY src/ /var/www/html/
COPY --from=assets /build/src/assets/app.css /build/src/assets/words.json /var/www/html/assets/

# The app version (short commit hash, set by scripts/deploy.sh). It drives the
# footer, CSS cache-buster and service worker cache. Last, so a new version
# only rebuilds this layer. Empty means header.php falls back to dev-<mtime>.
ARG VERSION=
RUN printf '%s\n' "$VERSION" > /var/www/html/VERSION
