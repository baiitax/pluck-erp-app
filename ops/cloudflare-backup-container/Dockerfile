# Pluck ERP — encrypted pg_dump backup container (Cloudflare Container).
# Workers cannot spawn pg_dump; this image exists solely to run backup.sh:
# dump -> TOC-filtered restore check -> age encrypt -> upload to R2 -> ledger.
# Started by the pluck-backup Worker cron (worker.ts) every 6 hours; on boot
# it runs one backup and then idles until the inactivity timeout stops it.
FROM alpine:3.21

RUN apk add --no-cache \
      bash \
      coreutils \
      postgresql17-client \
      age \
      rclone

WORKDIR /app
COPY backup.sh /app/backup.sh
RUN chmod +x /app/backup.sh

# Secrets arrive as Worker secrets forwarded at container start:
# DIRECT_DATABASE_URL, AGE_RECIPIENT, RESTORE_CHECK_DATABASE_URL (optional),
# RCLONE_CONFIG_R2_* (S3-compatible R2 credentials for rclone).
CMD ["bash", "-c", "/app/backup.sh; echo 'backup run finished; idling until inactivity timeout'; sleep infinity"]
