# The program that keeps the demo alive (scripts/src/keep.ts). Build from the repo root:
#   docker build -f containers/keep.Containerfile -t filigrane-keep .
# The two keys are secret variables given at run time. They are never in the image.
FROM node:22-alpine
WORKDIR /app/scripts
ENV NODE_ENV=production PORT=8080
COPY scripts/package.json scripts/package-lock.json ./
RUN npm ci --include=dev && npm cache clean --force
COPY scripts/tsconfig.json ./
COPY scripts/src src
COPY deployments /app/deployments
RUN chmod -R a+rX /app
USER node
EXPOSE 8080
CMD ["node", "--import", "tsx", "src/keep.ts"]
