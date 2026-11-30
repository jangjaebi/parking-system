#!/bin/bash
# 스마트 주차장 자동 실행 해제 (코드와 데이터는 그대로 둠)
#   bash deploy/uninstall.sh
UNITS="parking-server parking-gate parking-lot parking-led"

sudo systemctl stop parking.target 2>/dev/null
for u in $UNITS; do
  sudo systemctl stop "$u.service" 2>/dev/null
  sudo systemctl disable "$u.service" 2>/dev/null
  sudo rm -f "/etc/systemd/system/$u.service"
done
sudo systemctl disable parking.target 2>/dev/null
sudo rm -f /etc/systemd/system/parking.target
sudo systemctl daemon-reload
echo "자동 실행을 해제했습니다. 이제 예전처럼 터미널에서 직접 실행하면 됩니다."
