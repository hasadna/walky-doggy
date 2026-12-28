# Walky Doggy: one small Node image, no build step.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    HTTPS_PORT=8443 \
    DATA_DIR=/data

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY tools ./tools

# COPY preserves restrictive checkout permissions. Keep the source owned by root.
RUN chmod -R a+rX package.json src public tools && mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080 8443

CMD ["node", "src/server.js"]
