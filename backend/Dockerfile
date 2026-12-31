FROM node:24-alpine

WORKDIR /app

# Rate limiting only activates when NODE_ENV is exactly "production" (server.js).
ENV NODE_ENV=production

COPY package*.json ./

# Reproducible install straight from package-lock.json (lock verified in sync).
RUN npm ci --omit=dev

COPY . .

EXPOSE 4000

CMD ["node", "server.js"]
