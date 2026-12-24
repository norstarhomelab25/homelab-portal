# syntax=docker/dockerfile:1
FROM node:22-alpine

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000 \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY demo ./demo

RUN addgroup -S portal && adduser -S -G portal portal \
 && mkdir -p /data && chown portal:portal /data \
 && chmod +x /app/src/cli.js && ln -s /app/src/cli.js /usr/local/bin/homelab-portal

# Which commit this image was built from and where, for the admin console's "Check for updates".
# .github/workflows/docker.yml fills them in; a local build leaves them empty.
ARG PORTAL_REVISION=""
ARG PORTAL_REPOSITORY=""
ENV PORTAL_REVISION=$PORTAL_REVISION \
    PORTAL_REPOSITORY=$PORTAL_REPOSITORY

USER portal
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/api/setup/state >/dev/null || exit 1
CMD ["node", "src/server.js"]
