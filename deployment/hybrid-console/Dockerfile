FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends nginx openssl && \
    openssl list -tls-groups | grep -qw X25519MLKEM768 && rm -rf /var/lib/apt/lists/*
COPY nginx.conf /etc/nginx/nginx.conf
USER 33:33
EXPOSE 8443
CMD ["nginx", "-g", "daemon off;"]
