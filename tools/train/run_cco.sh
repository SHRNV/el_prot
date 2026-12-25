#!/bin/sh
# Ночное дообучение официальной CubiCasa с перезапуском после сбоя: продолжает с контрольной точки,
# общий срок не сдвигается. Компьютер не засыпает (caffeinate), приоритет обычный.
#
#   sh tools/train/run_cco.sh [часов=6]      журнал: models/cco-ft/train.log

cd "$(dirname "$0")/../.." || exit 1
mkdir -p models/cco-ft
UNTIL=$(( $(date +%s) + ${1:-6} * 3600 ))
tries=0
while [ "$(date +%s)" -lt "$UNTIL" ] && [ "$tries" -lt 20 ]; do
  caffeinate -i .venv/bin/python tools/train/train_cco.py --until "$UNTIL" && break
  tries=$((tries + 1))
  echo "сбой, перезапуск $tries: $(date '+%H:%M:%S')"
  sleep 15
done
echo "обучение завершено: $(date '+%H:%M:%S')"
