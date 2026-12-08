FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY bin/excel2dmn.js bin/docker-compose-entrypoint.sh ./bin/
COPY src/*.js ./src/
COPY schema/*.json ./schema/
RUN mkdir -p /input /output && touch /input/workbook.xlsx
USER node
ENTRYPOINT ["node", "/app/bin/excel2dmn.js"]
