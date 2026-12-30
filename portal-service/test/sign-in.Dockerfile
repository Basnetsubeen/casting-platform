FROM debian:12-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends nodejs freeradius eapoltest openssl procps >/dev/null && rm -rf /var/lib/apt/lists/*
