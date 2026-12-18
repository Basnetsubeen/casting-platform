FROM node:24-bookworm-slim AS build
WORKDIR /pms
COPY pms-service/package*.json ./
RUN npm ci
COPY pms-service/tsconfig.json ./
COPY pms-service/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim AS common

RUN mkdir /control /state && chown node:node /control /state
ENTRYPOINT ["node","/agent.mjs"]


FROM common AS pms
COPY --from=build /pms /pms
COPY deployment/services/agent.mjs /agent.mjs
ENV SERVICE=pms PMS_SERVICE_SOCKET_PATH=/control/pms.sock PMS_STATE_DIR=/state
USER node
HEALTHCHECK --interval=45s --start-period=300s --timeout=25s CMD test -n "$(find /tmp/.service-ready -type f -mmin -1 -print)"

FROM common AS radius
RUN apt-get update -qq && apt-get install -y --no-install-recommends freeradius freeradius-utils && rm -rf /var/lib/apt/lists/* && \
    chown -R node:node /etc/freeradius && sed -i -E 's/^(user|group)[[:space:]]*=.*/\1 = node/' /etc/freeradius/3.0/radiusd.conf
COPY deployment/services/agent.mjs /agent.mjs
ENV SERVICE=radius
USER node
HEALTHCHECK --interval=45s --start-period=300s --timeout=25s CMD test -n "$(find /tmp/.service-ready -type f -mmin -1 -print)"

FROM common AS snmp
RUN apt-get update -qq && apt-get install -y --no-install-recommends snmp snmpd && rm -rf /var/lib/apt/lists/*
COPY deployment/services/agent.mjs /agent.mjs
ENV SERVICE=snmp SNMP_PERSISTENT_DIR=/state MIBS="" SNMPCONFPATH=/tmp
USER node
HEALTHCHECK --interval=45s --start-period=300s --timeout=25s CMD test -n "$(find /tmp/.service-ready -type f -mmin -1 -print)"
