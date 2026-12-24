# Both can be set in .env when downloads are slow: see .env.example.
ARG POPBELL_IMAGE_PREFIX=
FROM ${POPBELL_IMAGE_PREFIX}node:22-slim AS build
ARG POPBELL_NPM_REGISTRY=https://registry.npmjs.org/
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --registry="$POPBELL_NPM_REGISTRY"
# esbuild checks its platform binary in its install script, and fetches it if it is missing.
RUN npm rebuild esbuild --registry="$POPBELL_NPM_REGISTRY"
COPY tsconfig.json LICENSE ./
COPY scripts ./scripts
COPY src ./src
COPY demo ./demo
COPY website ./website
COPY integrations ./integrations
COPY docs/AGENT.md docs/AGENT.zh.md ./docs/
RUN npm run build

# dist/ is self-contained: no node_modules in the final image.
FROM ${POPBELL_IMAGE_PREFIX}node:22-slim AS server
ENV NODE_ENV=production POPBELL_DATA_DIR=/data POPBELL_HOST=0.0.0.0 POPBELL_PORT=8787
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
# Caddy waits for the first one.
HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.POPBELL_PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server.js"]

# With Chromium, for pages that show their content only with JavaScript: several hundred MB more.
# docker compose -f docker-compose.yml -f docker-compose.browser.yml up -d --build
FROM server AS browser
USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium \
  && rm -rf /var/lib/apt/lists/*
ENV POPBELL_CHROME=/usr/bin/chromium
USER node

# The last stage is the default, and that is the small one.
FROM server
