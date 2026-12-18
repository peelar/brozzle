FROM node:24-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY src/api.ts src/assembly.ts src/capabilities.ts src/fit-geometry.ts src/presets.ts src/portable.ts src/project.ts src/portal.js src/portal.css ../src/
COPY web ./
# The commit this image is built from, shown in the studio's sidebar. CI passes it; without it nothing is shown.
ARG REVISION=""
RUN VITE_REVISION="$REVISION" npm run build

FROM node:24-slim AS cad
ARG SOLIDCRAFT=0.63.0
ARG SHA256=c4e82654b3daebd7582a21390eb3b99dabf0190133ff210037d19600fdd8bb19
ADD --checksum=sha256:${SHA256} https://github.com/tangency-labs/solidcraft/releases/download/v${SOLIDCRAFT}/solidcraft-cli-${SOLIDCRAFT}-linux-x86_64.tar.gz /solidcraft.tar.gz
RUN tar -xzf /solidcraft.tar.gz --strip-components=1 -C /usr/local/bin --wildcards '*/solidcraft-cli'

FROM node:24-slim AS speech
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev
ADD --checksum=sha256:6c5825c73f98f7413c66450fabb31e9c3213434f9491356aa78e09ea8964da6d https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe-native-0.6.0-linux-x86_64-cpu-vulkan.tar.gz native.tar.gz
ADD --checksum=sha256:0805c6208f32446bb9fea011861062c6557ca035c9d939146dd42b0c0a5b7312 https://raw.githubusercontent.com/handy-computer/transcribe.cpp/v0.6.0/include/transcribe.h transcribe.h
COPY desktop/cohere.c .
RUN mkdir /speech && tar -xzf native.tar.gz -C /speech --strip-components=1 --exclude='*/libggml-vulkan.so' \
    && gcc -O2 -Wall -Werror cohere.c -L/speech -ltranscribe -Wl,-rpath,'$ORIGIN' -o /speech/cohere

FROM node:24-slim AS engines
WORKDIR /app
COPY package.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run engines

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data COHERE_HELPER=/opt/speech/cohere
COPY --from=speech /speech /opt/speech
RUN mkdir /data && chown node /data
COPY --from=cad /usr/local/bin/solidcraft-cli /usr/local/bin/
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts ./scripts
COPY --from=web /app/web/dist ./web/dist
COPY --from=engines /app/engines ./engines
USER node
VOLUME /data
CMD ["node", "src/server.ts"]
