#!/bin/bash
# 스마트 주차장 자동 실행 설치 (라즈베리파이에서 실행)
#
#   bash deploy/install.sh            # 서버 + 입구 + 상단 카메라 + LED
#   bash deploy/install.sh --no-led   # LED 제외
#
# 설치 후 라즈베리파이를 켜면 자동으로 실행되고, 꺼지면 자동으로 다시 켜집니다.
set -e

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUN_USER="${SUDO_USER:-$(id -un)}"   # sudo bash로 실행해도 원래 사용자(parking)로 실행
PY="$PROJECT_DIR/backend/venv/bin/python"
UNIT_DIR=/etc/systemd/system
WITH_LED=1
[ "$1" = "--no-led" ] && WITH_LED=0

echo "프로젝트 폴더: $PROJECT_DIR"
echo "실행 사용자:   $RUN_USER"

# ── 사전 확인 ──
if [ ! -x "$PY" ]; then
  echo "[오류] 가상환경이 없습니다: $PY"
  echo "  cd $PROJECT_DIR/backend && python3 -m venv venv && source venv/bin/activate"
  echo "  pip install -r requirements.txt -r ../vision/requirements.txt"
  exit 1
fi
if ! "$PY" -c "import flask, cv2, pytesseract, requests, gpiozero" 2>/dev/null; then
  echo "[오류] 가상환경에 필요한 패키지가 없습니다. 아래를 실행한 뒤 다시 설치하세요."
  echo "  source $PROJECT_DIR/backend/venv/bin/activate"
  echo "  pip install -r $PROJECT_DIR/backend/requirements.txt -r $PROJECT_DIR/vision/requirements.txt"
  exit 1
fi
if ! "$PY" -c "import lgpio" 2>/dev/null; then
  echo "[주의] 가상환경에서 lgpio를 찾을 수 없습니다. 서보·초음파·LED가 동작하지 않을 수 있어요."
  echo "  sudo apt install -y swig liblgpio-dev && pip install lgpio"
fi
if [ ! -f "$PROJECT_DIR/frontend/dist/index.html" ]; then
  echo "[주의] 웹 빌드 결과가 없습니다. 웹 화면을 보려면: cd $PROJECT_DIR/frontend && npm install && npm run build"
fi

# 카메라 설정 파일
if [ ! -f "$PROJECT_DIR/deploy/parking.env" ]; then
  cp "$PROJECT_DIR/deploy/parking.env.example" "$PROJECT_DIR/deploy/parking.env"
  echo "카메라 설정 파일을 만들었습니다: deploy/parking.env (ENTRY_CAM=0, LOT_CAM=1)"
fi

# ── 서비스 파일 만들기 ──
write_unit() {  # 이름, 설명, 작업 폴더, 실행 명령, 추가 설정, 먼저 켜져야 하는 서비스
  sudo tee "$UNIT_DIR/$1.service" >/dev/null <<EOF
[Unit]
Description=$2
After=network-online.target $6
Wants=network-online.target
PartOf=parking.target

[Service]
User=$RUN_USER
WorkingDirectory=$3
EnvironmentFile=$PROJECT_DIR/deploy/parking.env
Environment=PYTHONUNBUFFERED=1
Environment=SHOW_PREVIEW=0
$5
ExecStart=$4
Restart=always
RestartSec=5

[Install]
WantedBy=parking.target
EOF
}

write_unit parking-server "주차장 Flask 서버" "$PROJECT_DIR/backend" "$PY app.py" "" ""
# 입구·상단 카메라·LED는 서버가 응답할 때까지 최대 60초 기다린 뒤 시작
WAIT_SERVER="ExecStartPre=$PY $PROJECT_DIR/deploy/wait_server.py"
write_unit parking-gate "주차장 입구 (초음파 + OCR + 차단봉)" "$PROJECT_DIR/vision" "$PY enter_gate.py \${ENTRY_CAM}" "$WAIT_SERVER" parking-server.service
write_unit parking-lot  "주차장 상단 카메라 (칸별 점유 감지)" "$PROJECT_DIR/vision" "$PY lot_monitor.py \${LOT_CAM}" "$WAIT_SERVER" parking-server.service
UNITS="parking-server parking-gate parking-lot"
if [ $WITH_LED = 1 ]; then
  write_unit parking-led "주차장 LED 표시" "$PROJECT_DIR/hardware" "$PY led_status.py" "$WAIT_SERVER" parking-server.service
  UNITS="$UNITS parking-led"
else
  sudo rm -f "$UNIT_DIR/parking-led.service"
fi

# 전체를 한 번에 켜고 끄는 묶음
sudo tee "$UNIT_DIR/parking.target" >/dev/null <<EOF
[Unit]
Description=스마트 주차장 전체
Wants=$(for u in $UNITS; do printf '%s.service ' "$u"; done)

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
for u in $UNITS; do sudo systemctl enable "$u.service" >/dev/null; done
sudo systemctl enable parking.target >/dev/null
sudo systemctl restart parking.target

echo
echo "설치 완료. 지금 실행 중이고, 다음 부팅부터 자동으로 켜집니다."
echo "  상태 보기:   systemctl status 'parking-*'"
echo "  기록 보기:   journalctl -u parking-gate -f     (server / gate / lot / led)"
echo "  전체 재시작: sudo systemctl restart parking.target"
echo "  전체 멈춤:   sudo systemctl stop parking.target"
echo "  자동 실행 해제: bash deploy/uninstall.sh"
