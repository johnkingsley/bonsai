FROM node:24-alpine
WORKDIR /app
COPY LICENSE package.json game.js moves.js strategy.js security.js turn.js server.js ./
COPY public ./public
RUN mkdir /data && chown node:node /data
USER node
ENV DATA_DIR=/data PORT=3000
EXPOSE 3000
VOLUME /data
CMD ["node","server.js"]
