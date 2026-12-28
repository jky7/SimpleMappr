ARG DEBIAN_SNAPSHOT=20261226T083119Z
# 1 compiles the C helpers in tools/. 0 leaves them out, and PHP does the work instead (docs/development.md#c-helpers).
ARG SIMPLEMAPPR_NATIVE_HELPERS=1

FROM node:26.12.0-bookworm-slim@sha256:298992629d69bbd5b2b03ad57094d8e4fcb3a8eeb7c4e25d29de656519568913 AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY scripts/build-frontend.mjs scripts/check-frontend-build.mjs scripts/
COPY public/javascript/ public/javascript/
COPY public/stylesheets/ public/stylesheets/
COPY public/images/ public/images/
COPY public/files/ public/files/
COPY canvas/ canvas/
COPY Tests/node/ Tests/node/
COPY Tests/fixtures/editor-map-response.json Tests/fixtures/coordinates.json Tests/fixtures/
COPY views/main.html views/help.html views/about.html views/
RUN npm run check:types && npm run build && npm test && npm run check:build

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS helpers-1
ARG DEBIAN_SNAPSHOT
RUN printf 'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/%s/ trixie main\ndeb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/%s/ trixie-security main\n' "$DEBIAN_SNAPSHOT" "$DEBIAN_SNAPSHOT" > /etc/apt/sources.list \
    && rm /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates \
    && sed -i 's|http://snapshot.debian.org|https://snapshot.debian.org|g' /etc/apt/sources.list \
    && rm -rf /var/lib/apt/lists/* \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gcc libc6-dev libjpeg62-turbo-dev libpng-dev \
    && rm -rf /var/lib/apt/lists/*
COPY tools/bake-colour-tile.c /tmp/bake-colour-tile.c
COPY tools/encode-preview.c /tmp/encode-preview.c
RUN mkdir /helpers \
    && gcc -O2 -ffp-contract=off -Wall -Wextra -Werror -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -pie \
    /tmp/bake-colour-tile.c -o /helpers/simplemappr-bake-tile -ljpeg -lpng -lm -lpthread \
    && gcc -O2 -Wall -Wextra -Werror -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -pie \
    /tmp/encode-preview.c -o /helpers/simplemappr-encode-preview -ljpeg -lpng \
    && strip /helpers/* \
    && chmod 0755 /helpers/*

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS helpers-0
RUN mkdir /helpers

# Any value other than 0 or 1 names a stage that doesn't exist, so the build stops.
FROM helpers-${SIMPLEMAPPR_NATIVE_HELPERS} AS helpers

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

ARG DEBIAN_SNAPSHOT
# Only MapServer comes from backports: trixie's own 8.4 has open CVEs and no upstream support.
RUN printf 'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/%s/ trixie main\ndeb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/%s/ trixie-security main\ndeb [check-valid-until=no] http://snapshot.debian.org/archive/debian/%s/ trixie-backports main\n' "$DEBIAN_SNAPSHOT" "$DEBIAN_SNAPSHOT" "$DEBIAN_SNAPSHOT" > /etc/apt/sources.list \
    && rm /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates \
    && sed -i 's|http://snapshot.debian.org|https://snapshot.debian.org|g' /etc/apt/sources.list \
    && rm -rf /var/lib/apt/lists/* \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        apache2 libapache2-mod-php8.4 php8.4-cli \
        php-mapscript-ng/trixie-backports libmapserver2t64/trixie-backports \
        php8.4-gd php8.4-mysql php8.4-curl php8.4-mbstring php8.4-xml php8.4-zip \
        gdal-bin gettext ca-certificates fonts-dejavu-core fonts-inter curl composer \
    && php -r 'if (PHP_VERSION_ID < 80427) { fwrite(STDERR, "PHP 8.4.27 or newer is required for CVE-2026-109618 and CVE-2026-109619.\n"); exit(1); }' \
    && php -r 'if (msGetVersionInt() < 80607) { fwrite(STDERR, "MapServer 8.6.7 or newer is required; older releases have open CVEs.\n"); exit(1); }' \
    && dpkg-query -W -f='${Package}\t${Version}\n' > /usr/local/share/simplemappr-packages.tsv \
    && rm -rf /var/lib/apt/lists/* \
    && a2dismod mpm_event \
    && a2enmod mpm_prefork php8.4 rewrite headers

WORKDIR /srv/simplemappr
COPY composer.json composer.lock /srv/simplemappr/
RUN composer install --no-interaction --prefer-dist --no-progress
COPY . /srv/simplemappr/
COPY --from=frontend /build/public/build/ /srv/simplemappr/public/build/
COPY --from=helpers /helpers/ /usr/local/bin/
COPY docker/apache.conf /etc/apache2/sites-available/000-default.conf
COPY docker/apache-tuning.conf /etc/apache2/conf-enabled/zz-tuning.conf
COPY docker/php.ini /etc/php/8.4/mods-available/simplemappr.ini
RUN phpenmod simplemappr \
    && mkdir -p /var/lib/simplemappr/checks /var/cache/simplemappr-relief /var/cache/simplemappr-render /var/cache/simplemappr-seam public/tmp public/uploads \
    && chown -R www-data:www-data public/tmp public/uploads \
    && chown -R www-data:www-data /var/lib/simplemappr /var/cache/simplemappr-relief /var/cache/simplemappr-render /var/cache/simplemappr-seam \
    && chmod +x scripts/* docker/entrypoint

# Megabytes per process. GDAL's default is 5% of host memory in every Apache worker, which outgrew the container limit.
ENV GDAL_CACHEMAX=64

# Records the build choice for the tests. PHP looks for the programs themselves, so changing this at runtime does nothing.
ARG SIMPLEMAPPR_NATIVE_HELPERS
ENV SIMPLEMAPPR_NATIVE_HELPERS=${SIMPLEMAPPR_NATIVE_HELPERS}

EXPOSE 80
ENTRYPOINT ["/srv/simplemappr/docker/entrypoint"]
CMD ["apache2ctl", "-D", "FOREGROUND"]
