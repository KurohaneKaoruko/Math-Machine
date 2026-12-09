FROM node:24-bookworm-slim AS build

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3.11 python3.11-venv \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json npm-shrinkwrap.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY tests ./tests
COPY scripts ./scripts
COPY schemas ./schemas
COPY workers ./workers
COPY configs ./configs
COPY examples ./examples
COPY docs ./docs
RUN npm run build \
  && python3.11 -m venv /opt/math-venv \
  && /opt/math-venv/bin/pip install --no-cache-dir --require-hashes -r workers/math/requirements.lock \
  && npm prune --omit=dev

FROM node:24-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3.11 \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data /app \
  && chown -R node:node /data /app
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json /app/npm-shrinkwrap.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/workers ./workers
COPY --from=build --chown=node:node /app/schemas ./schemas
COPY --from=build --chown=node:node /app/configs ./configs
COPY --from=build --chown=node:node /app/examples ./examples
COPY --from=build --chown=node:node /app/docs ./docs
COPY --chown=node:node docker-entrypoint.sh ./docker-entrypoint.sh
COPY --from=build --chown=node:node /opt/math-venv /opt/math-venv
RUN chmod 0555 /app/docker-entrypoint.sh

ENV NODE_ENV=production \
    MATH_MACHINE_WEB_HOST=0.0.0.0 \
    MATH_MACHINE_WEB_PORT=8787 \
    MATH_MACHINE_DATA_ROOT=/data \
    MATH_MACHINE_PYTHON=/opt/math-venv/bin/python
USER node
STOPSIGNAL SIGTERM
EXPOSE 8787
ENTRYPOINT ["/app/docker-entrypoint.sh"]
