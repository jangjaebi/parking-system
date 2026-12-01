import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronRight, X, Ticket, Info, AlertTriangle, SquareParking } from 'lucide-react';
import './style.css';

const API = import.meta.env.VITE_API_BASE_URL || `http://${window.location.hostname}:5000`;
// 이 브라우저에서 한 예약(칸·차량번호)만 저장. 주차면 상태는 항상 서버에서 받아옴
const MINE_KEY = 'smart-parking-mine-v4';
const LAST_PLATE_KEY = 'smart-parking-last-plate'; // 다음 예약 때 차량번호 미리 채우기

// 차량번호: 숫자 4자리 (서버와 동일한 규칙)
const PLATE_RULE = /^\d{4}$/;
const onlyDigits = v => String(v).replace(/\D/g, '').slice(0, 4);

const defaultEntrance = { barrier: 'closed', last_plate: '', match: null, authorized_space: null, entry_status: 'waiting' };

// 서버 응답 전 빈 화면용
const blankSpace = id => ({ id, occupied: false, reserved: false, plate: '', entry_status: 'NONE', entered: false, alarm: 'NONE', expires_in: null, release_in: null });
const initial = ['A1', 'A2', 'A3', 'A4', 'A5'].map(blankSpace);

// 서버 응답(GET /api/parking) → 화면에서 쓰는 형태
const clean = data => (Array.isArray(data) ? data : (data?.data || [])).map(p => ({
  id: String(p.space_id ?? p.id ?? ''),
  occupied: Boolean(p.is_occupied ?? p.occupied),
  reserved: Boolean(p.is_reserved ?? p.reserved),
  plate: String(p.car_number ?? p.plate ?? ''),
  entry_status: p.entry_status || 'NONE',
  entered: Boolean(p.entered),
  alarm: p.alarm || 'NONE',
  expires_in: typeof p.expires_in === 'number' ? p.expires_in : null,  // 입구 통과 전 자동 취소까지 남은 초
  release_in: typeof p.release_in === 'number' ? p.release_in : null   // 주차 완료 후 칸이 비었을 때 자동 종료까지 남은 초
})).filter(p => p.id);

// 서버 응답(GET /api/gate/status) → 입구 패널 형태
const cleanGate = g => ({
  barrier: String(g?.status || 'CLOSED').toLowerCase(),
  last_plate: g?.last_car_number || '',
  match: g?.match ?? null,
  authorized_space: g?.authorized_space ?? null,
  entry_status: g?.entry_status || 'waiting'
});

// 주차면 상태 (지도 색상·라벨 기준)
function status(p) {
  if (p.alarm && p.alarm !== 'NONE') return 'alarm';                 // 경고 중
  if (p.occupied && !p.reserved) return 'unreserved';                // 예약 없는 칸에 차
  if (p.reserved && p.entry_status === 'PARKING') return 'parking'; // 입차한 차가 칸에 섬 (주차 완료 대기)
  if (p.reserved && p.entry_status === 'PARKED') return 'parked';   // 앱에서 '주차 완료' 누름
  if (p.occupied) return 'occupied';
  if (p.reserved) return 'reserved';
  return 'available';
}
const labels = { available: '예약 가능', reserved: '예약됨', parking: '주차중', parked: '주차 완료', occupied: '차량 있음', unreserved: '미예약 주차', alarm: '경고' };
const alarmLabels = { UNAUTHORIZED: '무단 주차 경고', WRONG_SPOT: '자리 확인 필요' };
const labelOf = p => status(p) === 'alarm' ? (alarmLabels[p.alarm] || '경고') : labels[status(p)];
const stageText = p => p.entry_status === 'PARKED' ? '주차 완료' : p.entry_status === 'PARKING' ? '주차중' : p.entered ? '입구 통과 · 주차 전' : '예약됨 · 입차 전';
const mmss = sec => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

// 서버 오류 메시지를 그대로 보여주기
async function failMessage(res, fallback) {
  try { const body = await res.json(); return body?.message || fallback; } catch { return fallback; }
}

function App() {
  const [spaces, setSpaces] = useState(initial);
  const [mine, setMine] = useState(() => { try { return JSON.parse(localStorage.getItem(MINE_KEY)) || null; } catch { return null; } });
  const [entrance, setEntrance] = useState(defaultEntrance);
  const [page, setPage] = useState('lot'), [connected, setConnected] = useState(false), [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState(null), [plate, setPlate] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [confirmBox, setConfirmBox] = useState(null); // 앱 안 확인 창 { title, sub, ok, run }

  const available = loaded ? spaces.filter(p => status(p) === 'available').length : 0;
  // 내 예약: 차량번호로 찾음 (다른 빈칸에 주차하면 서버가 예약을 그 칸으로 옮기기 때문)
  const mineSpace = mine ? spaces.find(p => p.reserved && p.plate === mine.plate) : undefined;
  const selectedSpace = spaces.find(p => p.id === selected);
  const plateValid = PLATE_RULE.test(plate);
  const alerts = spaces.filter(p => status(p) === 'alarm' || status(p) === 'unreserved');

  useEffect(() => { localStorage.setItem(MINE_KEY, JSON.stringify(mine)); }, [mine]);

  // 알림 메시지는 5초 뒤 자동으로 닫힘
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // 다른 칸에 주차해서 서버가 예약을 옮겼으면 '내 자리' 갱신
  useEffect(() => {
    if (mine && mineSpace && mineSpace.id !== mine.id) {
      setNotice(`${mineSpace.id}에 주차해서 예약 자리가 ${mine.id} → ${mineSpace.id}로 바뀌었어요.`);
      setMine({ ...mine, id: mineSpace.id });
    }
  }, [mine, mineSpace]);

  // 입구 통과 전 자동 취소까지 남은 시간 (3초마다 서버 값으로 맞추고, 그 사이 1초씩 줄임)
  const [left, setLeft] = useState(null);
  useEffect(() => { setLeft(mineSpace?.expires_in ?? mineSpace?.release_in ?? null); }, [mineSpace?.expires_in, mineSpace?.release_in, mineSpace?.id]);
  useEffect(() => {
    if (left == null || left <= 0) return;
    const t = setTimeout(() => setLeft(v => (v == null ? v : Math.max(0, v - 1))), 1000);
    return () => clearTimeout(t);
  }, [left]);

  // ── 내 차 관련 경고 (모든 화면 상단에 표시) ──
  // 입구를 통과했지만 아직 칸에서 감지되지 않은 예약 = 자리를 찾는 중인 차
  const inTransit = spaces.filter(p => p.reserved && p.entered && !p.occupied);
  // 입구를 안 거친 예약 칸에 들어온 차 (= 입차한 누군가가 남의 예약 자리에 댐)
  const strayAt = spaces.filter(p => p.alarm === 'UNAUTHORIZED' && p.id !== mineSpace?.id);
  let myWarning = null;
  if (mineSpace?.alarm === 'UNAUTHORIZED') {
    myWarning = { title: `내 예약 자리 ${mineSpace.id}에 다른 차가 있어요`, sub: '차가 빠질 때까지 기다리거나 관리자에게 알려 주세요.' };
  } else if (mineSpace?.alarm === 'WRONG_SPOT') {
    myWarning = { title: '주차가 확인되지 않았어요', sub: `${mineSpace.id} 칸 안에 차가 잘 들어갔는지 확인해 주세요.` };
  } else if (mineSpace && strayAt.length && inTransit.some(p => p.id === mineSpace.id)) {
    const at = strayAt.map(p => p.id).join(', ');
    myWarning = inTransit.length === 1
      ? { title: `${at}은(는) 다른 사람이 예약한 자리예요`, sub: `예약한 ${mineSpace.id}나 빈자리로 옮겨 주세요.` }
      : { title: `다른 사람이 예약한 ${at}에 차가 들어왔어요`, sub: `내 차라면 ${mineSpace.id}나 빈자리로 옮겨 주세요.` };
  } else if (mineSpace && mineSpace.expires_in != null && left != null && left <= 15) {
    myWarning = { title: left > 0 ? `${left}초 뒤 예약이 자동 취소돼요` : '예약 시간이 끝났어요',
      sub: mineSpace.entered ? `서둘러 ${mineSpace.id}나 빈자리에 주차해 주세요.` : '서둘러 입구를 통과해 주세요.', tone: 'warn' };
  }

  // 새 경고가 뜨면 휴대폰 진동 (지원하는 기기만)
  const warnKey = myWarning && myWarning.tone !== 'warn' ? myWarning.title : '';
  useEffect(() => { if (warnKey) navigator.vibrate?.([150, 80, 150]); }, [warnKey]);

  // 내 예약 단계가 바뀌면 다음에 할 일을 알려 줌
  const prevStage = useRef(null);
  useEffect(() => {
    const now = mineSpace ? `${mineSpace.entered ? 1 : 0}-${mineSpace.entry_status}` : null;
    const before = prevStage.current;
    prevStage.current = now;
    if (!before || !now || before === now || mineSpace.id !== mine?.id) return; // 자리 이동 알림이 우선
    if (now === '1-RESERVED') setNotice(before === '0-RESERVED'
      ? `입구를 통과했어요. 1분 안에 ${mineSpace.id}에 주차하세요.`
      : `다시 들어왔어요. 1분 안에 ${mineSpace.id}에 주차하세요.`);
    else if (now.endsWith('PARKING')) setNotice(`${mineSpace.id}에 주차가 감지됐어요. 다 댔으면 '주차 완료'를 눌러 주세요.`);
  }, [mineSpace?.entered, mineSpace?.entry_status, mineSpace?.id, mine?.id]);

  // 주차하지 않고 나갔다가 다시 들어오면(단계는 그대로) 남은 시간이 다시 늘어남 → 알림
  const prevLeft = useRef(null);
  useEffect(() => {
    const e = mineSpace?.entered && mineSpace?.entry_status === 'RESERVED' ? mineSpace.expires_in : null;
    if (e != null && prevLeft.current != null && e > prevLeft.current + 5) setNotice(`다시 들어왔어요. 1분 안에 ${mineSpace.id}에 주차하세요.`);
    prevLeft.current = e;
  }, [mineSpace?.expires_in]);

  // 시간 만료·자동 종료 등으로 예약이 끝나면 '내 예약' 정리 (마지막 단계에 따라 이유 안내)
  const lastStatus = useRef(null);
  useEffect(() => { if (mineSpace) lastStatus.current = mineSpace.entry_status + (mineSpace.entered ? '-in' : ''); }, [mineSpace?.entry_status, mineSpace?.entered]);
  useEffect(() => {
    if (!mine || mineSpace) return;
    if (!connected) return; // 서버 응답 전에는 판단하지 않음
    setMine(null);
    const last = lastStatus.current || '';
    setNotice(last.startsWith('PARKED') ? '자리가 1분 넘게 비어 있어서 주차가 자동으로 종료됐어요.'
      : last === 'RESERVED-in' ? '입구 통과 후 1분 안에 주차하지 않아 예약이 자동 취소됐어요.'
      : '1분 안에 입구를 통과하지 않아 예약이 자동 취소됐어요.');
    lastStatus.current = null;
  }, [mine, mineSpace, connected]);

  // 3초마다 주차면·입구 상태 조회
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch(`${API}/api/parking`, { cache: 'no-store' });
        if (!r.ok) throw Error();
        const data = clean(await r.json());
        if (!data.length) throw Error();
        if (alive) { setSpaces(data); setConnected(true); setLoaded(true); }
        try {
          const gr = await fetch(`${API}/api/gate/status`, { cache: 'no-store' });
          if (gr.ok) { const g = await gr.json(); if (alive) setEntrance(cleanGate(g.data)); }
        } catch { /* 입구 상태 조회 실패 시 주차면 조회는 유지 */ }
      } catch { if (alive) setConnected(false); }
    };
    poll();
    const timer = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  async function refresh() {
    const update = await fetch(`${API}/api/parking`, { cache: 'no-store' });
    if (update.ok) setSpaces(clean(await update.json()));
  }

  function chooseSpot(id) {
    if (!connected) { setNotice('서버에 연결되지 않아 예약할 수 없어요.'); return; }
    const p = spaces.find(s => s.id === id);
    if (!p) return;
    if (status(p) === 'available' && mineSpace) { setNotice(`이미 ${mineSpace.id}을(를) 예약했어요. 한 번에 한 자리만 예약할 수 있어요.`); return; }
    if (status(p) === 'available') {
      setSelected(id); setNotice('');
      try { setPlate(localStorage.getItem(LAST_PLATE_KEY) || ''); } catch { setPlate(''); }
    }
    else if (mineSpace?.id === id) setPage('ticket');
    else setNotice(`${id}은(는) 현재 예약할 수 없어요.`);
  }

  async function reserve() {
    const p = selectedSpace, n = plate;
    if (!p || status(p) !== 'available') return;
    if (!PLATE_RULE.test(n)) { setNotice('차량번호는 숫자 4자리로 입력해 주세요. (예: 1234)'); return; }
    if (mineSpace) { setNotice('기존 예약을 취소한 뒤 다시 예약해 주세요.'); return; }
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/reservations`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ space_id: p.id, car_number: n })
      });
      if (!r.ok) throw Error(await failMessage(r, '예약 요청에 실패했어요.'));
      await refresh();
      try { localStorage.setItem(LAST_PLATE_KEY, n); } catch { /* 저장 실패해도 예약은 유지 */ }
      setMine({ id: p.id, plate: n }); setSelected(null); setPlate(''); setPage('ticket'); setNotice('예약했어요. 1분 안에 입구를 통과해 주세요.');
    } catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  // 예약 취소: 입구 통과 전 + 주차 시작 전에만 / 그 뒤로는 '주차 종료'
  const canCancel = mineSpace && !mineSpace.occupied && !mineSpace.entered && mineSpace.entry_status === 'RESERVED';
  const canEnd = mineSpace && (mineSpace.entered || mineSpace.entry_status !== 'RESERVED');
  async function cancel() {
    if (!canCancel) return;
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/reservations/${encodeURIComponent(mineSpace.id)}`, { method: 'DELETE' });
      if (!r.ok) throw Error(await failMessage(r, '예약 취소에 실패했어요.'));
      await refresh();
      setMine(null); setNotice('예약이 취소됐어요.');
    } catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  // 주차 완료 / 주차 종료
  async function callAction(action, fallback) {
    const r = await fetch(`${API}/api/reservations/${encodeURIComponent(mineSpace.id)}/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ car_number: mine.plate })
    });
    const body = await r.json().catch(() => ({}));
    await refresh();
    if (!r.ok) throw Error(body?.message || fallback);
    return body?.message;
  }

  async function completeParking() {
    if (!mineSpace) return;
    setBusy(true);
    try { setNotice(await callAction('complete', '주차 완료 처리에 실패했어요.')); }
    catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  async function endParking() {
    if (!canEnd) return;
    setBusy(true);
    try {
      await callAction('end', '주차 종료에 실패했어요.');
      setMine(null); setNotice('주차가 종료되었습니다. 이용해 주셔서 감사합니다.');
    } catch (e) { setNotice(e.message); } finally { setBusy(false); }
  }

  const statusText = connected ? '실시간' : loaded ? '연결 끊김' : '연결 중';
  const stage = mineSpace ? stageOf(mineSpace) : 0;

  return <div className="app">
    <header className="top">
      <div>
        <p className="top-sub">스마트 주차장</p>
        <h1 className="top-title">{page === 'lot' ? '제1주차장 A구역' : page === 'ticket' ? '내 예약' : '이용 안내'}</h1>
      </div>
      <span className={`live ${connected ? '' : 'off'}`}><i />{statusText}</span>
    </header>

    {myWarning && <button className={`mywarn ${myWarning.tone === 'warn' ? 'soft' : ''}`} onClick={() => setPage('ticket')}>
      <AlertTriangle size={20} />
      <span><b>{myWarning.title}</b><small>{myWarning.sub}</small></span>
    </button>}

    <main className="content">
      {page === 'lot' && <>
        <section className="count">
          <div>
            <span className="count-label">지금 비어 있는 자리</span>
            <strong className="count-num">{loaded ? available : '-'}<small>/{spaces.length}</small></strong>
          </div>
          <p className="count-note">자리를 눌러 바로 예약할 수 있어요</p>
        </section>

        {!connected && <div className="banner warn"><AlertTriangle size={17} /><span>{loaded ? '서버 연결이 끊겼어요. 다시 연결되면 자동으로 갱신돼요.' : '서버에 연결하는 중이에요. Flask 서버(app.py)가 켜져 있는지 확인하세요.'}</span></div>}
        {alerts.length > 0 && <div className="banner danger"><AlertTriangle size={17} /><span>{alerts.map(p => `${p.id} ${labelOf(p)}`).join(' · ')}</span></div>}

        <section className="lot" aria-label="A구역 주차면 배치도">
          <div className="lot-row">
            {spaces.map(p => <Stall key={p.id} p={p} known={loaded} mine={mineSpace?.id === p.id} onClick={() => chooseSpot(p.id)} />)}
          </div>
          <div className="lane"><span>통로</span></div>
          <div className="gate-row">
            <span className={`gate ${entrance.barrier === 'open' ? 'open' : ''}`}>입구 차단봉 · {entrance.barrier === 'open' ? '열림' : '닫힘'}</span>
          </div>
        </section>

        <ul className="legend">
          <li><i className="k-available" />빈자리</li>
          <li><i className="k-reserved" />예약됨</li>
          <li><i className="k-parking" />주차중</li>
          <li><i className="k-occupied" />주차 완료</li>
          <li><i className="k-alarm" />경고</li>
        </ul>

        <section className="list">
          {spaces.map(p => <button key={p.id} className="list-row" onClick={() => chooseSpot(p.id)}>
            <b>{p.id}</b>
            <span className={`tag t-${loaded ? status(p) : 'unknown'}`}>{loaded ? labelOf(p) : '확인 중'}</span>
            {mineSpace?.id === p.id && <span className="mine-chip">내 자리</span>}
            <ChevronRight size={16} className="chev" />
          </button>)}
        </section>
      </>}

      {page === 'ticket' && <>
        {mineSpace ? <>
          <section className="ticket">
            <div className="ticket-top">
              <div>
                <span className="ticket-label">내 자리</span>
                <div className="ticket-spot">{mineSpace.id}</div>
              </div>
              <div className="ticket-right">
                <span className="ticket-label">차량번호</span>
                <div className="plate">{mine.plate}</div>
              </div>
            </div>

            <NextStep p={mineSpace} left={left} />
            {mineSpace.entry_status === 'PARKING' &&
              <button className="btn primary" disabled={busy || !mineSpace.occupied} onClick={completeParking}>주차 완료</button>}

            <Steps stage={stage} />

            {canCancel && <button className="btn outline" disabled={busy} onClick={() => setConfirmBox({ title: '예약을 취소할까요?', sub: `${mineSpace.id} 자리가 다른 사람에게 열려요.`, ok: '예약 취소', run: cancel })}>{busy ? '처리 중...' : '예약 취소'}</button>}
            {canEnd && <button className="btn outline" disabled={busy} onClick={() => setConfirmBox({ title: '주차를 종료할까요?', sub: '예약이 끝나요. 차를 빼기 전에 눌러도 괜찮아요.', ok: '주차 종료', run: endParking })}>{busy ? '처리 중...' : '주차 종료'}</button>}
          </section>


        </> : <section className="empty">
          <p className="empty-title">예약한 자리가 없어요</p>
          <p className="muted">주차장 화면에서 빈자리를 눌러 예약하세요.</p>
          <button className="btn primary" onClick={() => setPage('lot')}>빈자리 보러 가기</button>
        </section>}
      </>}

      {page === 'help' && <>
        <ol className="howto">
          <li><b>자리 예약</b><span>빈자리를 누르고 차량번호 숫자 4자리를 입력해요. 1분 안에 입구를 통과하지 않으면 자동 취소돼요.</span></li>
          <li><b>입구 통과</b><span>차단봉 앞에 서면 센서와 카메라가 번호를 확인하고, 예약 차량이면 차단봉이 열려요. 통과한 뒤 1분 안에 주차해야 하고, 주차하지 않고 나갔다가 시간 안에 다시 오면 또 열려요.</span></li>
          <li><b>주차 → 주차 완료</b><span>예약한 자리에 차를 대면 자동으로 인식돼요. 다른 빈자리에 대면 예약 자리가 그 칸으로 바뀌어요. 다 댄 뒤 '주차 완료'를 눌러요.</span></li>
          <li><b>주차 종료</b><span>나갈 때 '주차 종료'를 눌러요. 누르지 않고 나가도 자리가 1분 넘게 비면 자동으로 종료돼요.</span></li>
        </ol>
        <section className="rows">
          <div className="row"><span>B·C·D구역</span><b>예약 미지원</b></div>
          <div className="row"><span>차량번호 형식</span><b>숫자 4자리</b></div>
        </section>
      </>}
    </main>

    {page === 'lot' && mineSpace && <button className={`mybar ${myWarning && myWarning.tone !== 'warn' ? 'alert' : ''}`} onClick={() => setPage('ticket')}>
      <span className="mybar-spot">{mineSpace.id}</span>
      <span className="mybar-text"><b>내 예약 · {mine.plate}</b><small>{mineSpace.expires_in != null && left != null ? `${mineSpace.entered ? '주차까지' : '입구 통과까지'} ${mmss(left)}` : mineSpace.release_in != null && left != null ? `자리 비어 있음 · 자동 종료까지 ${mmss(left)}` : stageText(mineSpace)}</small></span>
      <ChevronRight size={18} />
    </button>}

    <nav className="tabs">
      <button className={page === 'lot' ? 'on' : ''} onClick={() => setPage('lot')}><SquareParking size={21} /><span>주차장</span></button>
      <button className={page === 'ticket' ? 'on' : ''} onClick={() => setPage('ticket')}><Ticket size={21} /><span>내 예약</span></button>
      <button className={page === 'help' ? 'on' : ''} onClick={() => setPage('help')}><Info size={21} /><span>안내</span></button>
    </nav>

    {notice && <div className={`toast ${page === 'lot' && mineSpace ? 'raised' : ''}`} role="status"><span>{notice}</span><button aria-label="닫기" onClick={() => setNotice('')}><X size={16} /></button></div>}

    {confirmBox && <div className="dim" onClick={() => setConfirmBox(null)}>
      <div className="sheet" role="alertdialog" aria-modal="true" aria-label={confirmBox.title} onClick={e => e.stopPropagation()}>
        <h2 className="confirm-title">{confirmBox.title}</h2>
        <p className="muted">{confirmBox.sub}</p>
        <div className="confirm-actions">
          <button className="btn ghost" onClick={() => setConfirmBox(null)}>돌아가기</button>
          <button className="btn primary" onClick={() => { const run = confirmBox.run; setConfirmBox(null); run(); }}>{confirmBox.ok}</button>
        </div>
      </div>
    </div>}

    {selectedSpace && <div className="dim" onClick={() => setSelected(null)}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="주차 예약" onClick={e => e.stopPropagation()}>
        <div className="sheet-head">
          <h2><span className="sheet-spot">{selected}</span> 자리 예약</h2>
          <button aria-label="닫기" onClick={() => setSelected(null)}><X size={20} /></button>
        </div>
        <label htmlFor="plate">차량번호</label>
        <input id="plate" className="plate-input" autoFocus autoComplete="off" inputMode="numeric" pattern="[0-9]*" placeholder="0000"
          value={plate} onChange={e => setPlate(onlyDigits(e.target.value))} onKeyDown={e => { if (e.key === 'Enter' && plateValid) reserve(); }} />
        <p className="hint">{plate && !plateValid ? '숫자 4자리를 모두 입력해 주세요.' : '차량 지붕에 붙인 번호와 같은 숫자 4자리'}</p>
        <button className="btn primary" disabled={busy || !plateValid} onClick={reserve}>{busy ? '예약 중...' : '예약하기'}</button>
      </div>
    </div>}
  </div>;
}

// 주차 진행 단계: 0 예약 / 1 입구 통과 / 2 주차중 / 4 주차 완료(전부 완료)
function stageOf(p) {
  if (p.entry_status === 'PARKED') return 4; // 마지막 단계까지 완료
  if (p.entry_status === 'PARKING') return 2;
  if (p.entered) return 1;
  return 0;
}

// 내 예약 화면의 '지금 할 일' 한 줄
function NextStep({ p, left }) {
  let title, sub, tone = '';
  if (p.entry_status === 'PARKED' && !p.occupied) {
    title = left != null ? `${mmss(left)} 뒤 주차가 자동 종료돼요` : '주차가 곧 자동 종료돼요';
    sub = `${p.id}에서 차가 빠졌어요. 다시 대면 주차가 유지돼요.`; tone = 'timer';
  } else if (p.entry_status === 'PARKED') {
    title = '주차 완료'; sub = "나갈 때 '주차 종료'를 눌러 주세요. 그냥 나가도 1분 뒤 자동 종료돼요."; tone = 'done';
  } else if (p.entry_status === 'PARKING') {
    if (p.occupied) { title = "'주차 완료'를 눌러 주세요"; sub = `${p.id}에 차가 감지됐어요. 다 댄 뒤 눌러 주세요.`; }
    else { title = `${p.id}에 차가 아직 감지되지 않아요`; sub = '칸 안에 차를 맞춰 주세요.'; }
  } else if (p.entered) {
    title = left != null ? `${mmss(left)} 안에 ${p.id}에 주차하세요` : `${p.id}에 주차하세요`;
    sub = '다른 빈자리에 대도 괜찮아요. 주차하지 않고 나갔다가 시간 안에 다시 오면 차단봉이 다시 열려요.';
    tone = left != null && left <= 15 ? 'urgent' : '';
  } else {
    title = left != null ? `${mmss(left)} 안에 입구를 통과하세요` : '입구로 이동하세요';
    sub = '차단봉 앞에 서면 번호판을 확인하고 열려요.';
    tone = left != null && left <= 15 ? 'urgent' : 'timer';
  }
  return <div className={`next ${tone}`}><span className="next-label">지금 할 일</span><b>{title}</b><small>{sub}</small></div>;
}

function Steps({ stage }) {
  const names = ['예약', '입구 통과', '주차중', '주차 완료'];
  return <ol className="steps">
    {names.map((n, i) => <li key={n} className={i < stage ? 'done' : i === stage ? 'now' : ''}><i />{n}</li>)}
  </ol>;
}

function Stall({ p, known, mine, onClick }) {
  const st = known ? status(p) : 'unknown';  // 서버 응답 전에는 상태를 모름
  const hasCar = p.occupied;
  return <button className={`stall s-${st} ${mine ? 'mine' : ''}`} onClick={onClick} aria-label={`${p.id} ${known ? labelOf(p) : '확인 중'}`}>
    <span className="stall-id">{p.id}</span>
    {hasCar ? <span className="car" aria-hidden="true" /> : <span className="stall-empty">{st === 'available' ? 'P' : ''}</span>}
    <span className="stall-state">{!known ? '확인 중' : mine ? '내 자리' : st === 'available' ? '빈자리' : labelOf(p)}</span>
  </button>;
}

createRoot(document.getElementById('root')).render(<App />);
