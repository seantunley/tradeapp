FROM haproxy:3.2.31@sha256:8599e41b8a250dbec0e12c70f3a824cd3e447354aacc0083c27cfbec8cd0bcf5
COPY relay.cfg start.sh /opt/route/
USER haproxy
ENTRYPOINT ["sh", "/opt/route/start.sh"]
