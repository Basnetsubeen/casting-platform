FROM debian:12-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends systemd iproute2 nftables conntrack kea-dhcp6-server radvd iputils-ping python3 procps iperf3 kmod ppp pppoe >/dev/null
