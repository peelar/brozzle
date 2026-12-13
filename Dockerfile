FROM node:24-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY src/api.ts ../src/
COPY web ./
RUN npm run build

FROM node:24-slim AS cad
ARG SOLIDCRAFT=0.63.0
ARG SHA256=c4e82654b3daebd7582a21390eb3b99dabf0190133ff210037d19600fdd8bb19
ADD --checksum=sha256:${SHA256} https://github.com/tangency-labs/solidcraft/releases/download/v${SOLIDCRAFT}/solidcraft-cli-${SOLIDCRAFT}-linux-x86_64.tar.gz /solidcraft.tar.gz
RUN tar -xzf /solidcraft.tar.gz --strip-components=1 -C /usr/local/bin --wildcards '*/solidcraft-cli'

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data
RUN mkdir /data && chown node /data
COPY --from=cad /usr/local/bin/solidcraft-cli /usr/local/bin/
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY --from=web /app/web/dist ./web/dist
USER node
VOLUME /data
CMD ["node", "src/server.ts"]
