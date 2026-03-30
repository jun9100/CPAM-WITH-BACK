FROM node:20-bookworm-slim

WORKDIR /app

RUN npm install --omit=dev --no-audit --no-fund --no-save pg@8.16.3 ws@8.18.3 yaml@2.8.2

COPY dist ./dist
COPY docker/server.mjs ./server.mjs
COPY docker/responses-websocket-proxy.mjs ./responses-websocket-proxy.mjs
COPY docker/usagePayloadSelection.mjs ./usagePayloadSelection.mjs

EXPOSE 80

ENV PORT=80

CMD ["node", "server.mjs"]
