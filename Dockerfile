FROM docker.io/library/node:24-alpine@sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY lib/ ./lib/
COPY scripts/legacy-media.json ./legacy-media.json
COPY server.js queries.lock.json named-queries.json ./
ENV NODE_ENV=production HOST=0.0.0.0 PORT=18083 QUERY_PROFILE=public NODE_OPTIONS=--max-old-space-size=96
USER node
EXPOSE 18083
HEALTHCHECK --interval=60s --timeout=3s --start-period=10s --retries=3 CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "server.js"]
