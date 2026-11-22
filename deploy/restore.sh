#!/bin/sh
# Restaura un respaldo (.dump) en la base de datos del CMMS. Uso (desde deploy/):  sh restore.sh archivo.dump
# Reemplaza TODOS los datos actuales por los del respaldo.
set -e
[ -s "$1" ] || { echo "Uso: sh restore.sh archivo.dump (el archivo no existe o está vacío)"; exit 1; }
# Validar el archivo antes de tocar nada.
docker compose exec -T db pg_restore --list < "$1" > /dev/null || { echo "El archivo no es un respaldo válido de PostgreSQL"; exit 1; }
echo "Esto reemplaza todos los datos del CMMS por los de $1. Escriba SI para continuar:"; read ok; [ "$ok" = "SI" ] || exit 1
docker compose stop app
# Pase lo que pase, la aplicación vuelve a arrancar.
trap 'docker compose start app' EXIT
docker compose exec -T db pg_restore -U cmms -d cmms --clean --if-exists --no-owner < "$1"
echo "Listo. Revise https://$(grep ^DOMAIN= .env | cut -d= -f2)"
