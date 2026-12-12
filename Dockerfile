FROM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY angular.json ./
COPY backend backend
COPY frontend frontend
COPY public public

FROM dependencies AS verify

FROM dependencies AS build
RUN NG_BUILD_MAX_WORKERS=2 npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist/freight-desk/browser site
COPY --from=build /app/backend/dist backend/dist
COPY --from=build /app/backend/schema.sql backend/schema.sql
USER node
EXPOSE 8080
CMD ["node","backend/dist/main.js"]
