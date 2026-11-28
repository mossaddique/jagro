# Not yet tested on a clean machine. See docs/HANDOFF.md.
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 PORT=4173
ENV JAGRO_TYPE=outfit
EXPOSE 4173
CMD ["node", "packages/web/src/server.ts"]
