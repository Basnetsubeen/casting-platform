FROM golang:1.26-bookworm AS build
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go install -trimpath filippo.io/age/cmd/age@v1.3.2 filippo.io/age/cmd/age-keygen@v1.3.2 && \
    mkdir /release && find /go/bin -type f -name 'age*' -exec cp {} /release/ \;
FROM debian:bookworm-slim
COPY --from=build /release/ /usr/local/bin/
