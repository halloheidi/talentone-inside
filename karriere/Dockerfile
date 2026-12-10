# Karriereseiten unter https://karriere.talent-one.de/<kunde>/
# Build-Kontext ist das Repo-Root (siehe .dockerignore: nur Seiten-Quellen werden mitgeschickt).
# Jede Seite wird mit ihrem eigenen build.mjs gebaut; dist/ ist nicht im Repo.

FROM node:20-alpine AS build
WORKDIR /w
COPY clivet-karriereseite/build.mjs clivet-karriereseite/build.mjs
COPY clivet-karriereseite/src clivet-karriereseite/src
RUN node clivet-karriereseite/build.mjs

FROM nginx:1.27-alpine
COPY karriere/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /w/clivet-karriereseite/dist/live /usr/share/nginx/html/clivet
COPY --from=build /w/clivet-karriereseite/dist/test /usr/share/nginx/html/clivet-test
