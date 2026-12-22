FROM node:20-alpine

WORKDIR /app

ENV NODE_ENV=production \
    VEENA_HOST=0.0.0.0 \
    VEENA_PORT=8787 \
    VEENA_DATA_DIR=/data

COPY extension ./extension
COPY web ./web
COPY server ./server

RUN mkdir -p /data && chown -R node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/health > /dev/null || exit 1

CMD ["node", "server/server.mjs"]
