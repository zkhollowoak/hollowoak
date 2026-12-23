FROM node:26-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY sdk sdk
COPY relayer relayer
COPY deployment.json ./
RUN mkdir data && chown node data
USER node
CMD ["node", "relayer/server.ts"]
