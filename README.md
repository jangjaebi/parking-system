# parking-system
Raspberry Pi-based Smart Parking Reservation and Management System

라즈베리파이 기반 스마트 주차 예약·관리 시스템 (모형 주차장 A구역, A1~A5)

- [한눈에 보기](#한눈에-보기)
- [1. 처음 설치](#1-처음-설치-라즈베리파이-한-번만)
- [2. 장비 맞추기](#2-장비-맞추기-처음-한-번--장비를-옮겼을-때)
- [3. 실행](#3-실행)
- [4. 시연 순서](#4-시연-순서)
- [5. 문제 해결](#5-문제-해결)
- [참고: 배선, 폴더, API](#참고)

> 동작 로직과 흐름도는 [docs/operation-logic.md](docs/operation-logic.md)에 정리되어 있습니다. (PDF: [docs/operation-logic.pdf](docs/operation-logic.pdf))

---

## 한눈에 보기

라즈베리파이 한 대에서 프로그램 4개가 함께 돌고, 모두 **Flask 서버(포트 5000)** 를 통해 정보를 주고받습니다.

```
              ┌──────── Flask 서버 (backend/app.py) + SQLite ────────┐
              │      웹 화면 제공 · 예약 판단 · 주차 상태 저장          │
              └───▲──────────────▲───────────────▲───────────────▲────┘
                  │              │               │               │
         [웹 / 휴대폰]   [입구] enter_gate.py   [상단] lot_monitor.py   [LED] led_status.py
         예약 · 주차 완료  초음파 → OCR →         칸별 차 있음/없음     칸 상태를 LED 색으로
         완료 · 종료       차단봉 올림/내림       감지만 (번호판 X)
```

| 프로그램 | 하는 일 | 쓰는 장비 |
|---|---|---|
| `backend/app.py` | 웹 화면, API, DB (`parking.db` 자동 생성) | - |
| `vision/enter_gate.py` | 초음파로 차 감지 → 번호판 OCR → 예약 차량이면 차단봉 올림 → 차가 지나가면 내림 | 입구 카메라, 초음파(GPIO23·24), 서보(GPIO18) |
| `vision/lot_monitor.py` | A1~A5 칸마다 차가 있는지 감지 | 상단 카메라 |
| `hardware/led_status.py` | 칸 상태 LED 표시 | 3색 LED 5개 |

### 주차 흐름

| 순서 | 누가 | 결과 |
|---|---|---|
| ① 숫자 4자리 차량번호로 빈 칸 예약 (**1분 안에** 입구 통과해야 함) | 웹 | 예약됨 |
| ② 차단봉 앞에 차가 오면 초음파 감지 → 입구 카메라 OCR | 입구 | |
| ③ 예약 번호와 같으면 차단봉 올림 → 초음파로 차가 지나간 것 확인 후 내림 (**통과 후 1분 안에** 주차해야 함) | 입구 | 입구 통과 |
| ④ 칸에 차를 댐 → 상단 카메라가 "차 있음" 감지 | 상단 | 주차중 (자동) |
| ⑤ 다 댄 뒤 **주차 완료** (칸에 차가 있어야 됨) | 웹 | 주차 완료 |
| ⑥ 나갈 때 **주차 종료** (안 누르고 나가도 칸이 **1분 넘게 비면 자동 종료**) | 웹 | 예약 끝 |

**예약한 칸이 아닌 다른 빈칸에 대면** → 예약이 그 칸으로 자동으로 옮겨집니다 (웹에 "A2 → A4로 바뀌었어요" 표시).
상단 카메라는 번호판을 읽지 않기 때문에, **입구를 통과했고 아직 자기 칸에 서지 않은 차가 1대일 때만** 옮깁니다.
그런 차가 2대 이상이면 누구 차인지 알 수 없어서 옮기지 않고 "미예약 주차"로 표시합니다.

**규칙**
- **예약 유지 1분**: 예약 후 1분 안에 입구 통과 → 통과할 때마다 다시 1분 안에 주차. 시간 안에 주차하지 않으면 자동 취소 (웹에 남은 시간 표시, `RESERVATION_TIMEOUT_MINUTES`)
- **다시 입차**: 주차하지 않고 나갔다가 예약 시간 안에 다시 오면 차단봉이 다시 열림 (이미 자기 칸에 주차된 번호는 막음)
- **자동 종료**: 주차 완료 후 칸이 1분 넘게 비어 있으면 '주차 종료'를 안 눌러도 끝남 (`PARKED_VACANT_RELEASE_MINUTES`). 그 안에 다시 대면 유지
- **예약 취소**는 입구 통과 전에만 가능, 그 뒤로는 **주차 종료**

**경고** (웹 화면에 빨간색, LED 깜빡임)
- 입구를 통과하지 않은 예약 칸에 차가 들어옴 (다른 차) → **무단 주차 경고** (차가 빠질 때까지)
  - 이때 입구를 통과하고 자리를 찾던 차가 있으면, 그 사람 앱 맨 위에 **"A3은(는) 다른 사람이 예약한 자리예요"** 경고가 뜨고 휴대폰이 진동합니다 (진동은 지원하는 기기만)
- '주차 완료'를 눌렀는데 칸이 비어 있음 → **자리를 확인해주세요** (10초, 차가 들어오면 바로 사라짐)
- 예약 없는 칸에 차가 섬 → **미예약 주차**

---

## 1. 처음 설치 (라즈베리파이, 한 번만)

```bash
# 코드 받기
cd ~/projects
git clone https://github.com/jangjaebi/parking-system.git
cd parking-system

# 시스템 패키지 (OCR, GPIO 빌드 도구)
sudo apt install -y tesseract-ocr swig liblgpio-dev v4l-utils

# 파이썬 가상환경 + 패키지 (서버·카메라 공용)
python3 -m venv backend/venv
source backend/venv/bin/activate
pip install -r backend/requirements.txt -r vision/requirements.txt lgpio

# 웹 빌드 (결과물 frontend/dist를 Flask가 바로 제공)
cd frontend && npm install && npm run build && cd ..
```

코드를 새로 받았을 때(`git pull`)는 웹 화면이 바뀌었을 수 있으니 `cd frontend && npm run build`를 다시 하세요.

> 새 터미널을 열 때마다 `source ~/projects/parking-system/backend/venv/bin/activate`로 가상환경을 켜야 합니다.
> 줄 앞에 `(venv)`가 보이면 켜진 상태입니다.

---

## 2. 장비 맞추기 (처음 한 번 + 장비를 옮겼을 때)

아래 명령은 모두 가상환경을 켠 상태에서 실행합니다.

### 2-1. 카메라 번호 확인
```bash
cd ~/projects/parking-system/vision
python camera_util.py
```
연결된 카메라가 번호와 함께 한 화면에 나옵니다. **입구 번호**와 **상단 번호**를 적어 두세요.
USB를 다른 포트에 꽂거나 재부팅하면 번호가 바뀔 수 있으니, 두 카메라는 항상 같은 포트에 꽂아 두세요.

### 2-2. 번호판 인식 확인 (입구 카메라)
```bash
python ocr_test.py 0          # 0 = 입구 카메라 번호
```
흰 종이에 굵은 검은 숫자 4자리를 인쇄해 차 지붕에 붙이고, 화면에 번호가 잘 나오는지 봅니다. (`q` 종료)

### 2-3. 상단 카메라 칸 위치 지정
```bash
python setup_rois.py 1        # 1 = 상단 카메라 번호
```
1. 화면이 뜨면 `SPACE` → 화면 고정
2. 칸을 하나씩 드래그 → `ENTER` (5칸, 순서 상관없음, 왼쪽부터 A1~A5로 자동 정렬)
3. `ESC` → `vision/parking_rois.json`에 저장, `lot_monitor.py`가 다음 실행부터 사용

### 2-4. 차단봉 서보
```bash
cd ~/projects/parking-system
python3 hardware/servo_check.py    # 모터 종류 확인 (일반 / 360도 연속회전) → gate_motor.py 자동 설정
python3 hardware/servo_test.py     # o 올림 / c 내림 / + - 조금씩 → 딱 90도 움직이게 맞추기
```
맞춘 값은 `vision/gate_motor.py`의 `OPEN_SECONDS`, `CLOSE_SECONDS`에 넣습니다.

### 2-5. 초음파 센서 거리
```bash
python3 hardware/ultrasonic.py     # 거리(cm) 출력, Ctrl+C 종료
```
**차가 없을 때**와 **차가 차단봉 앞에 섰을 때** 거리를 재고, 그 중간값을 `vision/enter_gate.py`의 `CAR_DISTANCE_CM`에 넣습니다.
(현재 값 6.8 = 빈 상태 7.5~7.6cm, 차 있을 때 6.2cm 이하로 잰 결과)

### 현재 설정 요약

| 파일 | 설정 | 현재 값 |
|---|---|---|
| `vision/enter_gate.py` | `USE_HARDWARE_SERVO` / `USE_ULTRASONIC` | `True` / `True` (라즈베리파이 전용) |
| | `CAR_DISTANCE_CM` | `6.8` |
| `vision/gate_motor.py` | `SERVO_TYPE` | `continuous` (360도 연속회전) |
| `deploy/parking.env` | `ENTRY_CAM` / `LOT_CAM` | 자동 실행 때 쓰는 카메라 번호 (기본 0 / 1) |

---

## 3. 실행

### 전원 켜기 전에 꼭
- **차단봉을 손으로 내려 두기** (연속회전 서보는 시작 위치를 기억하지 못함)
- **주차장을 비워 두기** (상단 카메라가 시작할 때 빈 주차장을 기준 화면으로 찍음)

### 방법 A. 자동 실행 (시연용, 추천)

라즈베리파이 전원만 켜면 4개 프로그램이 자동으로 켜지고, 에러로 꺼지면 5초 뒤 다시 켜집니다.

**설치 (한 번만)**
```bash
cd ~/projects/parking-system
bash deploy/install.sh              # LED를 안 쓰면: bash deploy/install.sh --no-led
```
카메라 번호가 기본값(입구 0, 상단 1)과 다르면:
```bash
nano deploy/parking.env             # ENTRY_CAM=, LOT_CAM= 수정
sudo systemctl restart parking.target
```

**자주 쓰는 명령**
```bash
systemctl status 'parking-*'            # 상태 (active (running)이면 정상)
journalctl -u parking-gate -f           # 입구 기록 실시간 (server / gate / lot / led, Ctrl+C로 나가기)
sudo systemctl restart parking-lot      # 상단 카메라만 재시작 = 빈 주차장 기준 화면 다시 찍기
sudo systemctl restart parking.target   # 전체 재시작
sudo systemctl stop parking.target      # 전체 멈춤 (직접 실행해서 테스트할 때)
bash deploy/uninstall.sh                # 자동 실행 해제
```
자동 실행에서는 화면이 없으므로 카메라 미리보기 창이 뜨지 않습니다. 화면을 보면서 조정하려면 `stop` 한 뒤 방법 B로 실행하세요.
자세한 내용: [deploy/README.md](deploy/README.md)

### 방법 B. 직접 실행 (테스트·조정용)

터미널 4개를 열고 순서대로 실행합니다. 자동 실행이 켜져 있으면 먼저 `sudo systemctl stop parking.target`.

```bash
# 터미널 1: 서버 (가장 먼저)
cd ~/projects/parking-system/backend && source venv/bin/activate
python app.py
```
```bash
# 터미널 2: 입구  (숫자 = 입구 카메라 번호)
cd ~/projects/parking-system/vision && source ../backend/venv/bin/activate
python enter_gate.py 0
```
```bash
# 터미널 3: 상단  (숫자 = 상단 카메라 번호, 미리보기 창에서 r = 기준 화면 다시 찍기, q = 종료)
cd ~/projects/parking-system/vision && source ../backend/venv/bin/activate
python lot_monitor.py 1
```
```bash
# 터미널 4: LED
cd ~/projects/parking-system/hardware && source ../backend/venv/bin/activate
python3 led_status.py               # LED만 시험: python3 led_status.py test
```

### 웹 접속
- 라즈베리파이: `http://localhost:5000`
- 같은 와이파이의 휴대폰·노트북: `http://<라즈베리파이 IP>:5000` (IP 확인: `hostname -I`)
- 오른쪽 위가 **실시간**이면 서버와 연결된 상태입니다.

---

## 4. 시연 순서

| | 하는 것 | 확인 |
|---|---|---|
| 0 | 차단봉 내림, 주차장 비움, 전원 켬 (또는 방법 B로 실행) | 웹 오른쪽 위 **실시간** |
| 1 | 웹에서 빈 칸(예: A2) 선택 → `1234` 예약 | A2 **예약됨**, LED 노랑 |
| 2 | `1234` 번호판 차를 차단봉 앞에 | 차단봉 올라감, 웹 '입구 통과' |
| 3 | 차를 안으로 통과 | 약 1초 뒤 차단봉 내려감 |
| 4 | A2에 차를 댐 | 웹 **주차중**, LED 빨강 |
| 5 | 웹 **주차 완료** | **주차 완료** |
| 6 | 웹 **주차 종료** → 차 빼기 | A2 **빈자리**, LED 초록 |

1번부터 2번까지 **1분 안에** 해야 합니다. 4번에서 A2 대신 다른 빈칸(예: A4)에 대면 예약이 A4로 옮겨지는 것도 보여 줄 수 있습니다.

**경고 시연**: 예약하지 않은 번호(`5678`)로 입구 → 차단봉 안 열림 / 입구를 안 거친 차를 예약 칸에 → 무단 주차 경고

---

## 5. 문제 해결

| 증상 | 확인할 것 |
|---|---|
| 웹이 흰 화면 / 404 | `cd frontend && npm run build` 후 서버 재시작 |
| 웹 오른쪽 위 **연결 끊김** | 서버(`app.py`)가 켜져 있는지, 주소의 IP가 맞는지 |
| `No module named 'cv2'` 등 | 가상환경을 안 켬 → `source backend/venv/bin/activate` |
| `Address already in use` | 서버가 이미 켜져 있음 → `pkill -f app.py` 또는 `sudo systemctl stop parking.target` |
| 카메라가 바뀌어 나옴 | `python camera_util.py`로 번호 다시 확인 (USB 포트 고정) |
| 차가 없는데 OCR이 계속 돌거나 차단봉이 안 내려감 | 초음파 거리가 `CAR_DISTANCE_CM`보다 작게 나오는 중 → `hardware/ultrasonic.py`로 다시 재기 |
| 초음파 거리가 0 또는 200 근처만 나옴 | TRIG/ECHO 선이 바뀜, 분압 저항 연결 확인 |
| `pin factory` 에러 | `pip install lgpio` (실패하면 `sudo apt install -y swig liblgpio-dev` 먼저) |
| `GPIO busy` | 같은 핀을 쓰는 프로그램이 이미 실행 중 (자동 실행 포함) |
| 빈 칸이 '차 있음'으로 나옴 | 카메라·조명이 바뀜 → 주차장 비우고 `r` (자동 실행이면 `sudo systemctl restart parking-lot`) |
| 차단봉이 덜/더 돌아감 | `python3 hardware/servo_test.py`로 `OPEN_SECONDS`·`CLOSE_SECONDS` 다시 맞추기 |
| `table ... has no column` | 예전 DB → `backend/parking.db`를 다른 이름으로 옮기고 서버 재시작 |
| 자동 실행 서비스가 `failed` | `journalctl -u parking-gate -n 30`으로 에러 확인 |

---

## 참고

### 라즈베리파이 배선

코드의 핀 번호는 **BCM(GPIO) 번호**입니다. 확장보드(T자 보드)에 `GPIO18`처럼 적힌 번호와 같습니다.

| 부품 | 부품 쪽 핀 | 라즈베리파이 | 물리 핀 |
|---|---|---|---|
| 서보모터 (차단봉) | 주황/노랑 (신호) | **GPIO18** | 12 |
| | 빨강 (전원) | 5V | 2 |
| | 갈색 (GND) | GND | 6 |
| 초음파 HC-SR04 | Trig | **GPIO23** | 16 |
| | Echo | **GPIO24** (저항 분압 거쳐서) | 18 |
| | VCC | 5V | 4 |
| | GND | GND | 14 |
| 입구·상단 카메라 | USB | USB 포트 | - |

- **Echo는 5V 신호**라서 바로 꽂으면 안 됩니다. `Echo → 1kΩ → GPIO24`, `GPIO24 → 2kΩ → GND`
- GND는 6, 9, 14, 20, 25, 30, 34, 39번 중 아무 곳이나 써도 됩니다.
- 핀 배치도는 터미널에서 `pinout`

**LED (3색 LED 5개)**: 각 색 다리 → 220Ω → GPIO, 공통(가장 긴) 다리 → GND. 노랑은 빨강+초록 동시 점등.

| 칸 | 빨강 | 초록 |
|---|---|---|
| A1 | GPIO17 | GPIO27 |
| A2 | GPIO22 | GPIO25 |
| A3 | GPIO5 | GPIO6 |
| A4 | GPIO13 | GPIO19 |
| A5 | GPIO16 | GPIO26 |

LED 색: 빨강 = 차 있음 / 노랑 = 예약됨 / 초록 = 빈자리 / 깜빡임 = 경고 / 전부 꺼짐 = 서버 연결 끊김

### 폴더 구성

| 경로 | 내용 |
|---|---|
| `backend/` | Flask API 서버 + SQLite |
| `frontend/` | React(Vite) 웹 화면 (`npm run build` → `dist`를 Flask가 제공) |
| `vision/enter_gate.py` | 입구: 초음파 + OCR + 차단봉 |
| `vision/lot_monitor.py` | 상단: 칸별 점유 감지 |
| `vision/plate_ocr.py` | 숫자 4자리 번호판 OCR |
| `vision/gate_motor.py` | 차단봉 서보 제어 (모터 종류·회전 시간) |
| `vision/camera_util.py` | 카메라 열기 + 카메라 번호 확인 도구 |
| `vision/setup_rois.py` | 상단 카메라 칸 위치 지정 도구 |
| `vision/ocr_test.py` | 번호판 인식 단독 테스트 |
| `hardware/` | LED 표시, 서보·초음파 테스트 도구 |
| `deploy/` | 라즈베리파이 자동 실행 (systemd) 설치·해제 |
| `docs/` | 동작 로직 설명 문서와 흐름도 (`operation-logic.md`, PDF) |

### API

| 메서드 | 경로 | 호출하는 곳 |
|---|---|---|
| GET | `/api/health` | 자동 실행 (서버 켜짐 확인) |
| GET | `/api/parking` | 웹 (3초마다), LED (1초마다) |
| POST | `/api/reservations` | 웹 — 예약 `{space_id, car_number}` |
| DELETE | `/api/reservations/<space_id>` | 웹 — 예약 취소 (입구 통과 전) |
| POST | `/api/reservations/<space_id>/start` | (사용 안 함, 이전 버전 호환용) |
| POST | `/api/reservations/<space_id>/complete` | 웹 — 주차 완료 `{car_number}` |
| POST | `/api/reservations/<space_id>/end` | 웹 — 주차 종료 `{car_number}` |
| POST | `/api/gate/entry` | 입구 — 번호판 인식 결과 `{detected_car_number, confidence}` |
| GET / POST | `/api/gate/status` | 웹(조회) / 입구(닫힘 보고 `{status: "CLOSED"}`) |
| POST | `/api/occupancy` | 상단 — 칸 점유 `{space_id, occupied}` (입차 차량이면 주차중 처리·예약 자동 이동) |
