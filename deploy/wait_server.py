"""자동 실행용: Flask 서버가 응답할 때까지 최대 60초 기다림 (응답이 없어도 그냥 넘어감)"""
import time
import urllib.request

for _ in range(60):
    try:
        urllib.request.urlopen("http://127.0.0.1:5000/api/health", timeout=1)
        break
    except Exception:
        time.sleep(1)
