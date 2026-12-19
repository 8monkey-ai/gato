# syntax=docker/dockerfile:1
# The AOT compiler cannot cross-compile, and Bun can hang under QEMU, so each platform builds on a runner of that platform.
FROM oven/bun:1.5.0 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production
COPY tsconfig.json ./
COPY prompts ./prompts
COPY src ./src
RUN bun run build

# The binary contains the Bun runtime, so the image needs no Bun installation.
FROM gcr.io/distroless/cc-debian12
COPY --from=build /app/dist/gato /gato
# The uid of the "bun" user in oven/bun, so existing data mounts stay writable.
USER 1000:1000
EXPOSE 3000
ENTRYPOINT ["/gato"]
