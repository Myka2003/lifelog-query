FROM docker.io/library/node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY lib/ ./lib/
COPY server.js queries.lock.json ./
ENV NODE_ENV=production HOST=0.0.0.0 PORT=18083 QUERY_PROFILE=public NODE_OPTIONS=--max-old-space-size=96
USER node
EXPOSE 18083
HEALTHCHECK --interval=60s --timeout=3s --start-period=10s --retries=3 CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "server.js"]
