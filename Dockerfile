# Builds for linux/amd64 and linux/arm64. Only SolidCraft and the dictation helper are native; they come from the stage for the target.
ARG SOLIDCRAFT=0.63.0

FROM --platform=$BUILDPLATFORM oven/bun:1.5-slim AS web
WORKDIR /app
COPY package.json bun.lock ./
COPY web/package.json ./web/package.json
COPY desktop/package.json ./desktop/package.json
COPY infra/package.json ./infra/package.json
COPY site/package.json ./site/package.json
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --filter brozzle-web --ignore-scripts
WORKDIR /app/web
COPY src/api.ts src/assembly.ts src/beside.ts src/bodies.ts src/capabilities.ts src/check-slice.ts src/colors.ts src/design-name.ts src/fit-geometry.ts src/gcode.ts src/history.ts src/impact.ts src/mechanical-checks.ts src/part-sizes.ts src/pieces.ts src/plates.ts src/presets.ts src/portable.ts src/project.ts ../src/
COPY claude-desktop ../claude-desktop/
COPY web ./
# CI supplies the studio version for Settings and the commit for diagnostics.
ARG REVISION=""
ARG STUDIO_VERSION=""
RUN VITE_REVISION="${STUDIO_VERSION:-$REVISION}" bun run build

FROM oven/bun:1.5-slim AS studio
WORKDIR /app
COPY package.json bun.lock ./
COPY web/package.json ./web/package.json
COPY desktop/package.json ./desktop/package.json
COPY infra/package.json ./infra/package.json
COPY site/package.json ./site/package.json
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --production --frozen-lockfile --filter brozzle --ignore-scripts
COPY src ./src
COPY scripts ./scripts
COPY desktop/update.mjs ./desktop/update.mjs
RUN bun run compile -- --outfile /app/bin/brozzle-studio

FROM debian:bookworm-slim AS cad-amd64
ARG SOLIDCRAFT
ARG SHA256=c4e82654b3daebd7582a21390eb3b99dabf0190133ff210037d19600fdd8bb19
ADD --checksum=sha256:${SHA256} https://github.com/tangency-labs/solidcraft/releases/download/v${SOLIDCRAFT}/solidcraft-cli-${SOLIDCRAFT}-linux-x86_64.tar.gz /solidcraft.tar.gz

FROM debian:bookworm-slim AS cad-arm64
ARG SOLIDCRAFT
ADD --checksum=sha256:cf8df8289130d36967988f9d4aeb3160f4e575d9940a6e8c0a29179b7de594d1 https://github.com/tangency-labs/solidcraft/releases/download/v${SOLIDCRAFT}/solidcraft-cli-${SOLIDCRAFT}-linux-aarch64.tar.gz /solidcraft.tar.gz

FROM cad-${TARGETARCH} AS cad
RUN tar -xzf /solidcraft.tar.gz --strip-components=1 -C /usr/local/bin --wildcards '*/solidcraft-cli'

FROM debian:bookworm-slim AS speech-base
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev

FROM speech-base AS speech-amd64
ADD --checksum=sha256:6c5825c73f98f7413c66450fabb31e9c3213434f9491356aa78e09ea8964da6d https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe-native-0.6.0-linux-x86_64-cpu-vulkan.tar.gz native.tar.gz

FROM speech-base AS speech-arm64
ADD --checksum=sha256:22f68478b923c78cb3a9bd2e7a014dc3f978397db81cffc379d47c53299184f4 https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe-native-0.6.0-linux-aarch64-cpu-vulkan.tar.gz native.tar.gz

FROM speech-${TARGETARCH} AS speech
ADD --checksum=sha256:0805c6208f32446bb9fea011861062c6557ca035c9d939146dd42b0c0a5b7312 https://raw.githubusercontent.com/handy-computer/transcribe.cpp/v0.6.0/include/transcribe.h transcribe.h
COPY desktop/cohere.c .
RUN mkdir /speech && tar -xzf native.tar.gz -C /speech --strip-components=1 --exclude='*/libggml-vulkan.so' \
    && gcc -O2 -Wall -Werror cohere.c -L/speech -ltranscribe -Wl,-rpath,'$ORIGIN' -o /speech/cohere

FROM --platform=$BUILDPLATFORM oven/bun:1.5-slim AS engines
WORKDIR /app
# Only what the script needs, so that other changes don't download the engines again.
COPY scripts/engines.ts scripts/install.ts ./scripts/
COPY src/engines.json src/runtime.ts src/web.ts src/zip.ts ./src/
RUN bun scripts/engines.ts

FROM debian:bookworm-slim
WORKDIR /app
ARG REVISION=""
ENV NODE_ENV=production DATA_DIR=/data COHERE_HELPER=/opt/speech/cohere BROZZLE_REVISION=$REVISION
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 node \
    && mkdir /data && chown node:node /data
COPY --from=speech /speech /opt/speech
COPY --from=cad /usr/local/bin/solidcraft-cli /usr/local/bin/
COPY --from=studio /app/bin/brozzle-studio /app/bin/brozzle-studio
# The brozzle command: docker compose exec brozzle brozzle status
RUN printf '#!/bin/sh\nexec /app/bin/brozzle-studio --brozzle-cli "$@"\n' > /usr/local/bin/brozzle && chmod +x /usr/local/bin/brozzle
COPY --from=web /app/web/dist ./web/dist
COPY --from=engines /app/engines ./engines
USER node
# Claude Code is downloaded at the owner's request. Its executable and sign-in stay outside studio data and exports.
ENV PATH="/home/node/.local/bin:${PATH}"
VOLUME ["/data", "/home/node"]
CMD ["/app/bin/brozzle-studio"]
