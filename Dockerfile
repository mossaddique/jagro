FROM node:24-alpine
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 PORT=4173
EXPOSE 4173
CMD ["node", "packages/web/src/server.ts"]
