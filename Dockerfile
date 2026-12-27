# MEDORA — production container (canonical main only)
FROM node:22-alpine@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c AS build
WORKDIR /app

# Use the repository's canonical package manager and lockfile.
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* .pnpmfile.cjs ./
COPY patches ./patches
RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts

COPY . .
RUN pnpm build

FROM node:22-alpine@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Fit small hosts (e.g. Render Free 512 MB); override via env if larger.
ENV NODE_OPTIONS=--max-old-space-size=384

RUN corepack enable
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/shared ./shared
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/data ./data
RUN mkdir -p /app/.medora-data && chown -R node:node /app
USER node

EXPOSE 3000

# Managed platforms can use this endpoint as a safe process readiness probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# The canonical production build emits dist/index.js from server/_core/index.ts.
# Run the compiled server so the runtime does not depend on tsx or source files.
CMD ["node", "dist/index.js"]
