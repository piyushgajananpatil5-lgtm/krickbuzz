FROM node:22-bookworm-slim AS frontend-build
WORKDIR /workspace/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-bookworm-slim AS backend-dependencies
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PORT=4000
ENV DATABASE_FILE=/var/data/krikbuzz.sqlite
WORKDIR /app/backend
COPY --from=backend-dependencies /workspace/backend/node_modules ./node_modules
COPY backend/ ./
COPY --from=frontend-build /workspace/frontend/dist /app/frontend/dist
RUN mkdir -p /var/data
EXPOSE 4000
CMD ["npm", "start"]
