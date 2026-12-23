# Pinned package manager and Vite runtime; Node handles other tool shebangs.
FROM docker.io/oven/bun:1.4.4 AS bun

FROM node:24-slim AS frontend-toolchain
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /build/frontend
COPY frontend/package.json frontend/bun.lock ./
COPY frontend/patches ./patches

FROM frontend-toolchain AS frontend-build
RUN bun install --frozen-lockfile
COPY frontend/ ./
RUN bun run build:ts

# The adapter leaves production packages external to build-ts/.
FROM frontend-toolchain AS typescript-deps
RUN bun install --frozen-lockfile --production --ignore-scripts

# The deploy tool sends its snapshot script to the same Bun runtime over stdin.
FROM bun AS production
WORKDIR /app
COPY --from=typescript-deps /build/frontend/package.json ./package.json
COPY --from=typescript-deps /build/frontend/node_modules ./node_modules
COPY --from=frontend-build /build/frontend/build-ts ./build-ts
ENV LISTR_TS_HOST=0.0.0.0 \
    LISTR_TS_PROTOCOL_HEADER=x-forwarded-proto \
    LISTR_TS_HOST_HEADER=x-forwarded-host
HEALTHCHECK --interval=30s --timeout=5s CMD ["bun", "--no-env-file", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 8080}/healthz`, {redirect: 'error'}).then(r => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))"]
CMD ["sh", "-c", "LISTR_TS_PORT=\"${PORT:-8080}\" exec bun --no-env-file ./build-ts/index.js"]
