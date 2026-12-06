FROM node:20.20.0-slim
WORKDIR /app
COPY runner-gateway/package.json runner-gateway/package-lock.json ./
RUN npm ci --omit=dev
COPY runner-gateway/server.mjs runner-gateway/index.mjs ./
ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "index.mjs"]
