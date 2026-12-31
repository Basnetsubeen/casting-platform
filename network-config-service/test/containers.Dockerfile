# The appliance's own Docker and systemd-networkd, for containers.sh.
FROM debian:12-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends docker.io iptables systemd dbus nftables iproute2 iputils-ping python3 busybox-static curl procps >/dev/null && apt-get clean
