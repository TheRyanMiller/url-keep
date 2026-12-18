FROM node:26.14.0-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/extension/package.json apps/extension/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/api-client/package.json packages/api-client/
RUN npm ci --no-audit --no-fund
COPY apps/api apps/api
COPY apps/web apps/web
COPY packages packages
RUN npm run build:native

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libstdc++6 libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 700 -o 1000 -g 1000 /data
COPY --from=build --chmod=755 /app/apps/api/dist/url-keep /usr/local/bin/url-keep
ENV DATA_DIR=/data HOST=0.0.0.0
USER 1000:1000
VOLUME /data
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["url-keep","doctor","--live"]
ENTRYPOINT ["url-keep"]
CMD ["serve"]
