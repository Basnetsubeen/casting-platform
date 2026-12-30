# hostapd takes WPA3 passwords from RADIUS from version 2.11 on, which only Debian's newest branch has.
FROM debian:sid-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends nodejs hostapd wpasupplicant wireless-regdb iw iproute2 procps kmod linux-image-amd64 initramfs-tools zstd >/dev/null
