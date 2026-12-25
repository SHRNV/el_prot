#!/bin/sh
# Долгое обучение стен с перезапуском: после сбоя (память MPS и т. п.) продолжает с контрольной
# точки, общий срок не сдвигается. Компьютер не засыпает (caffeinate), приоритет обычный.
#
#   sh tools/train/run_walls.sh [часов=7]      журнал: models/walls/train.log

cd "$(dirname "$0")/../.." || exit 1
mkdir -p models/walls
UNTIL=$(( $(date +%s) + ${1:-7} * 3600 ))
tries=0
while [ "$(date +%s)" -lt "$UNTIL" ] && [ "$tries" -lt 20 ]; do
  caffeinate -i .venv/bin/python tools/train/walls.py --until "$UNTIL" --val-every 2000 && break
  tries=$((tries + 1))
  echo "сбой, перезапуск $tries: $(date '+%H:%M:%S')"
  sleep 15
done
echo "обучение завершено: $(date '+%H:%M:%S')"
