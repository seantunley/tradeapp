FROM haproxy:3.2.31@sha256:8c2b495613c8d6181021046ed1d4601f1b0639706d83fbe3d90d77cac09ddd6a
COPY relay.cfg start.sh /opt/route/
USER haproxy
ENTRYPOINT ["sh", "/opt/route/start.sh"]
