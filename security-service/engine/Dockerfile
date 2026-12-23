# The inspection engine, built from its signed source. Debian 12 only offers 7.0.10, which lacks later security fixes.
# To update: change VERSION and SHA256 (check the .sig from openinfosecfoundation.org), then run test/packets.sh.
FROM rust:1.85-slim-bookworm AS build
ARG VERSION=8.0.9
ARG SHA256=fcf4f12278cce0670633b91c9dd87b73d1939cdc86a08572e0f7632d56dcf518
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates make gcc g++ pkg-config python3-minimal \
    libjansson-dev libpcap-dev libpcre2-dev libyaml-dev zlib1g-dev libnetfilter-queue-dev libnfnetlink-dev libcap-ng-dev libnet1-dev \
 && if [ "$TARGETARCH" = amd64 ]; then apt-get install -y --no-install-recommends libhyperscan-dev; fi
RUN curl -fsSL -o /s.tar.gz https://www.openinfosecfoundation.org/download/suricata-$VERSION.tar.gz \
 && echo "$SHA256  /s.tar.gz" | sha256sum -c && mkdir /s && tar xzf /s.tar.gz -C /s --strip-components=1
WORKDIR /s
RUN ./configure --prefix=/opt/suricata --sysconfdir=/etc --localstatedir=/var --disable-gccmarch-native --enable-nfqueue \
 && make -j"$(nproc)" && make install-strip \
 && rm -rf /opt/suricata/include /opt/suricata/lib/*.a /opt/suricata/lib/python* /opt/suricata/share/doc /opt/suricata/share/man \
 && cp etc/classification.config etc/reference.config /opt/suricata/share/suricata/ && cp COPYING /opt/suricata/COPYING

# A small gateway for test/packets.sh, with systemd so the real units run. Not part of the appliance.
FROM debian:12-slim AS test
RUN apt-get update && apt-get install -y --no-install-recommends libjansson4 libpcap0.8 libpcre2-8-0 libyaml-0-2 libnetfilter-queue1 \
    libcap-ng0 libnet1 nftables iproute2 curl openssl python3 python3-venv iputils-ping iperf3 systemd ca-certificates procps conntrack ethtool \
 && if [ "$(dpkg --print-architecture)" = amd64 ]; then apt-get install -y --no-install-recommends libhyperscan5; fi && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /venv && /venv/bin/pip install -q --only-binary :all: aioquic==1.2.0
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/bin/node
RUN useradd -r -s /usr/sbin/nologin security-engine
# These change the kernel all containers share. Without this, stopping the test removes Docker's emulator for other processors.
RUN systemctl mask systemd-binfmt.service proc-sys-fs-binfmt_misc.automount proc-sys-fs-binfmt_misc.mount systemd-sysctl.service systemd-modules-load.service
COPY --from=build /opt/suricata /opt/suricata
CMD ["/lib/systemd/systemd"]

FROM scratch AS engine
COPY --from=build /opt/suricata /opt/suricata
