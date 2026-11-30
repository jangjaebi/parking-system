# 자동 실행 (라즈베리파이)

라즈베리파이 전원을 켜면 아래 프로그램이 자동으로 실행되고, 에러로 꺼지면 5초 뒤 다시 켜집니다.

| 서비스 | 프로그램 | 하는 일 |
|---|---|---|
| `parking-server` | `backend/app.py` | 웹 화면 + API (포트 5000) |
| `parking-gate` | `vision/enter_gate.py` | 초음파 감지 → 입구 OCR → 차단봉 |
| `parking-lot` | `vision/lot_monitor.py` | 상단 카메라 칸별 점유 감지 |
| `parking-led` | `hardware/led_status.py` | 칸 상태 LED (`--no-led`로 빼고 설치 가능) |

자동 실행에서는 화면이 없으므로 카메라 미리보기 창은 꺼집니다 (`SHOW_PREVIEW=0`).

## 설치 (처음 한 번)
```bash
cd ~/projects/parking-system
git pull origin main
cd frontend && npm install && npm run build && cd ..
bash deploy/install.sh          # LED 없이: bash deploy/install.sh --no-led
```
`deploy/parking.env`에서 카메라 번호를 바꾼 뒤 `sudo systemctl restart parking.target`.

## 전원 켜기 전에
- **차단봉을 손으로 내려 두기** (연속회전 서보는 시작 위치를 기억하지 못함)
- **주차장을 비워 두기** (상단 카메라가 시작할 때 빈 주차장을 기준 화면으로 찍음)
- 두 카메라를 항상 같은 USB 포트에 꽂기

## 자주 쓰는 명령
```bash
systemctl status 'parking-*'                 # 상태 (active (running)이면 정상)
journalctl -u parking-gate -f                # 입구 기록 실시간 보기 (Ctrl+C로 나가기)
journalctl -u parking-lot -n 50              # 상단 카메라 최근 기록 50줄
sudo systemctl restart parking.target        # 전체 재시작
sudo systemctl restart parking-lot           # 상단 카메라만 재시작 (기준 화면 다시 찍기)
sudo systemctl stop parking.target           # 전체 멈춤 (직접 실행해서 테스트할 때)
bash deploy/uninstall.sh                     # 자동 실행 해제
```

자동 실행 중에는 카메라·GPIO를 서비스가 쓰고 있으므로, 터미널에서 `enter_gate.py` 등을 직접 실행하려면 먼저 `sudo systemctl stop parking.target`.
