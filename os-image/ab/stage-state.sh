#!/usr/bin/env bash
# Shared by the Linux and disposable virtual provisioning paths.
set -euo pipefail
umask 077
root=$1
shift
[[ $EUID == 0 && -d $root && ! -L $root && -z $(ls -A "$root") && ( $# == 3 || $# == 4 ) ]]
mkdir -p "$root"/{identity/etc/ssh,commission,home,network,rauc,docker,device-manager,pms-service,portal-service,casting-backup,casting-backup-status,casting-monitor}
chmod 0755 "$root/home"
install -m 0600 "$1" "$root/commission/platform.env"
install -m 0600 "$2" "$root/commission/authorized_keys"
if [[ $# = 4 ]]; then
  [[ $(cat "$4") =~ ^[0-9a-f]{32}:[0-9a-f]{128}$ ]]
  install -m 0600 "$4" "$root/commission/recovery.scrypt"
fi
if [[ -n ${CASTING_CONSOLE_CERT_DIR:-} ]]; then
  dir="$CASTING_CONSOLE_CERT_DIR"
  for name in fullchain.pem key.pem ca.pem; do
    [[ -s $dir/$name && ! -L $dir/$name ]]
  done
  openssl verify -CAfile "$dir/ca.pem" -untrusted "$dir/fullchain.pem" -verify_hostname localhost "$dir/fullchain.pem"
  cmp <(openssl x509 -in "$dir/fullchain.pem" -noout -pubkey) <(openssl pkey -in "$dir/key.pem" -passin pass: -pubout)
  install -d -m 0750 -g 33 "$root/commission/console"
  install -m 0640 -g 33 "$dir"/{key,fullchain,ca}.pem "$root/commission/console/"
fi
if [[ -n ${CASTING_SITE_RECORD:-} ]]; then
  [[ -s $CASTING_SITE_RECORD && ! -L $CASTING_SITE_RECORD ]]
  install -m 0600 "$CASTING_SITE_RECORD" "$root/commission/site.json"
fi
