# Local development only: a practice box for the console's root shell. Root here is root of this container, not of your computer.
FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends bash-completion curl iproute2 iputils-ping less nano procps vim-tiny && rm -rf /var/lib/apt/lists/*
COPY os-image/live-build-config/config/includes.chroot/usr/local/sbin/os-shell /usr/local/sbin/os-shell
CMD ["python3", "-B", "/usr/local/sbin/os-shell"]
