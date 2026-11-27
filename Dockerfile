# Multi-stage Dockerfile for Mary Royal School System (MRS)
# Production & Staging SSR Node.js Container

FROM node:20-alpine AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:20-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Non-root user for container security
USER node

# Copy dependencies and application source
COPY --chown=node:node --from=dependencies /app/node_modules ./node_modules
COPY --chown=node:node package*.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node supabase ./supabase
COPY --chown=node:node certs ./certs

EXPOSE 3000

CMD ["node", "src/server.js"]
