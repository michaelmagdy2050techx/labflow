#!/bin/sh
# Runs once when the postgres container initialises an empty data directory.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="'$LABFLOW_OWNER_PASSWORD'" -v app_pw="'$LABFLOW_APP_PASSWORD'" \
  -v platform_pw="'$LABFLOW_PLATFORM_PASSWORD'" -v db=labflow \
  -f /labflow/init-roles.sql
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -c "CREATE DATABASE labflow_shadow OWNER labflow_owner"
