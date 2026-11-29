FROM node:24-alpine
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 PORT=4173
ENV JAGRO_TYPE=outfit
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:4173/healthz >/dev/null || exit 1
CMD ["node", "packages/web/src/server.ts"]
