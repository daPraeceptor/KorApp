# Läses in (source) av skicka-till-webben.sh och stada-webben.sh.
#
# FTP-servern ns2.inleed.net skickar bara sitt eget certifikat, inte
# mellanleden upp till roten. Windows hämtar de saknade leden själv; curl på
# Linux gör det inte, och stannar med "unable to get local issuer
# certificate". Sedan hösten 2026 kommer certifikatet dessutom från Let's
# Encrypts nya kedja (YE2 under Root YE), vars rot äldre system inte bär.
#
# Mellanleden ligger därför i _ca_inleed.pem bredvid projektmappen, intill
# _netrc-filen. Här läggs de ihop med datorns egna rötter till en tillfällig
# fil som curl får via CURL_CA_BUNDLE. Kontrollen av certifikatet är alltså
# kvar — den får bara de led servern borde ha skickat.
#
# Finns ingen sådan fil, eller är CURL_CA_BUNDLE redan satt, görs ingenting.
# Byter servern utfärdare igen: hämta det nya mellanledet från
# https://letsencrypt.org/certificates/ och lägg det i filen.
CA_EXTRA="${CA_EXTRA:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/_ca_inleed.pem}"

if [ -z "${CURL_CA_BUNDLE:-}" ] && [ -f "$CA_EXTRA" ]; then
  for CA_SYSTEM in /etc/ssl/certs/ca-certificates.crt /etc/ssl/cert.pem \
    /etc/pki/tls/certs/ca-bundle.crt; do
    if [ -f "$CA_SYSTEM" ]; then
      CA_SAMLAD="$(mktemp)"
      cat "$CA_SYSTEM" "$CA_EXTRA" > "$CA_SAMLAD"
      export CURL_CA_BUNDLE="$CA_SAMLAD"
      trap 'rm -f "$CA_SAMLAD"' EXIT
      break
    fi
  done
fi
